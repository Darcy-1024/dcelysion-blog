import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { z } from "astro/zod";
import {
	type IAudioMetadata,
	LyricsContentType,
	parseBuffer,
	parseFile,
	parseWebStream,
	TimestampFormat,
} from "music-metadata";
import {
	type MusicManifest,
	musicManifestSchema,
	validAsset,
} from "../src/config/contracts/manifests";
import { isInstrumentalLyrics, parseLRC } from "../src/utils/media-text";

const manifestPath = fileURLToPath(
	new URL("../src/config/manifests/music.json", import.meta.url),
);
const instrumental = "[00:00.00]纯音乐";
const defaultBucket = "dcelysion-music";
const defaultPublicBase = "https://music.dcelysion.cn";
const trackIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

type Track = MusicManifest["tracks"][number];
type Confidence = "matched" | "review" | "not-found";
type Song = { name: string; artist: string; duration?: number };
type ManifestStats = {
	total: number;
	active: number;
	removed: number;
	existingLyrics: number;
	instrumental: number;
	missing: number;
};
type LyricsObject = { sha256: string; key: string };

const sha256 = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");

export function scanMusicManifest(input: unknown): ManifestStats {
	const { tracks } = musicManifestSchema.parse(input);
	const stats = {
		total: tracks.length,
		active: 0,
		removed: 0,
		existingLyrics: 0,
		instrumental: 0,
		missing: 0,
	};
	for (const track of tracks) {
		if (track.removed) stats.removed++;
		else {
			stats.active++;
			if (!track.lrc) stats.missing++;
			else if (isInstrumentalLyrics(parseLRC(track.lrc))) stats.instrumental++;
			else stats.existingLyrics++;
		}
	}
	return stats;
}

export function normalizeLrcContent(input: string): string | undefined {
	const content = `${input
		.replace(/^\uFEFF/u, "")
		.replace(/\r\n?/gu, "\n")
		.trim()}\n`;
	const lines = parseLRC(content);
	if (lines.length && !isInstrumentalLyrics(lines)) return content;
}

function readLrcTimeline(lrc: string) {
	const source = lrc.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
	let offsetMs = 0;
	for (const [, value] of source.matchAll(
		/^\s*\[offset:([+-]?\d+)\][ \t]*$/gimu,
	)) {
		const offset = Number(value);
		if (Number.isSafeInteger(offset)) offsetMs = offset;
	}
	// Keep raw timestamps distinct when the playback offset clamps lines to zero.
	const lines = parseLRC(`${source}\n[offset:0]`).map((line) => ({
		...line,
		rawMs: Math.round(line.time * 1000),
	}));
	return { offsetMs, lines };
}

export function mergeBilingualLrc(
	originalLrc: string,
	translationLrc?: string,
): string {
	const original = normalizeLrcContent(originalLrc);
	if (!original) return "";
	if (!translationLrc) return original;

	const translated = readLrcTimeline(translationLrc);
	const translations = new Map(
		translated.lines
			.filter(
				({ text }) =>
					text &&
					!/^(?:翻[译譯](?:者)?|譯者|译者|translation|translated by)\s*[:：]/iu.test(
						text,
					),
			)
			.map(({ rawMs, text }) => [rawMs - translated.offsetMs, text]),
	);
	const timeline = readLrcTimeline(original);
	const lines = timeline.lines.map((line) => ({
		...line,
		ms: line.rawMs - timeline.offsetMs,
	}));
	// Reserve exact matches before matching nearby timestamps.
	for (const line of lines) {
		if (!line.text) continue;
		line.translation ??= translations.get(line.ms);
		translations.delete(line.ms);
	}
	for (const line of lines) {
		if (!line.text || line.translation) continue;
		let nearest: number | undefined;
		let distance = 151;
		for (const time of translations.keys()) {
			const delta = Math.abs(time - line.ms);
			if (delta >= distance) continue;
			nearest = time;
			distance = delta;
		}
		if (nearest === undefined) continue;
		line.translation = translations.get(nearest);
		translations.delete(nearest);
	}
	if (!lines.some(({ translation }) => translation)) return original;
	const merged = lines
		.flatMap(({ rawMs: ms, text, translation }) => {
			const minutes = String(Math.floor(ms / 60_000)).padStart(2, "0");
			const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
			const fraction = String(ms % 1000).padStart(3, "0");
			const time = `[${minutes}:${seconds}.${fraction}]`;
			return translation && translation !== text
				? [`${time}${text}`, `${time}${translation}`]
				: [`${time}${text}`];
		})
		.join("\n");
	const offsetTag = timeline.offsetMs ? `[offset:${timeline.offsetMs}]\n` : "";
	return normalizeLrcContent(offsetTag + merged) ?? original;
}

export function buildLyricsObjectKey(
	trackId: string,
	content: string,
): LyricsObject {
	if (!trackIdPattern.test(trackId))
		throw new Error(`Invalid track ID: ${trackId}`);
	const hash = sha256(content);
	return { sha256: hash, key: `lyrics/${trackId}-${hash.slice(0, 12)}.lrc` };
}

function cleanName(value: string): string {
	return value
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[’']/gu, "")
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim();
}

function cleanArtist(value: string): string {
	return cleanName(value).replace(/\b(?:ft|featuring)\b/gu, "feat");
}

const versionWord =
	/\b(?:live|remaster(?:ed)?|tv|remix|acoustic|piano|instrumental|directors edit)\b/u;

function splitTitle(value: string) {
	const versions: string[] = [];
	const base = value
		.normalize("NFKC")
		.replace(/\(([^()]*)\)|\[([^[\]]*)\]/gu, (part, parens, brackets) => {
			const label = cleanName(parens ?? brackets);
			if (!versionWord.test(label)) return part;
			versions.push(label);
			return " ";
		});
	const parts = base.split(/\s+[-–—]\s+|\s*~\s*/u);
	const title = parts
		.filter((part, index) => {
			const label = cleanName(part);
			if (!index || !versionWord.test(label)) return true;
			versions.push(label);
			return false;
		})
		.join(" ");
	const name = title.replace(
		/\s+((?:\d{4}\s+)?(?:live|remaster(?:ed)?|tv(?:\s+(?:size|edit|ver\.?|version))?|remix|acoustic|piano|instrumental|director['’]?s\s+edit)(?:\s+(?:\d{4}|edit|version|ver\.?))?)\s*$/iu,
		(_, suffix: string) => {
			versions.push(cleanName(suffix));
			return "";
		},
	);
	return {
		name: name.trim(),
		base: cleanName(name),
		version: versions.sort().join("|"),
	};
}

function validDuration(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

type SongMatch = {
	status: Exclude<Confidence, "not-found">;
	durationDelta: number | undefined;
	versionMatches: boolean;
};

export function classifyCandidate(
	track: Song,
	candidate: Song & { syncedLyrics?: string | null },
): { status: "not-found" } | (SongMatch & { content: string }) {
	const content =
		typeof candidate.syncedLyrics === "string"
			? normalizeLrcContent(candidate.syncedLyrics)
			: undefined;
	const confidence = compareSong(track, candidate);
	if (!content || !confidence) return { status: "not-found" };
	return { ...confidence, content };
}

function compareSong(track: Song, candidate: Song): SongMatch | undefined {
	const target = splitTitle(track.name);
	const match = splitTitle(candidate.name);
	if (
		!target.base ||
		target.base !== match.base ||
		cleanArtist(track.artist) !== cleanArtist(candidate.artist)
	) {
		return;
	}
	const durationDelta =
		validDuration(track.duration) && validDuration(candidate.duration)
			? Math.abs(track.duration - candidate.duration)
			: undefined;
	if (durationDelta !== undefined && durationDelta > 5) return;
	const versionMatches = target.version === match.version;
	const status =
		versionMatches && durationDelta !== undefined && durationDelta <= 2
			? "matched"
			: "review";
	return { status, durationDelta, versionMatches };
}

function isHttpsUrl(value: string): boolean {
	return value.startsWith("https://") && validAsset(value);
}

export function parseFlacDuration(header: Buffer): number | undefined {
	// STREAMINFO is required to be the first FLAC metadata block.
	if (
		header.length < 42 ||
		header.readUInt32BE(0) !== 0x664c6143 ||
		(header[4] & 0x7f) !== 0 ||
		header.readUIntBE(5, 3) !== 34
	)
		return;
	const sampleRate = header.readUIntBE(18, 3) >>> 4;
	const totalSamples = (header[21] & 0x0f) * 2 ** 32 + header.readUInt32BE(22);
	if (sampleRate && totalSamples) return totalSamples / sampleRate;
}

const audioHeadSize = 65_536;

async function probeRemoteDuration(url: string): Promise<number | undefined> {
	try {
		const response = await fetch(url, {
			redirect: "error",
			signal: AbortSignal.timeout(8000),
			headers: { Range: `bytes=0-${audioHeadSize - 1}` },
		});
		const range = /^bytes 0-(\d+)\/(\d+|\*)$/iu.exec(
			response.headers.get("content-range") ?? "",
		);
		const length = range ? Number(range[1]) + 1 : 0;
		const size = range?.[2] === "*" ? undefined : Number(range?.[2]);
		if (
			response.status !== 206 ||
			!response.body ||
			!length ||
			length > audioHeadSize ||
			(size !== undefined && (!Number.isSafeInteger(size) || size < length))
		) {
			await response.body?.cancel();
			return;
		}
		const header = Buffer.alloc(length);
		const reader = response.body.getReader();
		try {
			let offset = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) {
					if (offset !== length) return;
					break;
				}
				if (offset + value.length > length) return;
				header.set(value, offset);
				offset += value.length;
			}
		} finally {
			await reader.cancel();
		}
		const flac = parseFlacDuration(header);
		if (flac !== undefined) return flac;
		const fileInfo = { path: new URL(url).pathname, size };
		const metadataOptions = { skipCovers: true };
		// The buffer tokenizer replaces fileInfo.size with the prefix length.
		// A stream over the same bounded prefix retains the full size for WAV/MP3.
		const { format } =
			size !== undefined && size > header.length
				? await parseWebStream(
						new Blob([new Uint8Array(header)]).stream(),
						fileInfo,
						metadataOptions,
					)
				: await parseBuffer(header, fileInfo, metadataOptions);
		if (size === undefined && format.container !== "FLAC") return;
		if (validDuration(format.duration)) return format.duration;
	} catch {
		// A failed probe still allows a lyrics candidate to be reviewed.
	}
}

async function readDurationCache(path: string): Promise<Map<string, number>> {
	try {
		const data: unknown = JSON.parse(await readFile(path, "utf8"));
		if (!data || typeof data !== "object" || Array.isArray(data))
			return new Map();
		return new Map(
			Object.entries(data).filter(
				(entry): entry is [string, number] =>
					isHttpsUrl(entry[0]) && validDuration(entry[1]),
			),
		);
	} catch (error) {
		if (
			error instanceof SyntaxError ||
			(error as NodeJS.ErrnoException).code === "ENOENT"
		)
			return new Map();
		throw error;
	}
}

const approvedEntries = z.array(
	z.strictObject({
		trackId: z.string().regex(trackIdPattern),
		action: z.enum(["lrc", "instrumental", "skip"]),
		lrcFile: z.string().trim().min(1).optional(),
		url: z
			.string()
			.refine(isHttpsUrl, "Expected a trusted HTTPS URL")
			.optional(),
	}),
);
const approvedPlan = z.union([
	approvedEntries,
	z.strictObject({
		baselineSha256: z.string().regex(sha256Pattern),
		entries: approvedEntries,
	}),
]);

type Backfill = {
	trackId: string;
	lrc: string;
	upload?: { key: string; content: string };
};

function checkBackfill(track: Track | undefined, { trackId, lrc }: Backfill) {
	if (!track) throw new Error(`Unknown track ID: ${trackId}`);
	if (track.removed)
		throw new Error(`Cannot backfill removed track: ${trackId}`);
	if (track.lrc && track.lrc !== lrc)
		throw new Error(`Existing lyrics would be overwritten: ${trackId}`);
}

export function validateApprovedPlan(
	input: unknown,
	plan: unknown,
	options: {
		readLrc: (file: string) => string | undefined;
		uploadR2?: boolean;
		publicBase?: string;
	},
): Backfill[] {
	const manifest = musicManifestSchema.parse(input);
	const approved = approvedPlan.parse(plan);
	if (
		!Array.isArray(approved) &&
		sha256(JSON.stringify(input)) !== approved.baselineSha256
	) {
		throw new Error("Music manifest has changed since the review baseline");
	}
	const publicBase = options.publicBase ?? defaultPublicBase;
	if (!isHttpsUrl(publicBase) || /[?#]/u.test(publicBase))
		throw new Error("Invalid HTTPS public base");
	const tracks = new Map(manifest.tracks.map((track) => [track.id, track]));
	const seen = new Set<string>();
	const updates: Backfill[] = [];
	for (const { trackId, action, lrcFile, url } of Array.isArray(approved)
		? approved
		: approved.entries) {
		if (seen.has(trackId)) throw new Error(`Duplicate track ID: ${trackId}`);
		seen.add(trackId);
		const track = tracks.get(trackId);
		if (!track) throw new Error(`Unknown track ID: ${trackId}`);
		if (action === "skip") continue;
		let update: Backfill = { trackId, lrc: instrumental };
		if (action === "lrc") {
			if (!url && !options.uploadR2)
				throw new Error(
					`Provide a trusted HTTPS URL or --upload-r2 for ${trackId}`,
				);
			const raw = lrcFile ? options.readLrc(lrcFile) : undefined;
			const content = raw === undefined ? undefined : normalizeLrcContent(raw);
			if (!content)
				throw new Error(`Missing or invalid synchronized LRC file: ${trackId}`);
			const { key } = buildLyricsObjectKey(trackId, content);
			update = {
				trackId,
				lrc: url ?? `${publicBase.replace(/\/+$/u, "")}/${key}`,
			};
			if (!url) update.upload = { key, content };
		}
		checkBackfill(track, update);
		updates.push(update);
	}
	return updates;
}

export function applyApprovedBackfill(
	manifest: MusicManifest,
	updates: readonly Backfill[],
): MusicManifest {
	musicManifestSchema.parse(manifest);
	const tracks = new Map(manifest.tracks.map((track) => [track.id, track]));
	const byId = new Map<string, Backfill>();
	for (const update of updates) {
		if (byId.has(update.trackId))
			throw new Error(`Duplicate track ID: ${update.trackId}`);
		checkBackfill(tracks.get(update.trackId), update);
		byId.set(update.trackId, update);
	}
	const next = {
		...manifest,
		tracks: manifest.tracks.map((track) => {
			const update = byId.get(track.id);
			return update && track.lrc !== update.lrc
				? { ...track, lrc: update.lrc }
				: track;
		}),
	};
	musicManifestSchema.parse(next);
	return next;
}

function localStems(track: Track): Set<string> {
	const path = new URL(track.url, defaultPublicBase).pathname;
	let file = basename(path);
	try {
		file = decodeURIComponent(file);
	} catch {
		// Keep the literal filename for URLs containing invalid escapes.
	}
	return new Set(
		[
			track.id,
			track.name,
			`${track.artist} - ${track.name}`,
			`${track.name} - ${track.artist}`,
			basename(file, extname(file)),
		]
			.map(cleanName)
			.filter(Boolean),
	);
}

async function indexLocalFiles(directory: string) {
	const index = new Map<string, string[]>();
	for (const entry of await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	})) {
		const ext = extname(entry.name);
		if (!entry.isFile() || !/^\.(?:lrc|flac|mp3|wav)$/iu.test(ext)) continue;
		const stem = cleanName(basename(entry.name, ext));
		const files = index.get(stem) ?? [];
		files.push(join(entry.parentPath, entry.name));
		index.set(stem, files);
	}
	return index;
}

export function embeddedLyrics(metadata: IAudioMetadata): string[] {
	const taggedLrc = Object.values(metadata.native)
		.flatMap((tags) =>
			tags.flatMap(({ id, value }) => {
				if (!/^(?:syncedlyrics|unsyncedlyrics|lyrics|uslt)$/iu.test(id))
					return [];
				if (typeof value === "string") return [value];
				return value &&
					typeof value === "object" &&
					"text" in value &&
					typeof value.text === "string"
					? [value.text]
					: [];
			}),
		)
		.filter((text) => normalizeLrcContent(text));
	const syncedTags = (metadata.common.lyrics ?? []).map((tag) => {
		if (tag.contentType !== LyricsContentType.lyrics) return "";
		if (tag.timeStampFormat === TimestampFormat.mpegFrameNumber) return "";
		// The native LRC tag retains offset, repeated timestamps and metadata.
		if (taggedLrc.length && tag.text) return "";
		if (tag.timeStampFormat !== TimestampFormat.milliseconds)
			return tag.text ?? "";
		return tag.syncText
			.flatMap(({ timestamp, text }) => {
				if (
					timestamp === undefined ||
					!Number.isSafeInteger(timestamp) ||
					timestamp < 0
				)
					return [];
				const minutes = String(Math.floor(timestamp / 60_000)).padStart(2, "0");
				const seconds = String(Math.floor(timestamp / 1000) % 60).padStart(
					2,
					"0",
				);
				const ms = String(timestamp % 1000).padStart(3, "0");
				return `[${minutes}:${seconds}.${ms}]${text.replace(/[\r\n]+/gu, " ")}`;
			})
			.join("\n");
	});
	return [...taggedLrc, ...syncedTags].filter(Boolean);
}

async function readLocalLrc(path: string): Promise<string> {
	return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
}

const lrclibResult = z.object({
	id: z.number(),
	trackName: z.string(),
	artistName: z.string(),
	duration: z.number().nullish(),
	syncedLyrics: z.string().nullish(),
});

const neteaseSearchResult = z.object({
	code: z.literal(200),
	result: z
		.object({
			songs: z
				.array(
					z.object({
						id: z.number().int(),
						name: z.string(),
						artists: z.array(z.object({ name: z.string() })),
						duration: z.number(),
					}),
				)
				.optional(),
		})
		.optional(),
});
const neteaseLyricsResult = z.object({
	code: z.literal(200),
	nolyric: z.boolean().optional(),
	lrc: z.object({ lyric: z.string().optional() }).nullish(),
	tlyric: z.object({ lyric: z.string().optional() }).nullish(),
});

function createNeteaseClient() {
	let nextRequest = 0;
	let rateLimited = false;
	async function request(path: string, params: Record<string, string>) {
		if (rateLimited) throw new Error("NetEase search paused after HTTP 429");
		await delay(Math.max(0, nextRequest - Date.now()));
		const url = new URL(path, "https://music.163.com");
		url.search = new URLSearchParams(params).toString();
		try {
			const response = await fetch(url, {
				redirect: "error",
				signal: AbortSignal.timeout(8000),
				headers: {
					"User-Agent":
						"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
					Referer: "https://music.163.com/",
				},
			});
			if (!response.ok) {
				if (response.status === 429) rateLimited = true;
				await response.body?.cancel();
				throw new Error(`NetEase HTTP ${response.status}`);
			}
			return await response.json();
		} finally {
			nextRequest = Date.now() + 300;
		}
	}
	return {
		async search(track: Song) {
			const title = splitTitle(track.name).name || track.name.trim();
			const data = neteaseSearchResult.parse(
				await request("/api/search/get/web", {
					s: `${title} ${track.artist.normalize("NFKC").trim()}`,
					type: "1",
					limit: "10",
				}),
			);
			return data.result?.songs ?? [];
		},
		async lyrics(id: number) {
			return neteaseLyricsResult.parse(
				await request("/api/song/lyric", {
					id: String(id),
					lv: "1",
					tv: "1",
				}),
			);
		},
	};
}

function createLrclibSearch() {
	let nextRequest = 0;
	let rateLimited = false;
	return async (track: Track) => {
		if (rateLimited) throw new Error("LRCLIB search paused after HTTP 429");
		await delay(Math.max(0, nextRequest - Date.now()));
		const url = new URL("https://lrclib.net/api/search");
		url.searchParams.set(
			"track_name",
			splitTitle(track.name).name || track.name.trim(),
		);
		url.searchParams.set("artist_name", track.artist.normalize("NFKC").trim());
		try {
			const response = await fetch(url, {
				redirect: "error",
				signal: AbortSignal.timeout(8000),
				headers: {
					"User-Agent":
						"DcElysion-blog lyrics sync (https://blog.dcelysion.cn)",
				},
			});
			if (response.status === 429) rateLimited = true;
			if (!response.ok) throw new Error(`LRCLIB HTTP ${response.status}`);
			return z.array(lrclibResult).parse(await response.json());
		} finally {
			nextRequest = Date.now() + 1000;
		}
	};
}

type Candidate = {
	status: Exclude<Confidence, "not-found">;
	content: string;
	source: "local" | "embedded" | "netease" | "lrclib";
	file?: string;
	neteaseId?: number;
	lrclibId?: number;
	withTranslation?: boolean;
	name?: string;
	artist?: string;
	duration?: number;
	durationDelta?: number;
	versionMatches?: boolean;
};

async function collectNetease(
	client: ReturnType<typeof createNeteaseClient>,
	track: Song,
	candidates: Candidate[],
	errors: string[],
) {
	let instrumentalSuggested = false;
	try {
		for (const result of await client.search(track)) {
			const song = {
				name: result.name,
				artist: result.artists.map(({ name }) => name).join(" / "),
				duration: result.duration / 1000,
			};
			const confidence = compareSong(track, song);
			if (!confidence) continue;
			const lyrics = await client.lyrics(result.id);
			const original = lyrics.lrc?.lyric ?? "";
			if (lyrics.nolyric || isInstrumentalLyrics(parseLRC(original))) {
				if (confidence.versionMatches) instrumentalSuggested = true;
				continue;
			}
			const content = mergeBilingualLrc(original, lyrics.tlyric?.lyric);
			if (content)
				candidates.push({
					...song,
					...confidence,
					content,
					source: "netease",
					neteaseId: result.id,
					withTranslation: parseLRC(content).some(
						({ translation }) => !!translation,
					),
				});
		}
	} catch (error) {
		errors.push(String(error));
	}
	return instrumentalSuggested;
}

async function collectLocal(
	files: ReadonlyMap<string, string[]>,
	stems: Set<string>,
	stemCount: ReadonlyMap<string, number>,
	includeLyrics: boolean,
) {
	const candidates: Candidate[] = [];
	const errors: string[] = [];
	const durations = new Set<number>();
	for (const stem of stems) {
		const uniqueTrack = stemCount.get(stem) === 1;
		for (const file of [...(files.get(stem) ?? [])].sort()) {
			try {
				const isLrc = extname(file).toLowerCase() === ".lrc";
				if (isLrc && !includeLyrics) continue;
				const audio = isLrc
					? undefined
					: await parseFile(file, { duration: true, skipCovers: true });
				const duration = audio?.format.duration;
				if (uniqueTrack && validDuration(duration)) durations.add(duration);
				if (!includeLyrics) continue;
				const texts = audio
					? embeddedLyrics(audio)
					: [await readLocalLrc(file)];
				for (const text of texts) {
					const content = normalizeLrcContent(text);
					if (content)
						candidates.push({
							status: uniqueTrack ? "matched" : "review",
							content,
							source: audio ? "embedded" : "local",
							file,
							duration,
						});
				}
			} catch (error) {
				errors.push(`${file}: ${String(error)}`);
			}
		}
	}
	return {
		candidates,
		errors,
		duration: durations.size === 1 ? [...durations][0] : undefined,
	};
}

async function writeCandidate(path: string, content: string) {
	try {
		await writeFile(path, content, { encoding: "utf8", flag: "wx" });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		if ((await readFile(path, "utf8")) !== content)
			throw new Error(`Conflicting LRC content: ${path}`);
	}
}

const lyricSourceValues = ["local", "netease", "lrclib", "all"] as const;
type LyricSource = (typeof lyricSourceValues)[number];
const lyricSources = z.enum(lyricSourceValues);

type ReportCandidate = Omit<Candidate, "content" | "withTranslation"> &
	LyricsObject & { withTranslation: boolean; lrcFile: string };
type TrackReport = {
	trackId: string;
	name: string;
	artist: string;
	duration: number | undefined;
	status: Confidence;
	suggestedAction: "instrumental" | undefined;
	candidates: ReportCandidate[];
	errors: string[];
};
type DryRunResult = {
	reportPath: string;
	draftPath: string;
	summary: {
		total: number;
		matched: number;
		review: number;
		instrumentalSuggested: number;
		notFound: number;
		withTranslation: number;
	};
	tracks: TrackReport[];
};

function hasCompetingContent(candidates: readonly Candidate[]): boolean {
	return new Set(candidates.map(({ content }) => content)).size > 1;
}

async function writeJson(path: string, value: unknown) {
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, `${JSON.stringify(value, null, "\t")}\n`, "utf8");
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true });
	}
}

export async function dryRun(
	manifest: MusicManifest,
	baselineSha256: string,
	options: {
		localDir?: string;
		source: LyricSource;
		probeDuration?: boolean;
		track?: string;
		limit?: number;
		outDir: string;
	},
): Promise<DryRunResult> {
	if (
		options.track &&
		!manifest.tracks.some((track) => track.id === options.track)
	) {
		throw new Error(`Unknown track ID: ${options.track}`);
	}
	const targets = manifest.tracks
		.filter(
			(track) =>
				!track.removed &&
				!track.lrc &&
				(!options.track || track.id === options.track),
		)
		.slice(0, options.limit);
	const files = options.localDir
		? await indexLocalFiles(resolve(options.localDir))
		: new Map<string, string[]>();
	const stemCount = new Map<string, number>();
	for (const track of manifest.tracks.filter((track) => !track.removed)) {
		for (const stem of localStems(track))
			stemCount.set(stem, (stemCount.get(stem) ?? 0) + 1);
	}
	const netease =
		options.source === "all" || options.source === "netease"
			? createNeteaseClient()
			: undefined;
	const searchLrclib =
		options.source === "all" || options.source === "lrclib"
			? createLrclibSearch()
			: undefined;
	const cachePath = join(options.outDir, "duration-cache.json");
	const durationCache = await readDurationCache(cachePath);
	let cacheChanged = false;
	await mkdir(join(options.outDir, "lyrics"), { recursive: true });
	const tracks: TrackReport[] = [];
	for (const track of targets) {
		const {
			candidates,
			errors,
			duration: audioDuration,
		} = await collectLocal(
			files,
			localStems(track),
			stemCount,
			options.source === "all" || options.source === "local",
		);
		let duration = [track.duration, track.durationSeconds, audioDuration].find(
			validDuration,
		);
		if (duration === undefined && isHttpsUrl(track.url)) {
			duration = durationCache.get(track.url);
			if (duration === undefined && options.probeDuration !== false) {
				duration = await probeRemoteDuration(track.url);
				if (duration !== undefined) {
					durationCache.set(track.url, duration);
					cacheChanged = true;
				}
			}
		}
		const songToMatch = { ...track, duration };
		const localMatched =
			candidates.length > 0 &&
			candidates.every(({ status }) => status === "matched") &&
			!hasCompetingContent(candidates) &&
			!errors.length;
		const instrumentalSuggested =
			netease && !localMatched
				? await collectNetease(netease, songToMatch, candidates, errors)
				: false;
		const neteaseMatches = candidates.filter(
			({ source, status }) => source === "netease" && status === "matched",
		);
		if (searchLrclib && !localMatched && !neteaseMatches.length) {
			try {
				for (const result of await searchLrclib(track)) {
					const song = {
						name: result.trackName,
						artist: result.artistName,
						duration: result.duration ?? undefined,
					};
					const classified = classifyCandidate(songToMatch, {
						...song,
						syncedLyrics: result.syncedLyrics,
					});
					if (classified.status !== "not-found")
						candidates.push({
							...song,
							...classified,
							source: "lrclib",
							lrclibId: result.id,
						});
				}
			} catch (error) {
				errors.push(String(error));
			}
		}
		const bilingualMatches = neteaseMatches.filter(
			({ withTranslation }) => withTranslation,
		);
		const preferred = bilingualMatches.length
			? bilingualMatches
			: neteaseMatches;
		const ordered = [
			...preferred,
			...candidates.filter((candidate) => !preferred.includes(candidate)),
		];
		const competing = preferred.length
			? hasCompetingContent(preferred)
			: hasCompetingContent(candidates) ||
				new Set(
					candidates.flatMap(({ lrclibId }) =>
						lrclibId === undefined ? [] : [lrclibId],
					),
				).size > 1;
		const results: ReportCandidate[] = [];
		for (const item of ordered) {
			const { content, ...candidate } = item;
			const object = buildLyricsObjectKey(track.id, content);
			await writeCandidate(join(options.outDir, object.key), content);
			results.push({
				...candidate,
				status:
					competing || (preferred.length && !preferred.includes(item))
						? ("review" as const)
						: candidate.status,
				withTranslation:
					candidate.withTranslation ??
					parseLRC(content).some(({ translation }) => !!translation),
				...object,
				lrcFile: object.key,
			});
		}
		const status =
			instrumentalSuggested ||
			errors.length ||
			(!preferred.length && results.some(({ status }) => status === "review"))
				? "review"
				: (results.at(0)?.status ?? "not-found");
		tracks.push({
			trackId: track.id,
			name: track.name,
			artist: track.artist,
			duration,
			status,
			suggestedAction: instrumentalSuggested
				? ("instrumental" as const)
				: undefined,
			candidates: results,
			errors,
		});
	}
	if (cacheChanged)
		await writeJson(cachePath, Object.fromEntries(durationCache));
	const summary = {
		total: tracks.length,
		matched: tracks.filter(({ status }) => status === "matched").length,
		review: tracks.filter(({ status }) => status === "review").length,
		instrumentalSuggested: tracks.filter(
			({ suggestedAction }) => suggestedAction,
		).length,
		notFound: tracks.filter(({ status }) => status === "not-found").length,
		withTranslation: tracks.filter(({ candidates }) =>
			candidates.some(({ withTranslation }) => withTranslation),
		).length,
	};
	const entries = tracks.map(
		({ trackId, status, suggestedAction, candidates }) => {
			if (status === "matched")
				return { trackId, action: "lrc", lrcFile: candidates[0].lrcFile };
			return { trackId, action: suggestedAction ?? "skip" };
		},
	);
	const reportPath = join(options.outDir, "report.json");
	const draftPath = join(options.outDir, "approved.draft.json");
	await writeJson(reportPath, { baselineSha256, summary, tracks });
	await writeJson(draftPath, { baselineSha256, entries });
	return { reportPath, draftPath, summary, tracks };
}

async function uploadBackfill(updates: Backfill[], bucket: string) {
	if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket))
		throw new Error("Invalid R2 bucket name");
	const wrangler = fileURLToPath(
		new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json")),
	);
	for (const { upload } of updates) {
		if (!upload) continue;
		const temp = join(tmpdir(), `music-lyrics-${randomUUID()}.lrc`);
		try {
			await writeFile(temp, upload.content, { encoding: "utf8", flag: "wx" });
			await promisify(execFile)(process.execPath, [
				wrangler,
				"r2",
				"object",
				"put",
				`${bucket}/${upload.key}`,
				"--file",
				temp,
				"--content-type",
				"text/plain; charset=utf-8",
				"--cache-control",
				"public, max-age=31536000, immutable",
				"--remote",
			]);
		} finally {
			await rm(temp, { force: true });
		}
	}
}

async function main() {
	const { values } = parseArgs({
		options: {
			scan: { type: "boolean" },
			"dry-run": { type: "boolean" },
			validate: { type: "boolean" },
			apply: { type: "boolean" },
			"local-dir": { type: "string" },
			source: { type: "string" },
			limit: { type: "string" },
			track: { type: "string" },
			"out-dir": { type: "string" },
			"no-probe-duration": { type: "boolean" },
			approved: { type: "string" },
			"upload-r2": { type: "boolean" },
			bucket: { type: "string" },
			"public-base": { type: "string" },
		},
	});
	const modes = ["scan", "dry-run", "validate", "apply"] as const;
	const selected = modes.filter((mode) => values[mode]);
	if (selected.length !== 1)
		throw new Error("Choose one mode: --scan, --dry-run, --validate, --apply");
	const mode = selected[0];
	const flags: Record<(typeof modes)[number], string[]> = {
		scan: [],
		"dry-run": [
			"local-dir",
			"source",
			"limit",
			"track",
			"out-dir",
			"no-probe-duration",
		],
		validate: ["approved", "upload-r2", "public-base"],
		apply: ["approved", "upload-r2", "bucket", "public-base"],
	};
	for (const flag of Object.keys(values)) {
		if (flag !== mode && !flags[mode].includes(flag))
			throw new Error(`Unexpected option for --${mode}: --${flag}`);
	}
	const original = await readFile(manifestPath, "utf8");
	const input: unknown = JSON.parse(original);
	const manifest = musicManifestSchema.parse(input);
	if (mode === "scan") {
		console.log(JSON.stringify(scanMusicManifest(manifest), null, "\t"));
		return;
	}
	if (mode === "dry-run") {
		const source = lyricSources.parse(values.source ?? "all");
		const limit = values.limit === undefined ? undefined : Number(values.limit);
		if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
			throw new Error("--limit must be a positive integer");
		const { reportPath, draftPath, summary } = await dryRun(
			manifest,
			sha256(JSON.stringify(input)),
			{
				source,
				probeDuration: !values["no-probe-duration"],
				limit,
				localDir: values["local-dir"],
				track: values.track,
				outDir: resolve(values["out-dir"] ?? ".tmp/music-lyrics-sync"),
			},
		);
		console.log(`Review report: ${reportPath} (${summary.total} tracks)`);
		console.log(`Approval draft: ${draftPath}`);
		return;
	}
	if (!values.approved) throw new Error(`--${mode} requires --approved <path>`);
	const approvedPath = resolve(values.approved);
	const plan = approvedPlan.parse(
		JSON.parse(await readFile(approvedPath, "utf8")),
	);
	const files = new Map<string, string>();
	for (const entry of Array.isArray(plan) ? plan : plan.entries) {
		if (entry.action === "lrc" && entry.lrcFile && !files.has(entry.lrcFile)) {
			files.set(
				entry.lrcFile,
				await readLocalLrc(resolve(dirname(approvedPath), entry.lrcFile)),
			);
		}
	}
	const updates = validateApprovedPlan(input, plan, {
		readLrc: (file) => files.get(file),
		uploadR2: values["upload-r2"],
		publicBase: values["public-base"],
	});
	const next = applyApprovedBackfill(input as MusicManifest, updates);
	if (mode === "validate") {
		console.log(`Validated ${updates.length} lyrics backfills`);
		return;
	}
	const changed = updates.filter(
		({ trackId, lrc }) =>
			manifest.tracks.find(({ id }) => id === trackId)?.lrc !== lrc,
	);
	if (!changed.length) {
		console.log("No lyrics changes to apply");
		return;
	}
	const checkBaseline = async () => {
		if ((await readFile(manifestPath, "utf8")) !== original)
			throw new Error("Music manifest changed during backfill");
	};
	await checkBaseline();
	if (changed.some(({ upload }) => upload))
		await uploadBackfill(changed, values.bucket ?? defaultBucket);
	const json = JSON.stringify(next, null, "\t").replace(
		/("(?:dominant|secondary|accent|neutral)": )\[\n\t+([-\d.]+),\n\t+([-\d.]+),\n\t+([-\d.]+)\n\t+\]/gu,
		"$1[$2, $3, $4]",
	);
	const temp = `${manifestPath}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, `${json}\n`, { encoding: "utf8", flag: "wx" });
		await checkBaseline();
		await rename(temp, manifestPath);
	} finally {
		await rm(temp, { force: true });
	}
	console.log(`Applied ${changed.length} lyrics backfills`);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	main().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
