/** biome-ignore-all lint/style/noNonNullAssertion: Fixtures construct and validate these domain arrays explicitly. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { musicFromManifest } from "../../src/config/manifest-adapters.js";
import { PALETTE_ALGORITHM_VERSION } from "../../src/utils/color/palette.js";
import { EditorSession, type SaveRequest } from "../client/editor-session.js";
import { CandidateExecutor } from "../server/candidate.js";
import { configurationMedia } from "../server/configuration.js";
import { command } from "../server/executor.js";
import {
	type ConfigurationKind,
	configurationPaths,
	configurationReferences,
	editMusicLyrics,
	instrumentalLyrics,
	musicLyricsError,
	musicLyricsMode,
	musicLyricsValue,
	parseConfiguration,
	serializeConfiguration,
	summarizeMusicLyrics,
} from "../shared/configuration.js";
import { mediaMarker } from "../shared/media.js";
import { configurationFixture, fixtureWav } from "./configuration-fixture.js";
import {
	expectedPhotos,
	expectedSettings,
	legacyFiles,
	legacyGallery,
	legacyMusic,
	legacyPreviews,
} from "./fixtures/configuration-legacy.js";

const bilingualLrc =
	"[00:05.250]第二句\n[00:01.50]第一句\n[00:01.500]First line\n[00:07.00]";

test("music lyric modes recognize file-like inputs and register allowed references", () => {
	const cases = [
		[undefined, "none"],
		["", "none"],
		[" \n ", "none"],
		[instrumentalLyrics, "instrumental"],
		["[00:00.00]純音樂\n[00:00]Instrumental", "instrumental"],
		["[00:00.00]回声.txt", "inline"],
		["无时间标签的歌词", "inline"],
		[bilingualLrc, "inline"],
		[mediaMarker("12345678-1234-1234-1234-123456789abc"), "file", true],
		["https://lyrics.example.invalid/track?version=2", "file", true],
		["http://lyrics.example.invalid/track", "file"],
		["/lyrics/track", "file", true],
		["lyrics/track.LRC?version=2", "file"],
		["track.txt", "file"],
	] as const;
	const tracks = cases.map(([lrc, mode], index) => {
		assert.equal(musicLyricsMode(lrc), mode);
		return {
			id: `track-${index}`,
			name: "测试曲目",
			artist: "测试",
			url: "/music/track.wav",
			lrc,
		};
	});
	assert.deepEqual(
		configurationReferences("music", { version: 1, tracks }).filter(
			({ field }) => field === "lrc",
		),
		tracks.flatMap((record, index) =>
			cases[index][2]
				? [
						{
							record,
							field: "lrc",
							value: record.lrc,
							role: "text",
							purpose: "music",
						},
					]
				: [],
		),
	);
});

test("music manifest and editor agree on playable inline lyrics and allowed file references", () => {
	const track = {
		id: "track",
		name: "测试",
		artist: "测试",
		url: "/music/track.wav",
	};
	const parse = (lrc: string) =>
		parseConfiguration(
			"music",
			serializeConfiguration({
				version: 1,
				tracks: [{ ...track, lrc }],
			}),
		);
	for (const lrc of [
		`\uFEFF\r\n  \n ${bilingualLrc}`,
		`\n \t${bilingualLrc}`,
		instrumentalLyrics,
		mediaMarker("12345678-1234-1234-1234-123456789abc"),
		"https://lyrics.example.invalid/track?version=2",
		"/lyrics/track",
	]) {
		assert.equal(parse(lrc).tracks?.[0].lrc, lrc);
		assert.equal(musicLyricsError(editMusicLyrics(lrc)), "");
	}
	for (const lrc of [
		"[00:99]A",
		"[ar:artist]\n[00:00]",
		"无时间标签的歌词",
		"http://lyrics.example.invalid/track",
		"lyrics/track.lrc",
		"//lyrics.example.invalid/track",
		"https://user:pass@lyrics.example.invalid/track",
		"/api/lyrics",
	]) {
		assert.throws(() => parse(lrc), /tracks\[0\]\.lrc/u);
		assert.ok(musicLyricsError(editMusicLyrics(lrc)));
	}
});

test("switching lyric modes retains both inputs and only none clears saved lyrics", () => {
	const inline = `\uFEFF\r\n${bilingualLrc}`;
	const file = "/lyrics/track.lrc";
	const draft = editMusicLyrics(inline);
	draft.mode = "file";
	assert.equal(draft.file, "");
	assert.equal(musicLyricsValue(draft, inline), inline);
	draft.file = file;
	assert.equal(musicLyricsValue(draft, inline), file);
	draft.mode = "inline";
	assert.equal(musicLyricsValue(draft, file), inline);
	draft.mode = "none";
	assert.equal(musicLyricsValue(draft, file), undefined);
	draft.mode = "file";
	assert.equal(musicLyricsValue(draft, inline), file);
});

test("CONFIG_INVALID keeps the source editable and sends corrected input in a new request", async () => {
	const detail = {
		draft: {
			id: randomUUID(),
			source: "original",
			revision: 1,
			snapshot: false,
		},
		sourceState: { changed: false },
		metadata: {},
	} as ConstructorParameters<typeof EditorSession>[0];
	const requests: SaveRequest[] = [];
	const message = "tracks[0].lrc: 歌词需要有效的同步 LRC";
	const session = new EditorSession(
		detail,
		async (request) => {
			requests.push(request);
			if (requests.length === 1)
				return {
					ok: false,
					status: 422,
					error: { code: "CONFIG_INVALID", details: { message } },
				};
			return {
				ok: true,
				data: {
					...detail,
					draft: { ...detail.draft, source: request.source, revision: 2 },
				},
			};
		},
		() => {},
	);
	session.edit("[00:99]A");
	await session.save();
	assert.equal(session.state, "dirty");
	assert.equal(session.conflict, null);
	assert.equal(session.error, "CONFIG_INVALID");
	assert.equal(session.errorMessage, message);
	assert.equal(session.source, "[00:99]A");
	assert.equal(session.pending, null);
	session.edit("[00:09]A");
	await session.save();
	assert.equal(session.state, "saved");
	assert.equal(session.savedSource, "[00:09]A");
	assert.notEqual(requests[0].requestId, requests[1].requestId);
});

test("lyric summaries merge translations and report the playable time range", () => {
	assert.deepEqual(summarizeMusicLyrics(bilingualLrc), {
		lines: [
			{ time: 1.5, text: "第一句", translation: "First line" },
			{ time: 5.25, text: "第二句" },
		],
		lineCount: 2,
		hasTranslation: true,
		startTime: 1.5,
		endTime: 5.25,
		instrumental: false,
		formatIssue: null,
	});
	assert.equal(summarizeMusicLyrics(instrumentalLyrics).instrumental, true);
	const empty = summarizeMusicLyrics();
	assert.deepEqual(summarizeMusicLyrics("[00:99.00]时间无效"), {
		...empty,
		formatIssue: "no-timed-lyrics",
	});
	assert.deepEqual(summarizeMusicLyrics(" \n "), empty);
	assert.deepEqual(empty, {
		lines: [],
		lineCount: 0,
		hasTranslation: false,
		startTime: null,
		endTime: null,
		instrumental: false,
		formatIssue: null,
	});
});

test("trusted migration preserves playlist, album scan/urls/preview and supported settings", async () => {
	const temp = await mkdtemp(join(tmpdir(), "dc-admin-config-baseline-"));
	const project = process.cwd();
	const cli = fileURLToPath(import.meta.resolve("tsx/cli"));
	const run = (script: string) =>
		command(
			process.execPath,
			[cli, "--tsconfig", resolve(project, "tsconfig.json"), script],
			temp,
		);
	try {
		for (const directory of [
			"scripts",
			"src/config",
			"src/constants",
			"public/gallery/fixture-album",
			"public/gallery/fixture-empty",
		])
			await mkdir(join(temp, directory), { recursive: true });
		await writeFile(join(temp, "package.json"), '{"type":"module"}');
		for (const [name, exported, value] of [
			["musicConfig", "musicPlayerConfig", legacyMusic],
			["galleryConfig", "galleryConfig", legacyGallery],
		] as const)
			await writeFile(
				join(temp, `src/config/${name}.ts`),
				`export const ${exported} = ${JSON.stringify(value)};`,
			);
		for (const [name, value] of Object.entries(legacyFiles))
			await writeFile(join(temp, "public/gallery/fixture-album", name), value);
		await writeFile(
			join(temp, "src/constants/gallery-previews.json"),
			JSON.stringify(legacyPreviews),
		);
		// Execute the real one-time migration, unchanged, with only synthetic inputs.
		const migration = join(temp, "scripts/migrate-admin-manifests.ts");
		await writeFile(
			migration,
			await readFile(
				join(project, "scripts/migrate-admin-manifests.ts"),
				"utf8",
			),
		);
		await run(migration);
		const music = parseConfiguration(
			"music",
			await readFile(join(temp, configurationPaths.music), "utf8"),
		);
		const gallery = parseConfiguration(
			"gallery",
			await readFile(join(temp, configurationPaths.gallery), "utf8"),
		);
		const settings = parseConfiguration(
			"settings",
			await readFile(join(temp, configurationPaths.settings), "utf8"),
		);
		assert.deepEqual(
			music.tracks?.map((track) => track.id),
			["track-1", "track-2"],
		);
		const adaptedPlaylist = musicFromManifest(music).local?.playlist;
		assert.deepEqual(
			adaptedPlaylist?.map((track) => track.id),
			["track-1", "track-2"],
		);
		assert.deepEqual(
			adaptedPlaylist?.map(({ id: _id, ...track }) => track),
			legacyMusic.local?.playlist,
		);
		assert.deepEqual(
			gallery.albums?.map(({ photos: _photos, ...album }) => album),
			legacyGallery.albums,
		);
		assert.deepEqual(
			gallery.albums?.[0].photos?.map((photo) => photo.original),
			expectedPhotos,
		);
		assert.deepEqual(gallery.albums?.[1].photos, []);
		assert.deepEqual(settings, expectedSettings);
		assert.equal(
			gallery.albums?.[0].photos?.[0].sha256,
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);

		// Isolate cwd in a child process; do not affect parallel tests with chdir.
		const probe = join(temp, "scripts/probe.ts");
		await writeFile(
			probe,
			`
import { readFileSync } from "node:fs";
import { galleryConfig as legacy } from "../src/config/galleryConfig.ts";
import { galleryFromManifest } from ${JSON.stringify(pathToFileURL(resolve(project, "src/config/manifest-adapters.ts")).href)};
import { scanAlbumPhotos, getAlbumCover, getGalleryPreviewAsset } from ${JSON.stringify(pathToFileURL(resolve(project, "src/utils/gallery-utils.ts")).href)};
const migrated = { ...legacy, ...galleryFromManifest(JSON.parse(readFileSync("src/config/manifests/gallery.json", "utf8"))) };
const before = scanAlbumPhotos("fixture-album", legacy);
const after = scanAlbumPhotos("fixture-album", migrated);
const explicitEmpty = { ...migrated, albums: [{ ...migrated.albums[0], photos: [] }] };
console.log(JSON.stringify({ before, after,
  coverBefore: getAlbumCover(legacy.albums[0], before, legacy),
  coverAfter: getAlbumCover(migrated.albums[0], after, migrated),
  previews: after.map(src => getGalleryPreviewAsset(src, migrated)),
  explicitEmpty: scanAlbumPhotos("fixture-album", explicitEmpty),
  empty: scanAlbumPhotos("fixture-empty", migrated)
}));
`,
		);
		const result = JSON.parse(await run(probe));
		assert.deepEqual(result.before, expectedPhotos);
		assert.deepEqual(result.after, expectedPhotos);
		assert.equal(result.coverBefore, expectedPhotos[0]);
		assert.equal(result.coverAfter, expectedPhotos[0]);
		assert.deepEqual(result.previews, [
			{
				src: "https://fixture.invalid/gallery/previews/cover.avif",
				width: 1200,
				height: 800,
			},
			null,
			null,
		]);
		assert.deepEqual(result.explicitEmpty, []);
		assert.deepEqual(result.empty, []);
		await assert.rejects(run(migration), /refusing to overwrite/);
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
});

test("configuration revisions, role validation, fixed candidates and historical references in one isolated environment", async () => {
	const f = await configurationFixture(4338);
	const api = createServer((req, res) => {
		void f.api(req, res, new URL(req.url || "/", f.config.origin));
	});
	await new Promise<void>((accept) => api.listen(4338, "127.0.0.1", accept));
	try {
		const png = await sharp({
			create: { width: 64, height: 40, channels: 3, background: "#659ad4" },
		})
			.png()
			.toBuffer();
		const image = await f.media.upload(
			7,
			randomUUID(),
			"fixture.png",
			png.length,
			Readable.from(png),
			"gallery",
		);
		const wav = fixtureWav();
		const audio = await f.media.upload(
			7,
			randomUUID(),
			"fixture.wav",
			wav.length,
			Readable.from(wav),
			"music",
		);
		await f.media.idle();
		const created = {} as Record<
			ConfigurationKind,
			Awaited<ReturnType<typeof f.drafts.create>>
		>;
		for (const kind of ["music", "gallery", "settings"] as const)
			created[kind] = await f.drafts.create(7, {
				requestId: randomUUID(),
				kind,
				path: `${kind}.json`,
				fromSource: true,
			});
		const music = parseConfiguration("music", created.music.draft.source);
		music.tracks![0].name = "改名，标点！🙂";
		music.tracks![0].url = mediaMarker(audio.id);
		const musicCover = await f.media.upload(
			7,
			randomUUID(),
			"music-cover.png",
			png.length,
			Readable.from(png),
			"music",
		);
		const lyricBytes = Buffer.from(bilingualLrc);
		const lyricFile = await f.media.upload(
			7,
			randomUUID(),
			"fixture.lrc",
			lyricBytes.length,
			Readable.from(lyricBytes),
			"music",
		);
		await f.media.idle();
		const cover = mediaMarker(musicCover.id);
		music.tracks![0].cover = cover;
		music.tracks![1].lrc = mediaMarker(lyricFile.id);
		music.tracks!.reverse();
		music.tracks!.push(
			...Array.from({ length: 8 }, (_, index) => ({
				id: `instrumental-${index + 2}`,
				name: `纯音乐 ${index + 2}`,
				artist: "测试",
				url: music.tracks![1].url,
				lrc: instrumentalLyrics,
			})),
			{
				id: "bilingual",
				name: "双语歌词",
				artist: "测试",
				url: music.tracks![1].url,
				lrc: bilingualLrc,
			},
		);
		music.coverPalettes = {
			[cover]: {
				algorithmVersion: PALETTE_ALGORITHM_VERSION,
				generated: {
					dominant: [0.5, 0.2, 25],
					secondary: [0.6, 0.12, 90],
					accent: [0.7, 0.15, 130],
					neutral: [0.35, 0.04, 280],
					monochrome: false,
				},
				override: { accent: [0.8, 0.2, 150] },
			},
		};
		const input = {
			requestId: randomUUID(),
			revision: 1,
			source: serializeConfiguration(music),
		};
		created.music = await f.drafts.save(7, created.music.draft.id, input);
		assert.equal(
			(await f.drafts.save(7, created.music.draft.id, input)).draft.revision,
			2,
		);
		const savedMusic = parseConfiguration(
			"music",
			(await f.drafts.get(created.music.draft.id, 7)).source,
		);
		assert.deepEqual(savedMusic, music);
		assert.deepEqual(
			savedMusic.tracks?.slice(0, 2).map((t) => t.id),
			["fixture-track-2", "fixture-track-1"],
		);
		assert.equal(
			savedMusic.tracks?.filter((track) => track.lrc === instrumentalLyrics)
				.length,
			9,
		);
		assert.deepEqual(savedMusic.tracks?.[1].unknown, { keep: "🙂" });
		await assert.rejects(
			f.drafts.save(7, created.music.draft.id, {
				...input,
				requestId: randomUUID(),
				revision: 1,
			}),
			{ code: "REVISION_CONFLICT" },
		);
		const invalid = structuredClone(music);
		invalid.tracks![0].url = mediaMarker(image.id);
		await assert.rejects(
			f.drafts.save(7, created.music.draft.id, {
				requestId: randomUUID(),
				revision: 2,
				source: serializeConfiguration(invalid),
			}),
			{ code: "MEDIA_ROLE" },
		);
		assert.throws(
			() =>
				parseConfiguration(
					"music",
					JSON.stringify({ ...music, endpoint: "https://bad.invalid" }),
					created.music.draft.baseSource!,
				),
			/未支持字段/u,
		);
		invalid.tracks![0].url = "javascript:alert(1)";
		assert.throws(
			() => parseConfiguration("music", JSON.stringify(invalid)),
			/URL/u,
		);
		const gallery = parseConfiguration("gallery", created.gallery.draft.source);
		gallery.albums![0].photos!.push({
			id: "new-image",
			original: mediaMarker(image.id),
			preview: mediaMarker(image.id, "preview"),
		});
		gallery.albums![0].photos!.reverse();
		gallery.albums![0].cover = mediaMarker(image.id);
		created.gallery = await f.drafts.save(7, created.gallery.draft.id, {
			requestId: randomUUID(),
			revision: 1,
			source: serializeConfiguration(gallery).replaceAll(
				"/__managed-media/",
				"\\u002f__managed-media\\u002f",
			),
		});
		assert.equal(
			parseConfiguration("gallery", created.gallery.draft.source).albums![0]
				.photos![0].id,
			"new-image",
		);
		const refs = await f.media.references(7, image.id);
		assert.ok(refs.refs.some((r) => r.kind === "configuration_gallery"));
		const settings = parseConfiguration(
			"settings",
			created.settings.draft.source,
		);
		settings.title = "本地新标题";
		created.settings = await f.drafts.save(7, created.settings.draft.id, {
			requestId: randomUUID(),
			revision: 1,
			source: serializeConfiguration(settings),
		});
		assert.deepEqual(
			parseConfiguration("settings", created.settings.draft.source).unknown,
			{ preserved: true },
		);
		const copied = await f.drafts.create(7, {
			requestId: randomUUID(),
			copyFrom: created.music.draft.id,
			source: created.music.draft.source,
		});
		assert.deepEqual(
			copied.draft.baseDependencies,
			created.music.draft.baseDependencies,
		);
		const executor = new CandidateExecutor(
			f.root,
			f.target.remote,
			f.target.branch,
		);
		for (const kind of ["music", "gallery", "settings"] as const) {
			const draft = created[kind].draft;
			const diff = await f.jobs.diff(7, {
				draftId: draft.id,
				revision: draft.revision,
				targetId: f.target.id,
			});
			assert.equal(diff.path, configurationPaths[kind]);
			const job = await f.jobs.create(7, {
				requestId: randomUUID(),
				draftId: draft.id,
				revision: draft.revision,
				targetId: f.target.id,
				kind: "publish",
				base: diff.base,
				confirm: f.target.fingerprint,
				mediaConfirm: diff.mediaConfirm,
			});
			await f.jobs.idle();
			const done = await f.jobs.get(7, job.id);
			assert.equal(done.status, "succeeded", done.error || "job failed");
			const candidate = await executor.read(
				`${f.jobs.directory(job.id)}/git`,
				done.effects.commit!,
				configurationPaths[kind],
			);
			assert.ok(candidate);
			assert.ok(
				!candidate.includes("/__managed-media/") &&
					!candidate.includes("/api/library/"),
			);
			const data = parseConfiguration(kind, candidate);
			if (kind === "music")
				assert.equal(
					musicFromManifest(data).local?.playlist?.[1]?.name,
					"改名，标点！🙂",
				);
			assert.deepEqual(
				(
					await command(
						"git",
						["diff", "--name-only", diff.base, done.effects.commit!],
						join(f.jobs.directory(job.id), "git"),
					)
				)
					.trim()
					.split("\n"),
				[
					"src/config/manifests/media-distribution.json",
					configurationPaths[kind],
				].sort(),
			);
			assert.equal(done.snapshot.source, draft.source);
		}
		gallery.albums![0].photos = [];
		delete gallery.albums![0].cover;
		await f.drafts.save(7, created.gallery.draft.id, {
			requestId: randomUUID(),
			revision: 2,
			source: serializeConfiguration(gallery),
		});
		const after = await f.media.references(7, image.id);
		assert.ok(after.refs.some((r) => r.kind === "job"));
		assert.ok(after.refs.some((r) => r.kind === "draft_revision"));
		assert.ok(
			!after.refs.some(
				(r) =>
					r.kind === "configuration_gallery" &&
					String(r.ref_id).startsWith(created.gallery.draft.id),
			),
		);
		await f.media.deleted(7, image.id, true);
		const newMusic = structuredClone(f.baseline.music);
		newMusic.tracks[0].cover = mediaMarker(image.id);
		await assert.rejects(
			configurationMedia(
				7,
				{
					kind: "music",
					source: JSON.stringify(newMusic),
					baseSource: JSON.stringify(f.baseline.music),
				},
				f.media,
			),
			{ code: "MEDIA_ROLE" },
		);
		await f.media.deleted(7, image.id, false);
		await f.adapter.query(
			"UPDATE dc_admin.media SET document=jsonb_set(document,'{privateCopy}','\"failed\"') WHERE id=$1",
			[audio.id],
		);
		const plan = await configurationMedia(7, created.music.draft, f.media);
		assert.ok(plan);
		await assert.rejects(f.media.ensure(7, plan, true), {
			code: "MEDIA_NOT_READY",
		});
		const noSession = await fetch(`${f.config.origin}/api/drafts`, {
			method: "POST",
			headers: { origin: f.config.origin, "content-type": "application/json" },
			body: JSON.stringify({
				requestId: randomUUID(),
				kind: "settings",
				path: "settings.json",
				fromSource: true,
			}),
		});
		assert.equal(noSession.status, 401);
		const origin = await fetch(`${f.config.origin}/api/drafts`, {
			method: "POST",
			headers: {
				origin: "https://wrong.invalid",
				"content-type": "application/json",
			},
			body: "{}",
		});
		assert.equal(origin.status, 403);
		await writeFile(
			join(f.root, "src/config/siteConfig.ts"),
			"// changed adapter",
		);
		await assert.rejects(
			f.drafts.save(7, created.settings.draft.id, {
				requestId: randomUUID(),
				revision: 2,
				source: created.settings.draft.source,
			}),
			{ code: "SOURCE_CONFLICT" },
		);
	} finally {
		await new Promise<void>((accept) => api.close(() => accept()));
		await f.jobs.close();
		await f.media.close();
		await f.db.close();
	}
});
