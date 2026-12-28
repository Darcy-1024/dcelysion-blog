import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import {
	type IAudioMetadata,
	LyricsContentType,
	TimestampFormat,
} from "music-metadata";
import type { MusicManifest } from "../src/config/contracts/manifests";
import { parseLRC } from "../src/utils/media-text";
import {
	applyApprovedBackfill,
	buildLyricsObjectKey,
	buildWordSyncedLrcFromYrc,
	classifyCandidate,
	dryRun,
	embeddedLyrics,
	injectWordTimingsIntoLrc,
	mergeBilingualLrc,
	normalizeLrcContent,
	parseFlacDuration,
	parseLocalWordLyrics,
	scanMusicManifest,
	uploadBackfill,
	validateApprovedPlan,
	verifyLosslessUpgrade,
} from "./sync-music-lyrics";

const lrc = "[00:01.20]测试行\n[00:03.00]第二行\n";
const url = "https://example.com/lyrics/first.lrc";
const cover = "https://example.com/cover.avif";
const first = {
	id: "first",
	name: "Night Sky",
	artist: "Test Artist",
	url: "/tracks/first.flac",
	extension: { source: "local" },
};
const second = { ...first, id: "second" };
const manifest: MusicManifest = {
	version: 1,
	tracks: [first, second],
	coverPalettes: {
		[cover]: {
			algorithmVersion: 1,
			generated: {
				dominant: [0.5, 0.1, 30],
				secondary: [0.5, 0.1, 40],
				accent: [0.5, 0.1, 50],
				neutral: [0.5, 0, 30],
				monochrome: false,
			},
		},
	},
	custom: { unchanged: true },
};
const approved = {
	trackId: first.id,
	action: "lrc",
	lrcFile: "first.lrc",
	url,
};
const instrument = { trackId: second.id, action: "instrumental" };
const readLrc = (file: string) => (file === approved.lrcFile ? lrc : undefined);

function flacHeader(sampleRate: number, totalSamples: number) {
	const header = Buffer.alloc(42);
	header.write("fLaC");
	header[4] = 0x80;
	header.writeUIntBE(34, 5, 3);
	header.writeUInt16BE(4096, 8);
	header.writeUInt16BE(4096, 10);
	header.writeBigUInt64BE(
		(BigInt(sampleRate) << 44n) |
			(1n << 41n) |
			(15n << 36n) |
			BigInt(totalSamples),
		18,
	);
	return header;
}

test("FLAC STREAMINFO preserves sample precision across all 36 sample-count bits", () => {
	const samples = 2 ** 32 + 31_337;
	const header = flacHeader(48_000, samples);
	assert.equal(parseFlacDuration(header), samples / 48_000);
	assert.equal(parseFlacDuration(header.subarray(0, 41)), undefined);
	assert.equal(parseFlacDuration(flacHeader(48_000, 0)), undefined);
	assert.equal(parseFlacDuration(flacHeader(0, samples)), undefined);
	header[4] = 0x84;
	assert.equal(parseFlacDuration(header), undefined);
});

test("bilingual LRC reserves exact matches and pairs the nearest unused translation within 150 ms", () => {
	const original =
		"[00:01.000]First\n[00:01.100]Second\n[00:03.000]Third\n[00:03.050]Fourth\n[00:05.000]Fifth";
	const translations =
		"[00:01.100]第二句\n[00:00.850]第一句\n[00:02.880]较远\n[00:03.080]第三句\n[00:05.000]翻译：某人\n[00:05.151]超出容差";
	const merged = mergeBilingualLrc(original, translations);
	assert.match(merged, /^\[00:01\.000\]First\n\[00:01\.000\]第一句\n/u);
	assert.deepEqual(
		parseLRC(merged).map(({ text, translation }) => [text, translation]),
		[
			["First", "第一句"],
			["Second", "第二句"],
			["Third", "第三句"],
			["Fourth", undefined],
			["Fifth", undefined],
		],
	);
	assert.equal(mergeBilingualLrc(`\uFEFF${lrc.replace(/\n/gu, "\r\n")}`), lrc);
	assert.equal(mergeBilingualLrc(lrc, "untimed"), lrc);
	assert.equal(mergeBilingualLrc("untimed", translations), "");
});

test("bilingual LRC reserves an external timestamp for an existing inline translation", () => {
	const original = "[00:01.000]First\n[00:01.000]第一句\n[00:01.100]Second";
	const external = "[00:01.000]重复译文";
	assert.deepEqual(parseLRC(mergeBilingualLrc(original, external)), [
		{ time: 1, text: "First", translation: "第一句" },
		{ time: 1.1, text: "Second" },
	]);
});

test("bilingual LRC preserves distinct originals clamped to zero by an offset", () => {
	const original =
		"[offset:500]\n[00:00.100]First\n[00:00.300]Second\n[00:01.000]Third";
	const external = "[offset:700]\n[00:00.500]第二句\n[00:01.200]第三句";
	assert.deepEqual(parseLRC(mergeBilingualLrc(original, external)), [
		{ time: 0, text: "First" },
		{ time: 0, text: "Second", translation: "第二句" },
		{ time: 0.5, text: "Third", translation: "第三句" },
	]);
});

test("scan partitions active tracks and excludes removed tracks from lyric counts", () => {
	assert.deepEqual(
		scanMusicManifest({
			...manifest,
			tracks: [
				first,
				{ ...second, lrc: "" },
				{ ...first, id: "inline", lrc },
				{ ...first, id: "remote", lrc: url },
				{ ...first, id: "pure", lrc: "[00:00.00]纯音乐" },
				{ ...first, id: "removed-with-lrc", removed: true, lrc },
				{ ...first, id: "removed-without-lrc", removed: true },
			],
		}),
		{
			total: 7,
			active: 5,
			removed: 2,
			existingLyrics: 2,
			instrumental: 1,
			missing: 2,
		},
	);
});

test("normalize LRC before calculating the full digest and short object key", () => {
	const content = normalizeLrcContent(
		"\uFEFF[00:01.20]测试行\r\n[00:03.00]第二行\r\r\n",
	);
	assert.equal(content, lrc);
	assert.equal(normalizeLrcContent(content), content);
	const sha256 = createHash("sha256").update(lrc).digest("hex");
	assert.deepEqual(buildLyricsObjectKey("track-123", content), {
		sha256,
		key: `lyrics/track-123-${sha256.slice(0, 12)}.lrc`,
	});
	assert.throws(
		() => buildLyricsObjectKey("../track-123", content),
		/Invalid track ID/u,
	);
	for (const invalid of [
		"",
		"plain text",
		"[00:01]",
		"[00:60]invalid",
		"[00:00]纯音乐",
		"<!doctype html>\n[00:01]test",
	]) {
		assert.equal(normalizeLrcContent(invalid), undefined);
	}
});

test("remote confidence requires comparable duration, title, artist and version", () => {
	const track = { ...first, duration: 180 };
	const candidate = {
		name: " Ｎｉｇｈｔ Sky ",
		artist: "Test  Artist",
		duration: 182,
		syncedLyrics: lrc,
	};
	assert.equal(classifyCandidate(track, candidate).status, "matched");
	assert.equal(
		classifyCandidate(track, { ...candidate, duration: 182.5 }).status,
		"review",
	);
	assert.equal(
		classifyCandidate(track, { ...candidate, duration: 175 }).status,
		"review",
	);
	assert.equal(
		classifyCandidate(track, { ...candidate, duration: 174.9 }).status,
		"not-found",
	);
	assert.equal(
		classifyCandidate(track, { ...candidate, duration: undefined }).status,
		"review",
	);
	assert.equal(
		classifyCandidate(track, { ...candidate, artist: "Another Artist" }).status,
		"not-found",
	);
	assert.equal(
		classifyCandidate(track, { ...candidate, name: "Day Sky" }).status,
		"not-found",
	);
	for (const version of [
		"Live",
		"2020 Remastered",
		"TV Size",
		"Remix",
		"Acoustic",
		"Piano",
		"Instrumental",
		"Director’s Edit",
	]) {
		const alternate = { ...candidate, name: `Night Sky (${version})` };
		assert.equal(classifyCandidate(track, alternate).status, "review", version);
		assert.equal(
			classifyCandidate({ ...track, name: `Night Sky - ${version}` }, alternate)
				.status,
			"matched",
			version,
		);
	}
	assert.equal(
		classifyCandidate(
			{ ...track, name: "Night Sky (2010 Remastered)" },
			{ ...candidate, name: "Night Sky (2020 Remastered)" },
		).status,
		"review",
	);
	for (const syncedLyrics of [
		undefined,
		null,
		"Untimed lyrics",
		"[00:00.00]instrumental",
	]) {
		assert.equal(
			classifyCandidate(track, { ...candidate, syncedLyrics }).status,
			"not-found",
		);
	}
});

test("preserve native tagged LRC and convert embedded millisecond timestamps", () => {
	const offsetLrc = "[offset:100]\n[00:01.20][00:03.00]测试行";
	const metadata: IAudioMetadata = {
		format: { tagTypes: [], trackInfo: [] },
		native: { vorbis: [{ id: "SYNCEDLYRICS", value: offsetLrc }] },
		common: {
			track: { no: null, of: null },
			disk: { no: null, of: null },
			movementIndex: { no: null, of: null },
			lyrics: [
				{
					contentType: LyricsContentType.lyrics,
					timeStampFormat: TimestampFormat.milliseconds,
					syncText: [{ timestamp: 60_007, text: "测试行" }],
				},
				{
					contentType: LyricsContentType.lyrics,
					timeStampFormat: TimestampFormat.mpegFrameNumber,
					syncText: [{ timestamp: 60_007, text: "帧号" }],
				},
			],
		},
		quality: { warnings: [] },
	};
	assert.deepEqual(embeddedLyrics(metadata), [offsetLrc, "[01:00.007]测试行"]);
});

test("local dry run exports competing candidates for review and skips filled tracks", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "music-lyrics-test-"));
	const localDir = join(directory, "source");
	const outDir = join(directory, "out");
	const alternate = "[00:01.30]不同的候选\n";
	const inputs = [
		join(localDir, "first.lrc"),
		join(localDir, "Test Artist - Night Sky.LRC"),
	];
	const outputs = [lrc, alternate].map((text) =>
		join(outDir, buildLyricsObjectKey(first.id, text).key),
	);
	t.after(async () => {
		for (const file of [
			...inputs,
			...outputs,
			join(outDir, "report.json"),
			join(outDir, "approved.draft.json"),
		])
			await rm(file, { force: true });
		for (const path of [join(outDir, "lyrics"), outDir, localDir, directory]) {
			await rmdir(path).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "ENOENT") throw error;
			});
		}
	});
	await mkdir(localDir);
	await writeFile(inputs[0], `\uFEFF${lrc.replace(/\n/gu, "\r\n")}`, "utf8");
	await writeFile(inputs[1], alternate, "utf8");
	const fixture = {
		...manifest,
		tracks: [
			first,
			{ ...second, name: "Other", lrc: url },
			{ ...second, id: "removed", removed: true },
			{
				...second,
				id: "missing",
				name: "Unlisted",
				url: "/tracks/unlisted.mp3",
			},
		],
	};
	const baselineSha256 = createHash("sha256")
		.update(JSON.stringify(fixture))
		.digest("hex");
	const result = await dryRun(fixture, baselineSha256, {
		localDir,
		outDir,
		source: "local",
	});
	assert.deepEqual(
		result.tracks.map(({ trackId, status }) => [trackId, status]),
		[
			["first", "review"],
			["missing", "not-found"],
		],
	);
	assert.deepEqual(
		result.tracks[0].candidates.map(({ status }) => status),
		["review", "review"],
	);
	assert.deepEqual(
		await Promise.all(outputs.map((path) => readFile(path, "utf8"))),
		[lrc, alternate],
	);
	assert.equal(
		JSON.parse(await readFile(result.reportPath, "utf8")).baselineSha256,
		baselineSha256,
	);
});

async function temporaryOutput(t: TestContext) {
	const base = await realpath(tmpdir());
	const path = await realpath(await mkdtemp(join(base, "music-lyrics-test-")));
	assert.equal(dirname(path), base);
	t.after(() => rm(path, { force: true, recursive: true }));
	return path;
}

test("dry run bounds audio reads, caches successful HTTPS probes and supports disabling new probes", async (t) => {
	const outDir = await temporaryOutput(t);
	const flac = flacHeader(48_000, 8_640_017);
	const wav = new Uint8Array(65_536);
	const waveHeader = Buffer.from(wav.buffer);
	const audioBytes = 48_000 * 2 * 180;
	waveHeader.write("RIFF");
	waveHeader.writeUInt32LE(audioBytes + 36, 4);
	waveHeader.write("WAVEfmt ", 8);
	waveHeader.writeUInt32LE(16, 16);
	waveHeader.writeUInt16LE(1, 20);
	waveHeader.writeUInt16LE(1, 22);
	waveHeader.writeUInt32LE(48_000, 24);
	waveHeader.writeUInt32LE(96_000, 28);
	waveHeader.writeUInt16LE(2, 32);
	waveHeader.writeUInt16LE(16, 34);
	waveHeader.write("data", 36);
	waveHeader.writeUInt32LE(audioBytes, 40);
	const flacUrl = "https://example.com/test.flac";
	const wavUrl = "https://example.com/test.wav";
	const ignoredUrl = "https://example.com/ignored.flac";
	const attempted: [string, string | null][] = [];
	let cancelled = false;
	t.mock.method(
		globalThis,
		"fetch",
		async (input: URL | string, init?: RequestInit) => {
			const url = String(input);
			attempted.push([url, new Headers(init?.headers).get("range")]);
			if (url === flacUrl)
				return new Response(Uint8Array.from(flac), {
					status: 206,
					headers: { "Content-Range": "bytes 0-41/987654" },
				});
			if (url === wavUrl)
				return new Response(wav, {
					status: 206,
					headers: { "Content-Range": `bytes 0-65535/${audioBytes + 44}` },
				});
			return new Response(
				new ReadableStream({
					cancel: () => {
						cancelled = true;
					},
				}),
			);
		},
	);
	const fixture = {
		...manifest,
		tracks: [
			{ ...first, url: flacUrl },
			{ ...second, url: wavUrl },
			{ ...first, id: "ignore-range", url: ignoredUrl },
			{
				...first,
				id: "known",
				url: "https://example.com/known.flac",
				duration: 90,
			},
		],
	};
	const options = { source: "local", outDir } as const;
	const result = await dryRun(fixture, "baseline", options);
	const durations = [8_640_017 / 48_000, 180, undefined, 90];
	assert.deepEqual(
		result.tracks.map(({ duration }) => duration),
		durations,
	);
	assert.deepEqual(
		result.tracks.flatMap(({ errors }) => errors),
		[],
	);
	assert.equal(cancelled, true);
	assert.deepEqual(
		attempted,
		[flacUrl, wavUrl, ignoredUrl].map((url) => [url, "bytes=0-65535"]),
	);
	assert.deepEqual(
		JSON.parse(await readFile(join(outDir, "duration-cache.json"), "utf8")),
		{
			[flacUrl]: durations[0],
			[wavUrl]: durations[1],
		},
	);
	attempted.length = 0;
	const cached = await dryRun(fixture, "baseline", {
		...options,
		probeDuration: false,
	});
	assert.deepEqual(
		cached.tracks.map(({ duration }) => duration),
		durations,
	);
	assert.deepEqual(attempted, []);
	await dryRun(fixture, "baseline", options);
	assert.deepEqual(attempted, [[ignoredUrl, "bytes=0-65535"]]);
});

test("NetEase prioritizes bilingual matches and drafts instrumental suggestions for review", async (t) => {
	const outDir = await temporaryOutput(t);
	const titles = [
		"Night Sky",
		"Piano Theme",
		"Quiet Theme",
		"Unlisted",
		"Needs Review",
	];
	const fixture = {
		...manifest,
		tracks: titles.map((name, index) => ({
			...first,
			id: `track-${index}`,
			name,
			duration: 180,
		})),
	};
	const searchSongs = (name: string, ids: number[]) =>
		ids.map((id) => ({
			id,
			name,
			artists: [{ name: first.artist }],
			duration: 180_250,
		}));
	const searches = [
		searchSongs(titles[0], [10, 11]),
		searchSongs(titles[1], [20]),
		searchSongs(titles[2], [30]),
		[],
		[],
	];
	const neteaseLyrics = new Map([
		[10, { lrc: { lyric: lrc } }],
		[11, { lrc: { lyric: lrc }, tlyric: { lyric: "[00:01.20]First line" } }],
		[20, { nolyric: true }],
		[30, { lrc: { lyric: "[00:00.00]纯音乐，请欣赏" } }],
	]);
	const lyricIds: number[] = [];
	const lrclibQueries: string[] = [];
	const searchQueries: string[] = [];
	const neteaseRequests: RequestInit[] = [];
	t.mock.method(
		globalThis,
		"fetch",
		async (input: URL | string, init?: RequestInit) => {
			const url = new URL(input);
			if (url.hostname === "music.163.com") {
				if (init) neteaseRequests.push(init);
				if (url.pathname === "/api/search/get/web") {
					const { s, type, limit } = Object.fromEntries(url.searchParams);
					searchQueries.push(`${s}|${type}|${limit}`);
					return Response.json({
						code: 200,
						result: {
							songs:
								searches[
									titles.findIndex((name) => s === `${name} ${first.artist}`)
								],
						},
					});
				}
				if (
					url.pathname === "/api/song/lyric" &&
					url.searchParams.get("lv") === "1" &&
					url.searchParams.get("tv") === "1"
				) {
					const id = Number(url.searchParams.get("id"));
					lyricIds.push(id);
					return Response.json({ code: 200, ...neteaseLyrics.get(id) });
				}
			}
			if (url.hostname === "lrclib.net") {
				const name = url.searchParams.get("track_name") ?? "";
				lrclibQueries.push(name);
				return Response.json(
					name === titles[4]
						? [
								{
									id: 100,
									trackName: name,
									artistName: first.artist,
									duration: 183,
									syncedLyrics: lrc,
								},
							]
						: [],
				);
			}
			throw new Error(`Unexpected request: ${url}`);
		},
	);
	const baseline = createHash("sha256")
		.update(JSON.stringify(fixture))
		.digest("hex");
	const result = await dryRun(fixture, baseline, { source: "all", outDir });
	assert.deepEqual(
		searchQueries,
		titles.map((name) => `${name} ${first.artist}|1|10`),
	);
	assert.deepEqual(lyricIds, [10, 11, 20, 30]);
	assert.deepEqual(lrclibQueries, titles.slice(1));
	for (const request of neteaseRequests) {
		const headers = new Headers(request.headers);
		assert.ok(request.signal);
		assert.ok(headers.get("user-agent"));
		assert.equal(headers.get("referer"), "https://music.163.com/");
	}
	assert.deepEqual(
		result.tracks.map(({ status, suggestedAction }) => [
			status,
			suggestedAction,
		]),
		[
			["matched", undefined],
			["review", "instrumental"],
			["review", "instrumental"],
			["not-found", undefined],
			["review", undefined],
		],
	);
	const [candidate, alternate] = result.tracks[0].candidates;
	assert.equal(candidate.neteaseId, 11);
	assert.equal(candidate.duration, 180.25);
	assert.equal(alternate.neteaseId, 10);
	assert.equal(
		parseLRC(await readFile(join(outDir, candidate.lrcFile), "utf8"))[0]
			.translation,
		"First line",
	);
	assert.deepEqual(
		result.tracks.slice(1, 3).map(({ candidates }) => candidates),
		[[], []],
	);
	assert.ok(fixture.tracks.every((track) => !("lrc" in track)));
	assert.deepEqual(
		JSON.parse(await readFile(result.reportPath, "utf8")).summary,
		{
			total: 5,
			matched: 1,
			review: 3,
			instrumentalSuggested: 2,
			notFound: 1,
			withTranslation: 1,
		},
	);
	const draft = JSON.parse(await readFile(result.draftPath, "utf8"));
	assert.deepEqual(draft, {
		baselineSha256: baseline,
		entries: [
			{ trackId: "track-0", action: "lrc", lrcFile: candidate.lrcFile },
			{ trackId: "track-1", action: "instrumental" },
			{ trackId: "track-2", action: "instrumental" },
			{ trackId: "track-3", action: "skip" },
			{ trackId: "track-4", action: "skip" },
		],
	});
	const explicit = await dryRun(fixture, baseline, {
		source: "netease",
		track: "track-3",
		outDir,
	});
	assert.equal(explicit.tracks[0].status, "not-found");
	assert.deepEqual(lrclibQueries, titles.slice(1));
});

test("validate the entire manifest baseline and reject stale recorded baselines", () => {
	const baselineSha256 = createHash("sha256")
		.update(JSON.stringify(manifest))
		.digest("hex");
	const plan = { baselineSha256, entries: [approved] };
	assert.deepEqual(validateApprovedPlan(manifest, plan, { readLrc }), [
		{ trackId: first.id, lrc: url },
	]);
	assert.throws(
		() => validateApprovedPlan({ ...manifest, custom: {} }, plan, { readLrc }),
		/baseline/u,
	);
	assert.throws(() =>
		validateApprovedPlan({ ...manifest, tracks: [first, first] }, plan, {
			readLrc,
		}),
	);
	assert.throws(() =>
		validateApprovedPlan({ ...manifest, tracks: undefined }, [], { readLrc }),
	);
});

test("reject duplicate, absent and removed IDs and protect existing lyrics", () => {
	assert.throws(
		() =>
			validateApprovedPlan(
				manifest,
				[approved, { ...approved, action: "skip" }],
				{ readLrc },
			),
		/Duplicate/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(manifest, [{ trackId: "absent", action: "skip" }], {
				readLrc,
			}),
		/Unknown/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(
				{ ...manifest, tracks: [{ ...first, removed: true }] },
				[approved],
				{ readLrc },
			),
		/removed/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(
				{ ...manifest, tracks: [{ ...first, lrc }] },
				[approved],
				{ readLrc },
			),
		/overwritten/u,
	);
	assert.deepEqual(
		validateApprovedPlan(manifest, [{ ...approved, action: "skip" }], {
			readLrc,
		}),
		[],
	);
});

test("require valid local LRC and either an approved HTTPS URL or upload intent", () => {
	const withoutUrl = { ...approved, url: undefined };
	assert.throws(
		() => validateApprovedPlan(manifest, [withoutUrl], { readLrc }),
		/--upload-r2/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(
				manifest,
				[{ ...approved, url: "http://example.com/x.lrc" }],
				{ readLrc },
			),
		/HTTPS/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(manifest, [{ ...approved, lrcFile: undefined }], {
				readLrc,
			}),
		/invalid synchronized LRC/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(manifest, [approved], {
				readLrc: () => "invalid LRC",
			}),
		/invalid synchronized LRC/u,
	);
	const { key } = buildLyricsObjectKey(first.id, lrc);
	const options = {
		readLrc,
		uploadR2: true,
		publicBase: "https://example.com/media/",
	};
	assert.deepEqual(validateApprovedPlan(manifest, [withoutUrl], options), [
		{
			trackId: first.id,
			lrc: `https://example.com/media/${key}`,
			upload: { key, content: lrc },
		},
	]);
	assert.deepEqual(validateApprovedPlan(manifest, [approved], options), [
		{ trackId: first.id, lrc: url },
	]);
});

test("backfill by ID preserves order, palettes and unknown fields and can be repeated", () => {
	const entries = [instrument, approved];
	const updates = validateApprovedPlan(manifest, entries, { readLrc });
	const next = applyApprovedBackfill(manifest, updates);
	assert.deepEqual(next, {
		...manifest,
		tracks: [
			{ ...first, lrc: url },
			{ ...second, lrc: "[00:00.00]纯音乐" },
		],
	});
	assert.equal(next.coverPalettes, manifest.coverPalettes);
	assert.equal(next.tracks[0].extension, first.extension);
	assert.equal(manifest.tracks[0].lrc, undefined);
	assert.deepEqual(
		applyApprovedBackfill(
			next,
			validateApprovedPlan(next, entries, { readLrc }),
		),
		next,
	);
	assert.throws(
		() =>
			applyApprovedBackfill(next, [
				{ trackId: first.id, lrc: "https://example.com/other.lrc" },
			]),
		/overwritten/u,
	);
});

test("public upload verification rejects HTTP errors, wrong media types, and mismatched bytes after PUT", async (t) => {
	const { action, trackId, lrcFile } = approved;
	const publicBase = "https://example.com/media/";
	const updates = validateApprovedPlan(
		manifest,
		[{ action, trackId, lrcFile }],
		{ readLrc, uploadR2: true, publicBase },
	);
	const upload = updates[0].upload;
	assert.ok(upload);
	let putFinished = false;
	let response: Response;
	const fetch = t.mock.method(
		globalThis,
		"fetch",
		(url: string | URL | Request, options?: RequestInit) => {
			assert.ok(putFinished);
			assert.equal(url, `${publicBase}${upload.key}`);
			assert.equal(options?.method, "GET");
			return Promise.resolve(response);
		},
	);
	const putObject = async (bucket: string, object: typeof upload) => {
		assert.equal(bucket, "fixture-bucket");
		assert.deepEqual(object, upload);
		await Promise.resolve();
		putFinished = true;
	};
	for (const [invalid, error] of [
		[new Response("missing", { status: 404 }), /HTTP 404/u],
		[Response.json({}), /expected text\/plain/u],
		[new Response("different lyrics"), /SHA-256 mismatch/u],
	] as const) {
		putFinished = false;
		response = invalid;
		await assert.rejects(
			uploadBackfill(updates, "fixture-bucket", publicBase, { putObject }),
			error,
		);
	}
	putFinished = false;
	response = new Response(upload.content);
	await uploadBackfill(updates, "fixture-bucket", publicBase, { putObject });
	assert.equal(fetch.mock.callCount(), 4);
});

test("upload backfill runs at most four PUTs concurrently and verifies each finished object", async () => {
	const publicBase = "https://example.com";
	const updates = Array.from({ length: 9 }, (_, index) => {
		const trackId = `fixture-${index}`;
		const { key } = buildLyricsObjectKey(trackId, lrc);
		return {
			trackId,
			lrc: `${publicBase}/${key}`,
			upload: { key, content: lrc },
		};
	});
	const finished = new Set<string>();
	const verified = new Set<string>();
	let active = 0;
	let peak = 0;
	await uploadBackfill(updates, "fixture-bucket", publicBase, {
		putObject: async (_bucket, { key }) => {
			peak = Math.max(peak, ++active);
			await Promise.resolve();
			active--;
			finished.add(`${publicBase}/${key}`);
		},
		verifyPublicUrl: async (url, expectedSha256) => {
			assert.ok(finished.has(url));
			assert.equal(
				expectedSha256,
				createHash("sha256").update(lrc).digest("hex"),
			);
			verified.add(url);
		},
	});
	assert.equal(peak, 4);
	assert.deepEqual(verified, new Set(updates.map(({ lrc }) => lrc)));
});

const baseWithWords =
	"\uFEFF[ti:Fixture]\r\n[offset:+100]\r\n\r\n  [00:01.00]  Hello,  world!  \r\n" +
	"[00:01.00]Manual translation\r\n[00:08][00:09]Repeat\r\n";
const matchingYrc = "[905,900](925,175,0)Hello,  (1200,300,0)world!";
const baseForApproval = baseWithWords.replace(
	"[00:08][00:09]Repeat",
	"[00:08]Next line",
);
const yrcForApproval = `${matchingYrc}\n[7900,400](7900,200,0)Next (8100,200,0)line`;

const readingYrc =
	"[21550,3710](21550,1170,0)最(22720,1020,0)后(23740,50,0)（" +
	"(23790,50,0)さ(23840,50,0)い(23890,70,0)ご(23960,70,0)）(24030,1230,0)の";
const japaneseBase = "[00:21.58]最後の\n[00:21.58]Manual translation\n";

const replacementYrc = [
	"[0,100]作詞：Fixture",
	"[3000,400](3000,100,0)星(3100,0,0)（ほし）(3200,200,0)明",
	"[6000,400](6000,200,0)Next (6200,200,0)line",
].join("\n");
const replacementBase =
	"[00:00]作詞：Fixture\n[00:03]星明\n[00:03]First manual\n" +
	"[00:04.490]Next line\n[00:04.490]Second manual\n";

test("timed replacement validates and applies, with explicit approval for translation loss", () => {
	const fixture = { ...manifest, tracks: [{ ...first, lrc: replacementBase }] };
	const hash = (value: string) =>
		createHash("sha256").update(value).digest("hex");
	const baseEntry = {
		trackId: first.id,
		action: "upgrade-lrc",
		previousLrc: replacementBase,
		previousSha256: hash(replacementBase),
	};
	const content =
		"[00:00]出品：HOYO-MiX\n[00:01]录音棚：Fixture\n" +
		"[00:04]<00:04>星<00:04.200>明\n[00:04]First manual\n" +
		"[00:06]<00:06>Next <00:06.200>line\n[00:06]Second manual\n";
	const validate = (
		candidate: string,
		mode: "timed-replace" | "yrc-replace" = "timed-replace",
		allowTranslationLoss?: boolean,
	) => {
		const { key, sha256 } = buildLyricsObjectKey(first.id, candidate);
		return validateApprovedPlan(
			fixture,
			{
				baselineSha256: hash(JSON.stringify(fixture)),
				entries: [
					{ ...baseEntry, mode, allowTranslationLoss, lrcFile: key, sha256 },
				],
			},
			{ readLrc: () => candidate, uploadR2: true },
		);
	};
	const updates = validate(content);
	const { key } = buildLyricsObjectKey(first.id, content);
	assert.deepEqual(updates[0].upload, { key, content });
	assert.equal(
		applyApprovedBackfill(fixture, updates).tracks[0].lrc,
		`https://music.dcelysion.cn/${key}`,
	);
	const partial = content.replace("[00:06]Second manual\n", "");
	for (const mode of ["timed-replace", "yrc-replace"] as const) {
		assert.throws(
			() => validate(partial, mode),
			/Preserved only 1\/2 base translations/u,
		);
		assert.equal(validate(partial, mode, true).length, 1);
	}
});

test("lossless approval rejects a candidate below 85% vocal word coverage", () => {
	const base = "[00:01]First line\n[00:03]Next line\n[00:05]Plain\n";
	const content =
		"[00:01]<00:01>First <00:01.200>line\n" +
		"[00:03]<00:03>Next <00:03.200>line\n[00:05]Plain\n";
	assert.equal(verifyLosslessUpgrade(base, content).upgradedLines, 2);
	const fixture = { ...manifest, tracks: [{ ...first, lrc: base }] };
	const { key, sha256 } = buildLyricsObjectKey(first.id, content);
	const plan = {
		baselineSha256: createHash("sha256")
			.update(JSON.stringify(fixture))
			.digest("hex"),
		entries: [
			{
				trackId: first.id,
				action: "upgrade-lrc",
				mode: "lossless",
				previousLrc: base,
				previousSha256: createHash("sha256").update(base).digest("hex"),
				lrcFile: key,
				sha256,
			},
		],
	};
	assert.throws(
		() => validateApprovedPlan(fixture, plan, { readLrc: () => content }),
		/Insufficient vocal word coverage: 2\/3/u,
	);
});

test("YRC replacement strips zero-duration readings, keeps pauses, and reattaches manual translations", () => {
	const result = buildWordSyncedLrcFromYrc(
		replacementBase,
		parseLocalWordLyrics(replacementYrc, ".yrc"),
	);
	assert.equal(
		result.content,
		"[00:00.000]作詞：Fixture\n" +
			"[00:03.000]<00:03.000>星<00:03.100><00:03.200>明<00:03.400>\n" +
			"[00:03.000]First manual\n" +
			"[00:06.000]<00:06.000>Next <00:06.200>line<00:06.400>\n" +
			"[00:06.000]Second manual\n",
	);
	assert.deepEqual(result.metrics, {
		vocalLines: 2,
		wordSyncedLines: 2,
		coverage: 1,
		baseTranslations: 2,
		preservedTranslations: 2,
	});
	assert.deepEqual(result.reasons, []);
});

test("YRC translations match once in order, preferring exact timestamps within the tolerance", () => {
	const base =
		"[00:00]credit\n[00:00]far away\n" +
		"[00:02.900]original\n[00:02.900]near match\n" +
		"[00:03]original\n[00:03]exact match\n" +
		"[00:07.600]original\n[00:07.600]boundary match\n";
	const result = buildWordSyncedLrcFromYrc(
		base,
		parseLocalWordLyrics(replacementYrc, ".yrc"),
	);
	assert.deepEqual(
		parseLRC(result.content ?? "").map(({ translation }) => translation),
		[undefined, "exact match", "boundary match"],
	);
	assert.equal(result.metrics.preservedTranslations, 2);
	assert.match(result.reasons.join("\n"), /Preserved 2\/4/u);
});

test("YRC replacement requires two timed vocal lines and accepts exactly 85% vocal coverage", () => {
	const source = (timed: number) =>
		parseLocalWordLyrics(
			[
				"[0,100]混音：Fixture",
				"[500,100]",
				...Array.from({ length: 20 }, (_, index) => {
					const ms = (index + 1) * 1000;
					return index < timed
						? `[${ms},200](${ms},100,0)one (${ms + 100},100,0)line`
						: `[${ms},200]plain line`;
				}),
			].join("\n"),
			".yrc",
		);
	const boundary = buildWordSyncedLrcFromYrc("", source(17));
	assert.equal(boundary.metrics.coverage, 0.85);
	assert.match(boundary.content ?? "", /\[00:18\.000\]plain line/u);
	const under = buildWordSyncedLrcFromYrc("", source(16));
	assert.equal(under.content, undefined);
	assert.match(
		under.reasons.join("\n"),
		/Insufficient vocal word coverage: 16\/20/u,
	);
	assert.ok(
		buildWordSyncedLrcFromYrc("", source(16), { minCoverage: 0.8 }).content,
	);
	const one = buildWordSyncedLrcFromYrc("", source(1).slice(0, 3));
	assert.equal(one.metrics.coverage, 1);
	assert.equal(one.content, undefined);
	assert.match(one.reasons.join("\n"), /at least 2 lines/u);
});

test("YRC readings extend the preceding character and preserve the original lyric and translation", () => {
	const result = injectWordTimingsIntoLrc(
		japaneseBase,
		parseLocalWordLyrics(readingYrc, ".yrc"),
	);
	assert.equal(
		result.content,
		"[00:21.58]<00:21.550>最<00:22.720>後<00:24.030>の<00:25.260>\n[00:21.58]Manual translation\n",
	);
	assert.equal(result.metrics?.upgradedLines, 1);
	assert.deepEqual(result.reasons, []);
	assert.equal(parseLRC(result.content ?? "")[0]?.words?.[1].endMs, 24030);
});

test("YRC fallback preserves width and variants, prefers exact text, and rejects unsafe alignment", () => {
	const source = parseLocalWordLyrics(
		"[1000,300](1000,100,0)残 (1100,100,0)顷(1200,100,0)个让",
		".yrc",
	);
	const exact = "[00:01.00]残 顷个让\n";
	const variant = "[00:01.20]殘　頃個讓\n";
	const result = injectWordTimingsIntoLrc(variant, source);
	assert.ok(result.content?.includes(">殘　<00:01.100>頃<00:01.200>個讓"));
	assert.equal(
		verifyLosslessUpgrade(variant, result.content ?? "").upgradedLines,
		1,
	);
	const both = injectWordTimingsIntoLrc(exact + variant, source);
	assert.ok(both.content?.endsWith(variant));
	assert.match(both.reasons.join("\n"), /multiple base lines/u);
	for (const base of [
		variant.replace("01.20", "01.501"),
		variant.replace("殘", "余"),
		variant.replace("殘", "殘存"),
		variant + variant.replace("01.20", "01.30"),
	]) {
		const rejected = injectWordTimingsIntoLrc(base, source);
		assert.equal(rejected.content, undefined);
		assert.match(
			rejected.reasons.join("\n"),
			/one-to-one|multiple base lines/u,
		);
	}
	const mixedReading = readingYrc.replace("さ", "さ1");
	assert.equal(
		injectWordTimingsIntoLrc(
			japaneseBase,
			parseLocalWordLyrics(mixedReading, ".yrc"),
		).content,
		undefined,
	);
});

test("word runs cache exact remote base bytes and isolate failed base requests even with source local", async (t) => {
	const directory = await temporaryOutput(t);
	const localDir = join(directory, "local");
	const outDir = join(directory, "out");
	await mkdir(localDir);
	await writeFile(join(localDir, "first.yrc"), yrcForApproval);
	const unavailable = "https://example.com/lyrics/unavailable.lrc";
	const requests: string[] = [];
	t.mock.method(globalThis, "fetch", (input: string, options: RequestInit) => {
		requests.push(String(input));
		assert.equal(options.redirect, "error");
		assert.ok(options.signal instanceof AbortSignal);
		if (String(input) === unavailable) throw new Error("Fixture is offline");
		assert.equal(String(input), url);
		return new Response(baseForApproval);
	});
	const fixture = {
		...manifest,
		tracks: [
			{ ...second, url: "/tracks/second.flac", lrc: unavailable },
			{ ...first, lrc: url },
		],
	};
	const hash = (text: string) =>
		createHash("sha256").update(text).digest("hex");
	const options = {
		target: "words",
		source: "local",
		localDir,
		outDir,
	} as const;
	const run = await dryRun(fixture, hash(JSON.stringify(fixture)), options);
	assert.equal(run.summary.matched, 1);
	assert.match(run.tracks[0].errors.join("\n"), /Fixture is offline/u);
	const cached = await readFile(
		join(outDir, "base-lyrics", `first-${hash(url).slice(0, 12)}.lrc`),
		"utf8",
	);
	assert.equal(cached, baseForApproval);
	const plan = JSON.parse(await readFile(run.draftPath, "utf8"));
	assert.equal(plan.entries[1].previousSha256, hash(cached));
	assert.equal(
		validateApprovedPlan(fixture, plan, {
			readBaseLrc: () => cached,
			readLrc: () =>
				injectWordTimingsIntoLrc(
					cached,
					parseLocalWordLyrics(yrcForApproval, ".yrc"),
				).content,
		}).length,
		1,
	);
	await dryRun(fixture, hash(JSON.stringify(fixture)), options);
	assert.deepEqual(requests, [unavailable, url, unavailable]);
});

test("NetEase word mode requests YRC and spaces searches and lyric requests", async (t) => {
	const outDir = await temporaryOutput(t);
	const waits: number[] = [];
	const calls: string[] = [];
	t.mock.method(Date, "now", () => 10_000);
	const fixture = {
		...manifest,
		tracks: [
			{ ...first, duration: 90, lrc: japaneseBase },
			{ ...second, duration: 90, lrc: japaneseBase },
		],
	};
	t.mock.method(globalThis, "fetch", (input: URL) => {
		assert.equal(input.hostname, "music.163.com");
		calls.push(input.pathname);
		if (input.pathname === "/api/search/get/web")
			return Response.json({
				code: 200,
				result: {
					songs: [
						{
							id: 4,
							name: first.name,
							artists: [{ name: first.artist }],
							duration: 90_000,
						},
					],
				},
			});
		assert.equal(input.pathname, "/api/song/lyric");
		for (const key of ["lv", "tv", "yv", "ytv"])
			assert.equal(input.searchParams.get(key), "1");
		return Response.json({ code: 200, yrc: { lyric: readingYrc } });
	});
	const result = await dryRun(fixture, "fixture", {
		target: "words",
		source: "all",
		outDir,
		waitForNetease: async (ms) => {
			waits.push(ms);
		},
	});
	assert.deepEqual(calls, [
		"/api/search/get/web",
		"/api/song/lyric",
		"/api/search/get/web",
		"/api/song/lyric",
	]);
	assert.deepEqual(waits, [0, 1200, 400, 1200]);
	assert.equal(result.summary.matched, 2);
	assert.ok(
		result.tracks.every(({ candidates }) => candidates[0].neteaseId === 4),
	);
});

test("NetEase word dry run drafts lossless upgrades, skips YRC replacements for review, and rejects partial YRC", async (t) => {
	const outDir = await temporaryOutput(t);
	const losslessBase = replacementBase.replaceAll("00:04.490", "00:06");
	const fixture = {
		...manifest,
		tracks: [
			{ ...first, duration: 90, lrc: losslessBase },
			{ ...second, duration: 90, lrc: url },
			{ ...first, id: "third", duration: 90, lrc: replacementBase },
		],
	};
	let lyricsRequests = 0;
	t.mock.method(globalThis, "fetch", (input: URL | string) => {
		if (String(input) === url) return new Response(replacementBase);
		assert.ok(input instanceof URL);
		assert.equal(input.hostname, "music.163.com");
		if (input.pathname === "/api/search/get/web")
			return Response.json({
				code: 200,
				result: {
					songs: [
						{
							id: 4,
							name: first.name,
							artists: [{ name: first.artist }],
							duration: 90_000,
						},
					],
				},
			});
		assert.equal(input.pathname, "/api/song/lyric");
		// Use a reading-free line so the first track aligns exactly.
		const full = replacementYrc.replace("(3100,0,0)（ほし）", "");
		lyricsRequests++;
		const lyric =
			lyricsRequests === 1
				? full.slice(full.indexOf("\n") + 1)
				: lyricsRequests === 3
					? `${full}\n[10000,400]Plain`
					: full;
		return Response.json({ code: 200, yrc: { lyric } });
	});
	const hash = (value: string) =>
		createHash("sha256").update(value).digest("hex");
	const baselineSha256 = hash(JSON.stringify(fixture));
	const result = await dryRun(fixture, baselineSha256, {
		target: "words",
		source: "netease",
		outDir,
		waitForNetease: async () => {},
	});
	const [lossless, replaced, partial] = result.tracks;
	assert.equal(lossless.status, "matched", JSON.stringify(lossless));
	assert.equal(lossless.candidates[0].mode, undefined);
	assert.equal(replaced.status, "review");
	assert.equal(replaced.candidates[0].mode, "yrc-replace");
	assert.equal(replaced.candidates[0].metrics?.coverage, 1);
	assert.equal(partial.candidates.length, 0, JSON.stringify(partial));
	assert.match(partial.errors.join("\n"), /Insufficient vocal word coverage/u);
	const plan = JSON.parse(await readFile(result.draftPath, "utf8"));
	assert.equal(plan.entries[0].action, "upgrade-lrc");
	assert.equal(plan.entries[0].mode, undefined);
	assert.deepEqual(plan.entries[1], { trackId: second.id, action: "skip" });
	assert.equal(plan.entries[2].action, "skip");
	const { lrcFile, sha256, mode } = replaced.candidates[0];
	const entry = {
		trackId: second.id,
		action: "upgrade-lrc",
		mode,
		previousLrc: url,
		previousSha256: hash(replacementBase),
		lrcFile,
		sha256,
	};
	const content = await readFile(join(outDir, entry.lrcFile), "utf8");
	const replacementPlan = { baselineSha256, entries: [entry] };
	const options = {
		readBaseLrc: () => replacementBase,
		readLrc: () => content,
	};
	const updates = validateApprovedPlan(fixture, replacementPlan, options);
	assert.equal(updates.length, 1);
	assert.match(
		applyApprovedBackfill(fixture, updates).tracks[1].lrc ?? "",
		/\/lyrics\//u,
	);
	assert.equal(parseLRC(content)[2].translation, "Second manual");
	for (const [change, message] of [
		[{ mode: undefined }, /timestamps changed/u],
		[{ mode: "lossless" }, /timestamps changed/u],
		[{ previousLrc: `${url}?changed` }, /reference changed/u],
		[{ previousSha256: hash("changed base") }, /base LRC/u],
		[{ sha256: hash("changed candidate") }, /candidate LRC/u],
	] as const) {
		assert.throws(
			() =>
				validateApprovedPlan(
					fixture,
					{ baselineSha256, entries: [{ ...entry, ...change }] },
					options,
				),
			message,
		);
	}
	assert.throws(
		() =>
			validateApprovedPlan(
				fixture,
				{ ...replacementPlan, baselineSha256: hash("stale") },
				options,
			),
		/manifest has changed/u,
	);
	for (const [candidate, error] of [
		["not LRC", /Invalid or instrumental/u],
		["[00:00]纯音乐", /Invalid or instrumental/u],
		[`${content}[00:12]<00:xx>Malformed\n`, /leaked word tags/u],
		[`${content}[00:12]Plain\n`, /Insufficient vocal word coverage/u],
	] as const) {
		assert.throws(
			() =>
				validateApprovedPlan(
					fixture,
					{
						baselineSha256,
						entries: [{ ...entry, sha256: hash(candidate) }],
					},
					{ ...options, readLrc: () => candidate },
				),
			error,
		);
	}
	const sameKey = `https://example.com/${entry.lrcFile}?version=old`;
	const sameObjectFixture = {
		...fixture,
		tracks: [{ ...second, lrc: sameKey }],
	};
	assert.throws(
		() =>
			validateApprovedPlan(
				sameObjectFixture,
				{
					baselineSha256: hash(JSON.stringify(sameObjectFixture)),
					entries: [{ ...entry, previousLrc: sameKey }],
				},
				options,
			),
		/new object key/u,
	);
});

test("line-only matches fall through to LRCLIB, which distinguishes timing bases and rejects coarse lines", async (t) => {
	const directory = await temporaryOutput(t);
	const localDir = join(directory, "local");
	await mkdir(localDir);
	const base =
		"[00:21.58]一二三\n[00:21.58]Manual translation\n[00:32]四五\n" +
		"[00:40]中国文字测试样本甲乙\n[00:01]ab\n[00:50]Hello  world\n";
	await writeFile(join(localDir, "first.lrc"), base);
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", (input: URL) => {
		calls.push(input.hostname + input.pathname);
		if (input.pathname === "/api/search/get/web")
			return Response.json({
				code: 200,
				result: {
					songs: [
						{
							id: 4,
							name: first.name,
							artists: [{ name: first.artist }],
							duration: 90_000,
						},
					],
				},
			});
		if (input.pathname === "/api/song/lyric")
			return Response.json({ code: 200, lrc: { lyric: base } });
		assert.equal(input.hostname, "lrclib.net");
		const song = {
			trackName: first.name,
			artistName: first.artist,
			duration: 90,
		};
		return Response.json([
			{ ...song, id: 1, hasWordSync: false, lyricsfile: "invalid: [" },
			{ ...song, id: 2, hasWordSync: true, lyricsfile: null },
			{
				...song,
				id: 3,
				hasWordSync: true,
				lyricsfile: `lines:
  - start_ms: 21580
    end_ms: 31100
    words:
      - { start_ms: 21580, text: 一 }
      - { start_ms: 28950, text: 二 }
      - { start_ms: 30117, text: 三 }
  - start_ms: 32000
    end_ms: 33000
    words:
      - { start_ms: 0, end_ms: 200, text: 四 }
      - { start_ms: 300, end_ms: 800, text: 五 }
  - start_ms: 40000
    end_ms: 41000
    words:
      - { start_ms: 0, text: 中国文字测 }
      - { start_ms: 500, text: 试样本甲乙 }
  - start_ms: 1000
    end_ms: 6000
    words:
      - { start_ms: 1000, text: a }
      - { start_ms: 1300, text: b }
  - start_ms: 50000
    duration_ms: 1000
    text: "Hello  world"
    words:
      - { start_ms: 0, word: Hello }
      - { start_ms: 200, word: world }`,
			},
		]);
	});
	const outDir = join(directory, "out");
	const result = await dryRun(
		{ ...manifest, tracks: [{ ...first, duration: 90, lrc: base }] },
		"fixture",
		{
			target: "words",
			source: "all",
			localDir,
			outDir,
			waitForNetease: async () => {},
		},
	);
	assert.deepEqual(calls, [
		"music.163.com/api/search/get/web",
		"music.163.com/api/song/lyric",
		"lrclib.net/api/search",
	]);
	const [track] = result.tracks;
	const [candidate] = track.candidates;
	assert.equal(candidate.lrclibId, 3);
	assert.equal(candidate.metrics?.upgradedLines, 3);
	assert.deepEqual(track.errors, [
		"LRCLIB 3: 40000 ms: Coarsely segmented LRCLIB line",
		"LRCLIB 3: 1000 ms: Ambiguous or out-of-bounds LRCLIB word times",
	]);
	const content = await readFile(join(outDir, candidate.lrcFile), "utf8");
	assert.ok(content.includes("<00:21.580>一<00:28.950>二<00:30.117>三"));
	assert.ok(
		content.includes("<00:32.000>四<00:32.200><00:32.300>五<00:32.800>"),
	);
	assert.ok(content.includes("[00:40]中国文字测试样本甲乙\n[00:01]ab\n"));
	assert.ok(content.includes("<00:50.000>Hello  <00:50.200>world"));
	assert.equal(verifyLosslessUpgrade(base, content).upgradedLines, 3);
});

test("injects absolute YRC times losslessly with the baseline offset and bilingual layout", () => {
	const timings = parseLocalWordLyrics(matchingYrc, ".yrc");
	assert.deepEqual(timings[0].words, [
		{ startMs: 925, endMs: 1100, text: "Hello,  " },
		{ startMs: 1200, endMs: 1500, text: "world!" },
	]);
	const result = injectWordTimingsIntoLrc(baseWithWords, timings);
	assert.equal(
		result.content,
		baseWithWords
			.slice(1)
			.replaceAll("\r\n", "\n")
			.replace(
				"Hello,  world!",
				"<00:01.025>Hello,  <00:01.200><00:01.300>world!<00:01.600>",
			),
	);
	assert.deepEqual(result.metrics, {
		upgradedLines: 1,
		wordSyncedLines: 1,
		coverage: 1 / 3,
		medianDeviationMs: 25,
		p95DeviationMs: 25,
	});
	assert.deepEqual(result.reasons, []);
	assert.equal(
		parseLRC(result.content ?? "")[0].translation,
		"Manual translation",
	);
});

test("imports the TTML subset and rejects overlapping word and line intervals", () => {
	const source =
		`<p begin="00:00:01.000" end="00:02.000"><span begin='1.025s' end='1.300s'>A &amp;</span> ` +
		`<span begin="00:01.400" end="00:01.600">B</span></p>`;
	assert.deepEqual(parseLocalWordLyrics(source, ".ttml"), [
		{
			startMs: 1000,
			endMs: 2000,
			text: "A & B",
			words: [
				{ startMs: 1025, endMs: 1300, text: "A & " },
				{ startMs: 1400, endMs: 1600, text: "B" },
			],
		},
	]);
	assert.match(
		parseLocalWordLyrics(source.replace("00:01.400", "00:01.200"), ".ttml")[0]
			.reason ?? "",
		/Overlapping/u,
	);
	assert.ok(
		parseLocalWordLyrics(source + source, ".ttml").every(
			({ words, reason }) => !words && reason === "Overlapping lyric lines",
		),
	);
	const nested = source.replace("A &amp;", "<span>A &amp;</span>");
	assert.equal(
		parseLocalWordLyrics(nested, ".ttml")[0].reason,
		"Unsupported TTML span layout",
	);
	const overlap = parseLocalWordLyrics(
		"[905,900](925,400,0)Hello,  (1200,300,0)world!",
		".yrc",
	);
	assert.equal(overlap[0].text, "Hello,  world!");
	assert.equal(overlap[0].words, undefined);
	assert.match(
		injectWordTimingsIntoLrc(baseWithWords, overlap).reasons.join("\n"),
		/Overlapping/u,
	);
});

test("imports Enhanced LRC offsets while detecting same-time multivoice rows", () => {
	const lrcSource =
		"[offset:+100]\n[00:01.005]<00:01.025>Hello,  <00:01.200><00:01.300>world!\n[00:01.005]Translation";
	const [line] = parseLocalWordLyrics(lrcSource, ".lrc");
	assert.equal(line.startMs, 905);
	assert.deepEqual(line.words, [
		{ startMs: 925, endMs: 1100, text: "Hello,  " },
		{ startMs: 1200, text: "world!" },
	]);
	assert.equal(
		parseLocalWordLyrics(
			`${lrcSource}\n[00:01.005]<00:01.050>Other <00:01.400>voice`,
			".lrc",
		)[0].reason,
		"Overlapping lyric lines",
	);
});

test("rejects raw edits, semantic edits, ambiguous matches and unchanged candidates", () => {
	const source = parseLocalWordLyrics(matchingYrc, ".yrc");
	const { content } = injectWordTimingsIntoLrc(baseWithWords, source);
	assert.ok(content);
	for (const modified of [
		content.replace("Manual", "Edited"),
		content.replace("[00:01.00]", "[00:01.000]"),
		content.replace("[offset:+100]", "[offset:+000]"),
		content.replace("Hello,  ", "Hello, "),
		content.trimEnd(),
	])
		assert.throws(
			() => verifyLosslessUpgrade(baseWithWords, modified),
			/changed/u,
		);
	assert.throws(
		() => verifyLosslessUpgrade(baseWithWords, baseWithWords),
		/No effective/u,
	);
	const translationFirst = "[00:01]Manual translation\n[00:01]Hello,  world!\n";
	const candidate = translationFirst.replace(
		"Hello,  world!",
		"<00:01>Hello,  <00:01.5>world!",
	);
	assert.throws(
		() => verifyLosslessUpgrade(translationFirst, candidate),
		/semantics changed/u,
	);
	const literal = "[offset:+100]\n[00:01]Hello,  <00:01.300>world!";
	assert.match(
		injectWordTimingsIntoLrc(literal, source).reasons.join("\n"),
		/Ambiguous/u,
	);
	const repeated = "[offset:+100]\n[00:01][00:04]Hello,  world!";
	assert.equal(injectWordTimingsIntoLrc(repeated, source).content, undefined);
	const near = "[offset:+100]\n[00:01]Hello,  world!\n[00:01.25]Hello,  world!";
	assert.match(
		injectWordTimingsIntoLrc(near, source).reasons.join("\n"),
		/multiple base lines/u,
	);
});

test("millisecond SYLT combines explicit lines and sends unsegmented syllables for review", () => {
	const metadata = (
		chunks: { timestamp: number; text: string }[],
	): IAudioMetadata => ({
		format: { tagTypes: [], trackInfo: [] },
		native: {},
		common: {
			track: { no: null, of: null },
			disk: { no: null, of: null },
			movementIndex: { no: null, of: null },
			lyrics: [
				{
					contentType: LyricsContentType.lyrics,
					timeStampFormat: TimestampFormat.milliseconds,
					syncText: chunks,
				},
			],
		},
		quality: { warnings: [] },
	});
	const syllables = [
		{ timestamp: 1000, text: "Hel" },
		{ timestamp: 1100, text: "lo" },
	];
	assert.deepEqual(
		embeddedLyrics(
			metadata([
				...syllables,
				{ timestamp: 3000, text: "\nNext " },
				{ timestamp: 3100, text: "line" },
			]),
		),
		["[00:01.000]Hello\n[00:03.000]Next line"],
	);
	const reasons: string[] = [];
	assert.deepEqual(
		embeddedLyrics(metadata(syllables), (reason) => reasons.push(reason)),
		[],
	);
	assert.match(reasons[0], /line boundaries/u);
});

test("word upgrade dry run and approval revalidate external baseline and candidate entirely offline", async (t) => {
	const directory = await temporaryOutput(t);
	const localDir = join(directory, "local");
	const baseLyricsDir = join(directory, "base");
	const outDir = join(directory, "out");
	await mkdir(localDir);
	await mkdir(baseLyricsDir);
	await writeFile(join(localDir, "first.yrc"), yrcForApproval);
	await writeFile(join(baseLyricsDir, "first.lrc"), baseForApproval);
	const fetch = t.mock.method(globalThis, "fetch", () => {
		throw new Error("Unexpected network request");
	});
	const fixture = { ...manifest, tracks: [{ ...first, lrc: url }] };
	const hash = (value: string) =>
		createHash("sha256").update(value).digest("hex");
	const baselineSha256 = hash(JSON.stringify(fixture));
	const result = await dryRun(fixture, baselineSha256, {
		target: "words",
		source: "all",
		localDir,
		baseLyricsDir,
		outDir,
	});
	assert.equal(result.summary.matched, 1);
	assert.equal(fetch.mock.callCount(), 0);
	const plan = JSON.parse(await readFile(result.draftPath, "utf8"));
	const [entry] = plan.entries;
	const content = await readFile(join(outDir, entry.lrcFile), "utf8");
	const object = buildLyricsObjectKey(first.id, content);
	assert.deepEqual(entry, {
		trackId: first.id,
		action: "upgrade-lrc",
		previousLrc: url,
		previousSha256: hash(baseForApproval),
		lrcFile: object.key,
		sha256: object.sha256,
	});
	const options = {
		readLrc: () => content,
		readBaseLrc: () => baseForApproval,
	};
	const updates = validateApprovedPlan(fixture, plan, options);
	assert.equal(updates[0].upload, undefined);
	assert.equal(
		applyApprovedBackfill(fixture, updates).tracks[0].lrc,
		`https://music.dcelysion.cn/${object.key}`,
	);
	assert.equal(fixture.tracks[0].lrc, url);
	const inline = {
		...fixture,
		tracks: [
			{ ...first, lrc: baseForApproval.slice(1).replaceAll("\r\n", "\n") },
		],
	};
	const inlineLrc = inline.tracks[0].lrc;
	const inlinePlan = {
		baselineSha256: hash(JSON.stringify(inline)),
		entries: [
			{ ...entry, previousLrc: inlineLrc, previousSha256: hash(inlineLrc) },
		],
	};
	assert.equal(
		validateApprovedPlan(inline, inlinePlan, { readLrc: options.readLrc })
			.length,
		1,
	);
	assert.equal(
		scanMusicManifest(
			{ ...fixture, tracks: [{ ...first, lrc: content }] },
			{ includeWordSynced: true },
		).wordSynced,
		1,
	);
	assert.throws(
		() => validateApprovedPlan(fixture, plan.entries, options),
		/review baseline/u,
	);
	assert.throws(
		() => validateApprovedPlan(fixture, plan, { readLrc: options.readLrc }),
		/base LRC/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(fixture, plan, {
				...options,
				readBaseLrc: () => baseForApproval.slice(1),
			}),
		/base LRC/u,
	);
	assert.throws(
		() =>
			validateApprovedPlan(fixture, plan, {
				...options,
				readLrc: () => `${content}\n`,
			}),
		/candidate LRC/u,
	);
	const tampered = content.replace("Manual", "Edited");
	assert.throws(
		() =>
			validateApprovedPlan(
				fixture,
				{
					baselineSha256,
					entries: [{ ...entry, sha256: hash(tampered) }],
				},
				{ ...options, readLrc: () => tampered },
			),
		/changed/u,
	);
	const stale = { ...fixture, tracks: [{ ...first, lrc: "/lyrics/new.lrc" }] };
	assert.throws(() => validateApprovedPlan(stale, plan, options), /baseline/u);
	assert.throws(
		() =>
			validateApprovedPlan(
				stale,
				{ ...plan, baselineSha256: hash(JSON.stringify(stale)) },
				options,
			),
		/reference changed/u,
	);
	assert.throws(() => applyApprovedBackfill(stale, updates), /baseline/u);
	assert.throws(
		() => applyApprovedBackfill(fixture, [{ ...updates[0], lrc: url }]),
		/upgrade object/u,
	);
});
