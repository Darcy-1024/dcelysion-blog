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
	classifyCandidate,
	dryRun,
	embeddedLyrics,
	mergeBilingualLrc,
	normalizeLrcContent,
	parseFlacDuration,
	scanMusicManifest,
	validateApprovedPlan,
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
