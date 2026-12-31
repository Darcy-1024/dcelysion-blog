import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { loadMusicData } from "../scripts/music-manager.js";
import type {
	CoverPaletteRecord,
	MusicPlayerConfig,
} from "../types/musicConfig";
import { createMusicDataAsset } from "./music-data";

const resolveUrl = (path: string) =>
	/^(https?:)?\/\//.test(path) ? path : `/blog/${path.replace(/^\//, "")}`;

test("music data uses base-aware paths and a hash of the emitted JSON", () => {
	const palette = {
		algorithmVersion: 1,
		generated: {
			dominant: [0.5, 0, 0],
			secondary: [0.6, 0, 0],
			accent: [0.7, 0, 0],
			neutral: [0.8, 0, 0],
			monochrome: true,
		},
	} satisfies CoverPaletteRecord;
	const config: MusicPlayerConfig = {
		mode: "local",
		local: {
			playlist: [
				{
					id: "song",
					name: "Song",
					artist: "Artist",
					url: "https://media.example/song.mp3",
					cover: "/cover.webp#artwork",
					lrc: "/lyrics.lrc",
				},
				{
					name: "Second song",
					artist: "Artist",
					url: "/second.mp3",
					lrc: "[00:00.00]Lyrics",
				},
			],
			coverPalettes: { "/cover.webp#palette": palette },
		},
	};
	const asset = createMusicDataAsset(config, resolveUrl);
	assert.ok(asset);
	assert.equal(
		asset.hash,
		createHash("sha256").update(asset.body).digest("hex").slice(0, 16),
	);
	assert.equal(asset.url, `/blog/assets/data/music-data.${asset.hash}.json`);
	assert.deepEqual(JSON.parse(asset.body), {
		localPlaylist: [
			{
				id: "song",
				name: "Song",
				artist: "Artist",
				url: "https://media.example/song.mp3",
				pic: "/blog/cover.webp#artwork",
				lrc: "/blog/lyrics.lrc",
			},
			{
				name: "Second song",
				artist: "Artist",
				url: "/blog/second.mp3",
				lrc: "[00:00.00]Lyrics",
			},
		],
		coverPalettes: { "/blog/cover.webp": palette },
	});
	assert.deepEqual(createMusicDataAsset(config, resolveUrl), asset);
	assert.deepEqual(createMusicDataAsset(config, resolveUrl, true), asset);
	const widget = createMusicDataAsset(
		{
			...config,
			widgetTrackLimit: 1,
			local: {
				...config.local,
				coverPalettes: {
					...config.local?.coverPalettes,
					"/extra.webp": palette,
				},
			},
		},
		resolveUrl,
		true,
	);
	assert.ok(widget);
	assert.notEqual(widget.hash, asset.hash);
	assert.deepEqual(JSON.parse(widget.body), {
		localPlaylist: JSON.parse(asset.body).localPlaylist.slice(0, 1),
		coverPalettes: { "/blog/cover.webp": palette },
	});
	assert.notEqual(
		createMusicDataAsset(config, (path) => path)?.hash,
		asset.hash,
	);
	assert.equal(createMusicDataAsset({ mode: "local" }, resolveUrl), null);
	assert.equal(
		createMusicDataAsset({ ...config, mode: "meting" }, resolveUrl),
		null,
	);
});

const data = { localPlaylist: [], coverPalettes: {} };

test("music data shares in-flight and completed requests for the same URL", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		Response.json(data),
	);
	const url = "/assets/data/music-data.0123456789abcdef.json";
	const pending = loadMusicData(url);
	assert.equal(loadMusicData(url), pending);
	assert.deepEqual(await pending, data);
	assert.equal(loadMusicData(url), pending);
	assert.equal(fetch.mock.callCount(), 1);
	await loadMusicData(url.replace("01234567", "fedcba98"));
	assert.equal(fetch.mock.callCount(), 2);
});

test("music data retries failed requests and rejects invalid payloads", async (t) => {
	const responses = [
		new Response(null, { status: 503 }),
		Response.json({ localPlaylist: [], coverPalettes: [] }),
		Response.json(data),
	];
	const fetch = t.mock.method(globalThis, "fetch", async () =>
		responses.shift(),
	);
	const url = "/assets/data/music-data.fedcba9876543210.json";
	await assert.rejects(loadMusicData(url), /503/);
	await assert.rejects(loadMusicData(url), /Invalid music data/);
	assert.deepEqual(await loadMusicData(url), data);
	assert.equal(fetch.mock.callCount(), 3);
});
