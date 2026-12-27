import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import test from "node:test";
import sharp from "sharp";
import { coverPaletteRecordSchema } from "../../src/config/contracts/manifests.js";
import {
	type CoverPaletteRecord,
	PALETTE_ALGORITHM_VERSION,
} from "../../src/utils/color/palette.js";
import {
	configurationMedia,
	normalizeConfiguration,
} from "../server/configuration.js";
import {
	extractMusicCover,
	extractMusicPalette,
	MusicCoverUrlError,
	musicCoverSource,
} from "../server/music-palette.js";
import { parseConfiguration } from "../shared/configuration.js";
import { mediaMarker } from "../shared/media.js";
import { configurationFixture } from "./configuration-fixture.js";

const cover = "/covers/shared.png";
const record: CoverPaletteRecord = {
	algorithmVersion: PALETTE_ALGORITHM_VERSION,
	generated: {
		dominant: [0.5, 0.2, 25],
		secondary: [0.6, 0.12, 90],
		accent: [0.7, 0.15, 130],
		neutral: [0.35, 0.04, 280],
		monochrome: false,
	},
	override: { accent: [0.8, 0.2, 150] },
};
const track = {
	id: "shared",
	name: "Shared",
	artist: "Artist",
	url: "/music/track.mp3",
	cover: `${cover}#image`,
};
const image = (alpha = 1) =>
	sharp({
		create: {
			width: 24,
			height: 16,
			channels: 4,
			background: { r: 180, g: 60, b: 30, alpha },
		},
	})
		.png()
		.toBuffer();

test("music configuration validates records and prunes only unreferenced automatic colors", () => {
	const data = {
		version: 1,
		tracks: [track],
		coverPalettes: {
			[cover]: record,
			"/orphan.png": {
				algorithmVersion: record.algorithmVersion,
				generated: record.generated,
			},
			"/retained.png": record,
		},
	};
	const baseline = JSON.stringify(data);
	const saved = normalizeConfiguration(
		"music",
		JSON.stringify({
			version: 1,
			tracks: [{ ...track, removed: true }],
		}),
		baseline,
	);
	assert.deepEqual(parseConfiguration("music", saved).coverPalettes, {
		[cover]: record,
		"/retained.png": record,
	});
	const automatic = { ...record, override: undefined };
	const restored = normalizeConfiguration(
		"music",
		JSON.stringify({
			...data,
			coverPalettes: { [cover]: automatic, "/retained.png": record },
		}),
		baseline,
	);
	assert.equal(
		parseConfiguration("music", restored).coverPalettes?.[cover].override,
		undefined,
	);
	for (const invalid of [
		{ ...record, algorithmVersion: 0 },
		{ ...record, fingerprint: "fake" },
		{ ...record, blurDataUrl: "data:text/html;base64,AAAA" },
		{ ...record, override: { accent: [1.1, 0.2, 150] } },
	]) {
		assert.throws(
			() =>
				normalizeConfiguration(
					"music",
					JSON.stringify({
						...data,
						coverPalettes: { [cover]: invalid },
					}),
					baseline,
				),
			{ code: "CONFIG_INVALID" },
		);
	}
});

test("extracts a deterministic palette and a 48×48 WebP from a synthetic image", async () => {
	const bytes = await image();
	const result = await extractMusicPalette(bytes);
	assert.deepEqual(await extractMusicPalette(bytes), result);
	assert.deepEqual(coverPaletteRecordSchema.parse(result), result);
	assert.equal(
		result.fingerprint,
		createHash("sha256").update(bytes).digest("hex"),
	);
	assert.equal(result.algorithmVersion, PALETTE_ALGORITHM_VERSION);
	assert.equal(result.override, undefined);
	assert.ok(result.blurDataUrl);
	assert.match(result.blurDataUrl, /^data:image\/webp;base64,/u);
	const blur = await sharp(
		Buffer.from(result.blurDataUrl.split(",")[1], "base64"),
	).metadata();
	assert.deepEqual([blur.format, blur.width, blur.height], ["webp", 48, 48]);
	await assert.rejects(extractMusicPalette(await image(0)), /可见像素/u);
});

test("only accepts local raster paths, managed images, and scoped HTTPS media URLs", () => {
	assert.deepEqual(musicCoverSource("/cover%20art.png?v=1#cover"), {
		kind: "local",
		path: "public/cover art.png",
	});
	assert.equal(
		musicCoverSource("https://music.dcelysion.cn/covers/song.avif").kind,
		"remote",
	);
	const bases = ["https://media.example.test/library"];
	assert.equal(
		musicCoverSource("https://media.example.test/library/track.webp", bases)
			.kind,
		"remote",
	);
	for (const url of [
		null,
		"",
		"file:///cover.png",
		"//music.dcelysion.cn/covers/song.png",
		"/%2e%2e/secret.png",
		"/%5csecret.png",
		"/file%00.png",
		"/covers/image.svg",
		"/api/library/cover.png",
		"/__managed-media/not-an-id/preview",
		"http://music.dcelysion.cn/covers/song.png",
		"https://127.1/covers/song.png",
		"https://[::1]/covers/song.png",
		"https://music.dcelysion.cn@evil.test/covers/song.png",
		"https://evil@music.dcelysion.cn/covers/song.png",
		"https://music.dcelysion.cn:444/covers/song.png",
		"https://music.dcelysion.cn/covers/../other/song.png",
		"https://music.dcelysion.cn/covers/..%2fsecret.png",
		"https://media.example.test/library-other/track.webp",
	])
		assert.throws(() => musicCoverSource(url, bases), MusicCoverUrlError);
});

test("draft save preserves generated and override colors and remaps managed covers for publication and preview", async () => {
	const f = await configurationFixture();
	try {
		const bytes = await image();
		const uploaded = await f.media.upload(
			7,
			randomUUID(),
			"cover.png",
			bytes.length,
			Readable.from([bytes]),
			"music",
		);
		const variant =
			uploaded.original.mime === "image/avif" ? "original" : "preview";
		const marker = mediaMarker(uploaded.id, variant);
		const generated = await extractMusicCover(marker, 7, f.root, f.media);
		const palette = { ...generated, override: record.override };
		const { draft } = await f.drafts.create(7, {
			requestId: randomUUID(),
			kind: "music",
			path: "music.json",
			fromSource: true,
		});
		const data = parseConfiguration("music", draft.source);
		for (const row of data.tracks ?? []) row.cover = marker;
		data.coverPalettes = { [marker]: palette };
		const { draft: saved } = await f.drafts.save(7, draft.id, {
			requestId: randomUUID(),
			revision: draft.revision,
			source: JSON.stringify(data),
		});
		assert.deepEqual(parseConfiguration("music", saved.source).coverPalettes, {
			[marker]: palette,
		});
		for (const preview of [false, true]) {
			const plan = await configurationMedia(7, saved, f.media, preview);
			assert.ok(plan);
			const output = parseConfiguration("music", plan.source);
			const key = output.tracks?.[0].cover;
			assert.ok(key);
			assert.equal(output.tracks?.[1].cover, key);
			assert.match(key, preview ? /^\/__admin_media\//u : /^https:\/\//u);
			assert.deepEqual(output.coverPalettes, { [key]: palette });
		}
		await assert.rejects(extractMusicCover(marker, 8, f.root, f.media));
	} finally {
		await f.jobs.close();
		await f.media.close();
		await f.db.close();
		await rm(f.root, { recursive: true, force: true });
	}
});
