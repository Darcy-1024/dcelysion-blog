import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { inflateSync } from "node:zlib";
import { z } from "astro/zod";
import {
	type IAudioMetadata,
	LyricsContentType,
	parseBuffer,
	parseFile,
	parseWebStream,
	TimestampFormat,
} from "music-metadata";
import { parse as parseYaml } from "yaml";
import {
	type MusicManifest,
	musicManifestSchema,
	validAsset,
} from "../src/config/contracts/manifests";
import {
	isInstrumentalLyrics,
	type LyricLine,
	type LyricWord,
	parseLRC,
} from "../src/utils/media-text";

const manifestPath = fileURLToPath(
	new URL("../src/config/manifests/music.json", import.meta.url),
);
const instrumental = "[00:00.00]纯音乐";
const defaultBucket = "dcelysion-music";
const defaultPublicBase = "https://music.dcelysion.cn";
const trackIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const matchedDurationTolerance = 2;
const maxDurationTolerance = 5;
const defaultAmllDbBase =
	"https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main";
const amllIndexPath = "metadata/raw-lyrics-index.jsonl";
const defaultLunabeatBase = "https://2755337087.github.io/ttml-hub";
const lunabeatIndexPath = "api/v1/songs.json";
const maxTtmlCandidates = 6;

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

export function scanMusicManifest(input: unknown): ManifestStats;
export function scanMusicManifest(
	input: unknown,
	options: { includeWordSynced: true },
): ManifestStats & { wordSynced: number };
export function scanMusicManifest(
	input: unknown,
	options?: { includeWordSynced: true },
) {
	const { tracks } = musicManifestSchema.parse(input);
	const stats = {
		total: tracks.length,
		active: 0,
		removed: 0,
		existingLyrics: 0,
		instrumental: 0,
		missing: 0,
	};
	let wordSynced = 0;
	for (const track of tracks) {
		if (track.removed) stats.removed++;
		else {
			stats.active++;
			if (!track.lrc) stats.missing++;
			else {
				const lines = parseLRC(track.lrc);
				if (isInstrumentalLyrics(lines)) stats.instrumental++;
				else {
					stats.existingLyrics++;
					if (lines.some(({ words }) => words)) wordSynced++;
				}
			}
		}
	}
	return options?.includeWordSynced ? { ...stats, wordSynced } : stats;
}

const normalizeLrcLayout = (input: string) =>
	input.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
const wordTagPattern = /<\d{1,3}:[0-5]\d(?:\.\d{1,3})?>/gu;
const possibleWordTag = /<[+-]?\d+:[^<>]*>/u;
const linePrefix = /^(\s*(?:\[\d+:[^\]]*\][ \t]*)+)(.*)$/u;
const maxLrcTime = 60_000_000;
const maxLineDriftMs = 500;

function formatLrcTimestamp(ms: number) {
	const minutes = String(Math.floor(ms / 60_000)).padStart(2, "0");
	const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
	return `${minutes}:${seconds}.${String(ms % 1000).padStart(3, "0")}`;
}

type TimedLine = {
	startMs: number;
	endMs?: number;
	text: string;
	words?: readonly LyricWord[];
	reason?: string;
	yrc?: true;
};

function validMs(value: number | undefined): value is number {
	return (
		value !== undefined &&
		Number.isSafeInteger(value) &&
		value >= 0 &&
		value < maxLrcTime
	);
}

function hasOverlap(words: readonly LyricWord[]) {
	return words.some((word, i) => {
		const previous = words[i - 1];
		return (
			previous &&
			(previous.startMs >= word.startMs ||
				(previous.endMs ?? previous.startMs) > word.startMs)
		);
	});
}

function checkedTiming(line: TimedLine): TimedLine {
	const { words, startMs, endMs } = line;
	let reason = line.reason;
	if (words && hasOverlap(words))
		reason = "Overlapping or out-of-order word timings";
	if (
		!reason &&
		(!validMs(startMs) ||
			(endMs !== undefined && (!validMs(endMs) || endMs <= startMs)) ||
			words?.some(
				(word) =>
					!validMs(word.startMs) ||
					(word.endMs !== undefined &&
						(!validMs(word.endMs) || word.endMs <= word.startMs)) ||
					(endMs !== undefined &&
						(word.startMs < startMs || (word.endMs ?? word.startMs) > endMs)),
			))
	)
		reason = "Invalid line or word timing";
	if (!reason && (!words || words.filter(({ text }) => text.trim()).length < 2))
		reason = "Insufficient word timings";
	return reason
		? { startMs, endMs, text: line.text, reason }
		: { startMs, endMs, text: line.text, words };
}

function parseYrc(input: string): TimedLine[] {
	return input.split("\n").flatMap((row) => {
		const line = /^\s*\[(-?\d+),(-?\d+)\](.*)$/u.exec(row);
		if (!line) return [];
		const startMs = Number(line[1]);
		const endMs = startMs + Number(line[2]);
		const body = line[3];
		const tags = [...body.matchAll(/\((-?\d+),(-?\d+),(-?\d+)\)/gu)];
		const prefix = body.slice(0, tags[0]?.index);
		const words = tags.map((tag, index) => ({
			startMs: Number(tag[1]),
			endMs: Number(tag[1]) + Number(tag[2]),
			text: body.slice(tag.index + tag[0].length, tags[index + 1]?.index),
		}));
		const text = prefix + words.map((word) => word.text).join("");
		const reason =
			prefix.trim() || tags.some((tag) => tag[3] !== "0")
				? "Unsupported YRC word layout"
				: undefined;
		const raw: TimedLine = {
			startMs,
			endMs,
			text: text.trim(),
			words,
			reason,
			yrc: true,
		};
		const checked = checkedTiming(raw);
		if (!checked.words && !reason) {
			const stripped = yrcWordsWithoutReadings(raw);
			if (stripped) {
				return [
					{
						startMs,
						endMs,
						text: stripped
							.map((word) => word.text)
							.join("")
							.trim(),
						words: stripped,
						yrc: true,
					},
				];
			}
		}
		return [{ ...checked, yrc: true }];
	});
}

const krcKey = Buffer.from([
	64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105,
]);

export function decodeKrc(base64Content: string): string {
	const data = Buffer.from(base64Content, "base64");
	if (data.subarray(0, 4).toString("hex") !== "6b726331")
		throw new Error("Invalid KRC header");
	const compressed = data.subarray(4);
	for (let i = 0; i < compressed.length; i++)
		compressed[i] ^= krcKey[i % krcKey.length];
	return inflateSync(compressed, { maxOutputLength: 1024 * 1024 }).toString(
		"utf8",
	);
}

export function parseKrc(input: string): TimedLine[] {
	const lines = normalizeLrcLayout(input)
		.split("\n")
		.flatMap((row) => {
			const line = /^\s*\[(-?\d+),(-?\d+)\](.*)$/u.exec(row);
			if (!line) return [];
			const startMs = Number(line[1]);
			const endMs = startMs + Number(line[2]);
			const body = line[3];
			const tags = [...body.matchAll(/<(-?\d+),(-?\d+),(-?\d+)>/gu)];
			const prefix = body.slice(0, tags[0]?.index);
			const words: { startMs: number; endMs: number; text: string }[] = [];
			for (const [index, tag] of tags.entries()) {
				const start = startMs + Number(tag[1]);
				const word = {
					startMs: start,
					endMs: start + Number(tag[2]),
					text: body.slice(tag.index + tag[0].length, tags[index + 1]?.index),
				};
				const previous = words.at(-1);
				if (
					previous &&
					word.endMs > start &&
					start >= previous.startMs &&
					previous.endMs > start &&
					previous.endMs - start <= 200
				) {
					if (start === previous.startMs) {
						word.text = previous.text + word.text;
						words.pop();
					} else {
						previous.endMs = start;
					}
				}
				words.push(word);
			}
			const text = (prefix + words.map(({ text }) => text).join("")).trim();
			if (
				startMs <= 0 &&
				/^(?:作[词詞曲]|[编編]曲|制作人|製作人)(?:\s*[:：/／、]|\s|$)/u.test(
					text,
				) &&
				words.filter((word) => word.endMs > word.startMs && word.text.trim())
					.length < 2
			)
				return [];
			return [
				checkedTiming({
					startMs,
					endMs,
					text,
					words,
					reason:
						prefix.trim() || tags.some((tag) => tag[3] !== "0")
							? "Unsupported KRC word layout"
							: undefined,
				}),
			];
		});
	return rejectOverlappingLines(lines);
}

function ttmlTime(attributes: string, name: "begin" | "end" | "dur") {
	const value = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, "u").exec(
		attributes,
	)?.[2];
	if (!value) return Number.NaN;
	if (name === "dur" && /^\d+(?:\.\d+)?ms$/iu.test(value))
		return Math.round(Number(value.slice(0, -2)));
	if (/^\d+(?:\.\d{1,3})?s$/u.test(value))
		return Math.round(Number(value.slice(0, -1)) * 1000);
	const clock = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)(?:\.(\d{1,3}))?$/u.exec(value);
	if (
		!clock ||
		(name !== "dur" && clock[2].length !== 2) ||
		(clock[1] && Number(clock[2]) >= 60)
	)
		return Number.NaN;
	return (
		(Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) *
			1000 +
		Number((clock[4] ?? "").padEnd(3, "0"))
	);
}

function decodeTtmlText(value: string) {
	return value.replace(
		/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/gu,
		(entity, code: string) => {
			if (code.startsWith("#")) {
				const point = code.startsWith("#x")
					? Number.parseInt(code.slice(2), 16)
					: Number(code.slice(1));
				return point > 0 &&
					point <= 0x10ffff &&
					(point < 0xd800 || point > 0xdfff)
					? String.fromCodePoint(point)
					: entity;
			}
			return (
				{ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<
					string,
					string
				>
			)[code];
		},
	);
}

function parseTtml(input: string): TimedLine[] {
	// Only flat, explicitly timed paragraphs and spans are supported.
	return [...input.matchAll(/<p(?=[\s>])([^<>]*)>([\s\S]*?)<\/p\s*>/gu)].map(
		([, attributes, body]) => {
			const startMs = ttmlTime(attributes, "begin");
			const endMs = ttmlTime(attributes, "end");
			const spans = [
				...body.matchAll(/<span(?=[\s>])([^<>]*)>([^<]*)<\/span\s*>/gu),
			];
			let cursor = 0;
			let unsupported = false;
			const words: LyricWord[] = [];
			for (const span of spans) {
				const between = body.slice(cursor, span.index);
				if (between.trim() || /\r|\n/u.test(span[2])) unsupported = true;
				const previous = words.at(-1);
				if (previous && !between.trim() && !between.includes("\n"))
					previous.text += between;
				words.push({
					text: decodeTtmlText(span[2]),
					startMs: ttmlTime(span[1], "begin"),
					endMs: ttmlTime(span[1], "end"),
				});
				cursor = span.index + span[0].length;
			}
			unsupported ||= Boolean(body.slice(cursor).trim());
			const text = unsupported
				? decodeTtmlText(body.replace(/<[^<>]*>/gu, "")).trim()
				: words
						.map((word) => word.text)
						.join("")
						.trim();
			return checkedTiming({
				startMs,
				endMs,
				text,
				words,
				reason: unsupported ? "Unsupported TTML span layout" : undefined,
			});
		},
	);
}

export function parseLocalWordLyrics(
	input: string,
	extension: string,
): TimedLine[] {
	const source = normalizeLrcLayout(input);
	let lines: TimedLine[];
	switch (extension.toLowerCase()) {
		case ".yrc":
			lines = parseYrc(source);
			break;
		case ".ttml":
			lines = parseTtml(source.replace(/<!--[\s\S]*?-->/gu, ""));
			break;
		case ".lrc":
			lines = parseEnhancedSource(source);
			break;
		default:
			throw new Error(`Unsupported word lyrics format: ${extension}`);
	}
	return rejectOverlappingLines(lines);
}

function rejectOverlappingLines(lines: TimedLine[]) {
	const intervals = lines.map((line) => {
		const last = line.words?.at(-1);
		return {
			start: Math.min(line.startMs, line.words?.[0].startMs ?? line.startMs),
			end: Math.max(
				line.endMs ?? line.startMs,
				last?.endMs ?? last?.startMs ?? line.startMs,
			),
		};
	});
	return lines.map((line, index) => {
		const { start, end } = intervals[index];
		if (
			!line.words ||
			!intervals.some(
				(other, i) =>
					i !== index &&
					(other.start === start || (start < other.end && other.start < end)),
			)
		)
			return line;
		return {
			startMs: line.startMs,
			endMs: line.endMs,
			text: line.text,
			reason: "Overlapping lyric lines",
		};
	});
}

function parseEnhancedSource(source: string): TimedLine[] {
	const { offsetMs, lines } = readLrcTimeline(source);
	if (!lines.length) return [];
	const timed = source.split("\n").flatMap((row) => {
		const match = linePrefix.exec(row);
		if (!match || !possibleWordTag.test(match[2])) return [];
		return parseLRC(`${row}\n[offset:${offsetMs}]`).map(
			({ time, text, words }) => ({
				...checkedTiming({ startMs: Math.round(time * 1000), text, words }),
				endMs: words?.at(-1)?.endMs,
			}),
		);
	});
	return timed.length
		? timed
		: lines
				.filter(({ text }) => text)
				.map(({ rawMs, text }) =>
					checkedTiming({ startMs: Math.max(0, rawMs - offsetMs), text }),
				);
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
	const source = normalizeLrcLayout(lrc);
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

type UpgradeMetrics = {
	upgradedLines: number;
	wordSyncedLines: number;
	coverage: number;
	medianDeviationMs: number;
	p95DeviationMs: number;
};

export function verifyLosslessUpgrade(
	base: string,
	candidate: string,
): UpgradeMetrics {
	const before = normalizeLrcLayout(base).split("\n");
	const after = normalizeLrcLayout(candidate).split("\n");
	const restored = new Map<number, readonly LyricWord[]>();
	if (before.length !== after.length)
		throw new Error("LRC line layout changed");
	for (const [index, raw] of before.entries()) {
		const upgraded = after[index];
		if (raw === upgraded) continue;
		const original = linePrefix.exec(raw);
		const enhanced = linePrefix.exec(upgraded);
		if (
			!original ||
			!enhanced ||
			original[1] !== enhanced[1] ||
			possibleWordTag.test(original[2]) ||
			enhanced[2].replace(wordTagPattern, "") !== original[2]
		)
			throw new Error(`LRC text or timestamps changed on line ${index + 1}`);
		const parsed = parseLRC(upgraded);
		const words = parsed[0]?.words;
		const rawMs = Math.round(parsed[0]?.time * 1000);
		if (parsed.length !== 1 || !words || restored.has(rawMs))
			throw new Error(`No unambiguous word timings on line ${index + 1}`);
		restored.set(rawMs, words);
	}
	const previous = parseLRC(base);
	const next = parseLRC(candidate);
	const projection = ({ time, text, translation }: (typeof next)[number]) => [
		time,
		text,
		translation,
	];
	if (
		JSON.stringify(previous.map(projection)) !==
			JSON.stringify(next.map(projection)) ||
		isInstrumentalLyrics(previous) !== isInstrumentalLyrics(next)
	)
		throw new Error("LRC playback semantics changed");
	if (isInstrumentalLyrics(next))
		throw new Error("Instrumental LRC cannot be upgraded");

	const { lines } = readLrcTimeline(candidate);
	const existing = new Set(
		readLrcTimeline(base)
			.lines.filter(({ words }) => words)
			.map(({ rawMs }) => rawMs),
	);
	const deviations: number[] = [];
	for (const [index, { rawMs, words }] of lines.entries()) {
		const inserted = restored.get(rawMs);
		if (!inserted) continue;
		if (
			existing.has(rawMs) ||
			JSON.stringify(words) !== JSON.stringify(inserted)
		)
			throw new Error("Inserted timings do not upgrade a new primary line");
		const effective = next[index];
		deviations.push(
			Math.abs(
				(effective.words?.[0].startMs ?? 0) - Math.round(effective.time * 1000),
			),
		);
	}
	if (!deviations.length || deviations.length !== restored.size)
		throw new Error("No effective new word timings");
	const sorted = deviations.sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	const wordSyncedLines = next.filter(({ words }) => words).length;
	return {
		upgradedLines: deviations.length,
		wordSyncedLines,
		coverage: wordSyncedLines / next.filter(({ text }) => text).length,
		medianDeviationMs:
			sorted.length % 2
				? sorted[middle]
				: (sorted[middle - 1] + sorted[middle]) / 2,
		p95DeviationMs: sorted[Math.ceil(sorted.length * 0.95) - 1],
	};
}

function injectTags(
	rawText: string,
	words: readonly LyricWord[],
	offsetMs: number,
) {
	let position = rawText.length - rawText.trimStart().length;
	let output = rawText.slice(0, position);
	const tag = (ms: number) => `<${formatLrcTimestamp(ms + offsetMs)}>`;
	for (const [index, word] of words.entries()) {
		const startMs = word.startMs + offsetMs;
		const endMs = word.endMs === undefined ? undefined : word.endMs + offsetMs;
		if (!validMs(startMs) || (endMs !== undefined && !validMs(endMs))) return;
		const text = rawText.slice(position, position + word.text.length);
		if (text !== word.text) return;
		output += tag(word.startMs) + text;
		position += text.length;
		if (word.endMs !== undefined && word.endMs !== words[index + 1]?.startMs)
			output += tag(word.endMs);
	}
	return output + rawText.slice(position);
}

const lyricVariants = new Map<string, string>(
	[
		"后後",
		"残殘",
		"顷頃",
		"个個",
		"让讓",
		"裡裏",
		"万萬",
		"国國",
		"声聲",
		"梦夢",
		"见見",
		"爱愛",
		"时時",
		"间間",
		"归歸",
		"来來",
		"旧舊",
		"会會",
		"过過",
		"对對",
		"与與",
		"为為",
		"边邊",
		"风風",
		"无無",
		"长長",
		"远遠",
		"别別",
		"话話",
		"现現",
		"开開",
		"门門",
		"东東",
		"听聽",
		"说說",
		"从從",
		"还還",
		"　 ",
	].map(([variant, standard]) => [variant, standard] as const),
);

function normalizeLyricVariants(text: string) {
	return [...text].map((char) => lyricVariants.get(char) ?? char).join("");
}

const yrcReadingPattern =
	/(?<=\p{Script=Han})(?:（[\p{Script=Hiragana}\p{Script=Katakana}ー]+）|\([\p{Script=Hiragana}\p{Script=Katakana}ー]+\))/gu;

function yrcWordsWithoutReadings(line: TimedLine) {
	if (!line.yrc || !line.words) return;
	const words: LyricWord[] = [];
	const text = line.words.map((word) => word.text).join("");
	const readings = [...text.matchAll(yrcReadingPattern)];
	let start = 0;
	for (const word of line.words) {
		const end = start + word.text.length;
		let remaining = word.text;
		for (const reading of readings.toReversed()) {
			const from = reading.index;
			const to = from + reading[0].length;
			if (start >= to || end <= from) continue;
			// A word starting inside a reading has no independent time for a literal suffix.
			if (start >= from && end > to) return;
			remaining =
				remaining.slice(0, Math.max(0, from - start)) +
				remaining.slice(to - start);
		}
		if (remaining || !word.text) words.push({ ...word, text: remaining });
		else {
			const previous = words.at(-1);
			if (!previous || !/\p{Script=Han}$/u.test(previous.text)) return;
			previous.endMs = word.endMs;
		}
		start = end;
	}
	return checkedTiming({ ...line, words }).words;
}

function mapWordsToBase(
	words: readonly LyricWord[],
	text: string,
	relaxed: boolean,
) {
	const trimmed = words.map((word) => ({ ...word }));
	trimmed[0].text = trimmed[0].text.trimStart();
	const last = trimmed[trimmed.length - 1];
	last.text = last.text.trimEnd();
	const source = trimmed.map((word) => word.text).join("");
	if (source === text) return trimmed;
	if (
		!relaxed ||
		normalizeLyricVariants(source) !== normalizeLyricVariants(text)
	)
		return;
	const chars = [...text];
	if ([...source].length !== chars.length) return;
	let position = 0;
	return trimmed.map((word) => {
		const end = position + [...word.text].length;
		const original = chars.slice(position, end).join("");
		position = end;
		return { ...word, text: original };
	});
}

export function injectWordTimingsIntoLrc(
	base: string,
	source: readonly TimedLine[],
): { content?: string; metrics?: UpgradeMetrics; reasons: string[] } {
	const { offsetMs, lines } = readLrcTimeline(base);
	const reasons = source.flatMap(({ startMs, reason }) =>
		reason ? [`${startMs} ms: ${reason}`] : [],
	);
	const timings = source.map((line) => {
		const words = yrcWordsWithoutReadings(line);
		return {
			line,
			words,
			normalized:
				words &&
				normalizeLyricVariants(
					words
						.map(({ text }) => text)
						.join("")
						.trim(),
				),
		};
	});
	const rows = normalizeLrcLayout(base).split("\n");
	const targets = new Map<
		number,
		{ index: number; prefix: string; text: string }[]
	>();
	for (const [index, row] of rows.entries()) {
		const match = linePrefix.exec(row);
		if (!match) continue;
		const parsed = parseLRC(row);
		if (parsed.length !== 1 || (match[1].match(/\[/gu)?.length ?? 0) !== 1)
			continue;
		const rawMs = Math.round(parsed[0].time * 1000);
		const group = targets.get(rawMs) ?? [];
		group.push({ index, prefix: match[1], text: match[2] });
		targets.set(rawMs, group);
	}
	for (const line of lines) {
		if (!line.text || line.words) continue;
		const choices = targets
			.get(line.rawMs)
			?.filter(
				({ text }) =>
					text.trim() === line.text ||
					(possibleWordTag.test(text) &&
						text.replace(wordTagPattern, "").trim() === line.text),
			);
		const nearby = timings.filter(
			({ line: { startMs } }) =>
				Math.abs(startMs - (line.rawMs - offsetMs)) <= maxLineDriftMs,
		);
		const exact = nearby.filter(
			({ line: timing }) => timing.text === line.text,
		);
		const relaxed = exact.length === 0;
		const normalizedText = normalizeLyricVariants(line.text);
		const matches = relaxed
			? nearby.filter(({ normalized }) => normalized === normalizedText)
			: exact;
		if (!matches.some((match) => (relaxed ? match.words : match.line.words))) {
			if (
				nearby.some(({ line: timing }) => timing.words) ||
				timings.some(
					({ line: timing, normalized }) =>
						timing.words &&
						(timing.text === line.text || normalized === normalizedText),
				)
			)
				reasons.push(`${line.rawMs} ms: No reliable one-to-one word alignment`);
			continue;
		}
		if (
			matches.length !== 1 ||
			choices?.length !== 1 ||
			possibleWordTag.test(choices[0].text)
		) {
			reasons.push(`${line.rawMs} ms: Ambiguous text or timestamp alignment`);
			continue;
		}
		const [target] = choices;
		const [match] = matches;
		const words = relaxed ? match.words : match.line.words;
		if (!words?.length) continue;
		const nearbyBase = lines.filter(
			({ rawMs }) =>
				Math.abs(match.line.startMs - (rawMs - offsetMs)) <= maxLineDriftMs,
		);
		const exactBase = nearbyBase.filter(({ text }) => text === match.line.text);
		if (
			relaxed
				? exactBase.length > 0 ||
					nearbyBase.filter(
						({ text }) => normalizeLyricVariants(text) === match.normalized,
					).length !== 1
				: exactBase.length !== 1
		) {
			reasons.push(
				`${line.rawMs} ms: Timing source matches multiple base lines`,
			);
			continue;
		}
		const aligned = mapWordsToBase(words, target.text.trim(), relaxed);
		const tagged = aligned && injectTags(target.text, aligned, offsetMs);
		const upgraded = tagged === undefined ? undefined : target.prefix + tagged;
		if (upgraded === undefined || !parseLRC(upgraded)[0]?.words) {
			reasons.push(
				`${line.rawMs} ms: Word timings cannot be inserted losslessly`,
			);
			continue;
		}
		rows[target.index] = upgraded;
	}
	const content = rows.join("\n");
	try {
		return { content, metrics: verifyLosslessUpgrade(base, content), reasons };
	} catch (error) {
		return { reasons: [...reasons, (error as Error).message] };
	}
}

const minVocalWordCoverage = 0.85;
const maxYrcTranslationDriftMs = 1600;
const lyricCreditPattern =
	/^(?:(?:作)?[词詞]|(?:作)?曲|[编編]曲|[制製]作人|混音(?:[师師])?|[录錄]音(?:棚|[师師])?|母[带帶](?:[制製]作)?|演唱|原唱|翻[译譯]|和[声聲]|[监監]制|出品|指[挥揮]|[乐樂][队隊]|合唱|人[声聲]|吉他)\s*[:：]/u;

function isVocalLine({ text }: Pick<LyricLine, "text">) {
	return Boolean(text.trim()) && !lyricCreditPattern.test(text.trim());
}

function vocalWordCoverage(
	lines: readonly Pick<LyricLine, "text" | "words">[],
): { vocalLines: number; wordSyncedLines: number; coverage: number } {
	const vocal = lines.filter(isVocalLine);
	const wordSyncedLines = vocal.filter(({ words }) => words).length;
	return {
		vocalLines: vocal.length,
		wordSyncedLines,
		coverage: vocal.length ? wordSyncedLines / vocal.length : 0,
	};
}

function insufficientVocalCoverage(
	{
		vocalLines,
		wordSyncedLines,
		coverage,
	}: ReturnType<typeof vocalWordCoverage>,
	minCoverage = minVocalWordCoverage,
) {
	if (wordSyncedLines < 2 || coverage < minCoverage)
		return (
			`Insufficient vocal word coverage: ${wordSyncedLines}/${vocalLines} ` +
			`(${(coverage * 100).toFixed(1)}%); need at least 2 lines and ${minCoverage * 100}%`
		);
}

function matchYrcTranslations(
	vocalLines: readonly LyricLine[],
	translations: readonly { ms: number; text: string }[],
) {
	const matched = new Map<number, string>();
	if (!translations.length || !vocalLines.length) return matched;
	// Maximize one-to-one matches in playback order, then exact matches, then proximity.
	const exactBonus = translations.length * maxYrcTranslationDriftMs + 1;
	const matchBonus = (translations.length + 1) * exactBonus;
	const scores = Array.from(
		{ length: translations.length + 1 },
		() => new Float64Array(vocalLines.length + 1),
	);
	const matchScore = (i: number, j: number) => {
		const translation = translations[i];
		const line = vocalLines[j];
		const drift = Math.abs(translation.ms - Math.round(line.time * 1000));
		if (drift > maxYrcTranslationDriftMs || translation.text === line.text)
			return Number.NEGATIVE_INFINITY;
		return matchBonus + (drift === 0 ? exactBonus : -drift);
	};
	for (let i = translations.length - 1; i >= 0; i--) {
		for (let j = vocalLines.length - 1; j >= 0; j--) {
			scores[i][j] = Math.max(
				scores[i + 1][j],
				scores[i][j + 1],
				matchScore(i, j) + scores[i + 1][j + 1],
			);
		}
	}
	for (let i = 0, j = 0; i < translations.length && j < vocalLines.length; ) {
		if (scores[i][j] === matchScore(i, j) + scores[i + 1][j + 1]) {
			matched.set(Math.round(vocalLines[j].time * 1000), translations[i].text);
			i++;
			j++;
		} else if (scores[i][j] === scores[i][j + 1]) j++;
		else i++;
	}
	return matched;
}

export function buildWordSyncedLrcFromYrc(
	baseLrc: string,
	yrcSource: readonly TimedLine[],
	options?: { minCoverage?: number },
): {
	content: string | undefined;
	metrics: ReturnType<typeof vocalWordCoverage> & {
		baseTranslations: number;
		preservedTranslations: number;
	};
	reasons: string[];
} {
	const reasons: string[] = [];
	const translations = parseLRC(baseLrc)
		.flatMap(({ time, translation }) =>
			translation ? [{ ms: Math.round(time * 1000), text: translation }] : [],
		)
		.sort((a, b) => a.ms - b.ms);
	const rows = [...yrcSource]
		.sort((a, b) => a.startMs - b.startMs)
		.flatMap((line) => {
			if (!validMs(line.startMs)) {
				reasons.push(`${line.startMs} ms: Invalid YRC line timestamp`);
				return [];
			}
			const words = yrcWordsWithoutReadings({ ...line, yrc: true });
			const text = line.text.replace(yrcReadingPattern, "");
			const prefix = `[${formatLrcTimestamp(line.startMs)}]`;
			const aligned = words && mapWordsToBase(words, text, false);
			const tagged = aligned && injectTags(text, aligned, 0);
			const row = prefix + (tagged ?? text);
			return [{ row, prefix, ms: line.startMs }];
		});
	const lines = parseLRC(rows.map(({ row }) => row).join("\n"));
	const metrics = {
		...vocalWordCoverage(lines),
		baseTranslations: translations.length,
		preservedTranslations: 0,
	};
	const insufficient = insufficientVocalCoverage(metrics, options?.minCoverage);
	const instrumental = isInstrumentalLyrics(lines);
	if (insufficient) reasons.push(insufficient);
	if (instrumental) reasons.push("Instrumental LRC cannot be upgraded");
	if (insufficient || instrumental)
		return { content: undefined, metrics, reasons };

	const matched = matchYrcTranslations(lines.filter(isVocalLine), translations);
	const bilingualRows = rows.flatMap(({ row, prefix, ms }, index) => {
		const translation = matched.get(ms);
		return translation && rows[index + 1]?.ms !== ms
			? [row, prefix + translation]
			: [row];
	});
	const content = `${bilingualRows.join("\n")}\n`;
	metrics.preservedTranslations = parseLRC(content).filter(
		({ time, translation }) =>
			translation && matched.get(Math.round(time * 1000)) === translation,
	).length;
	if (metrics.preservedTranslations < metrics.baseTranslations)
		reasons.push(
			`Preserved ${metrics.preservedTranslations}/${metrics.baseTranslations} base translations`,
		);
	return { content, metrics, reasons };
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
	extension: ".lrc" | ".ttml" = ".lrc",
): LyricsObject {
	if (!trackIdPattern.test(trackId))
		throw new Error(`Invalid track ID: ${trackId}`);
	const hash = sha256(
		extension === ".ttml" ? normalizeLrcLayout(content) : content,
	);
	return {
		sha256: hash,
		key: `lyrics/${trackId}-${hash.slice(0, 12)}${extension}`,
	};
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

const ttmlVersionWord = /\b(?:cover|ver|version)\b|翻唱|现场|現場/u;

function splitTitle(value: string, ttml = false) {
	const versions: string[] = [];
	const isVersion = (label: string) =>
		versionWord.test(label) || (ttml && ttmlVersionWord.test(label));
	const base = value
		.normalize("NFKC")
		.replace(/\(([^()]*)\)|\[([^[\]]*)\]/gu, (part, parens, brackets) => {
			const label = cleanName(parens ?? brackets);
			if (!isVersion(label)) return part;
			versions.push(label);
			return " ";
		});
	const parts = base.split(/\s+[-–—]\s+|\s*~\s*/u);
	const title = parts
		.filter((part, index) => {
			const label = cleanName(part);
			if (!index || !isVersion(label)) return true;
			versions.push(label);
			return false;
		})
		.join(" ");
	const name = (
		ttml
			? title.replace(
					/\s+(cover(?:\s+ver\.?)?|翻唱|现场|現場)\s*$/iu,
					(_, suffix: string) => {
						versions.push(cleanName(suffix));
						return "";
					},
				)
			: title
	).replace(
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
	if (durationDelta !== undefined && durationDelta > maxDurationTolerance)
		return;
	const versionMatches = target.version === match.version;
	const status =
		versionMatches &&
		durationDelta !== undefined &&
		durationDelta <= matchedDurationTolerance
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

async function openDurationCache({
	outDir,
	probeDuration,
}: Pick<DryRunOptions, "outDir" | "probeDuration">) {
	const path = join(outDir, "duration-cache.json");
	const cache = await readDurationCache(path);
	let changed = false;
	return {
		async resolve(track: Track, audioDuration?: number) {
			const known = [track.duration, track.durationSeconds, audioDuration].find(
				validDuration,
			);
			if (known !== undefined || !isHttpsUrl(track.url)) return known;
			const cached = cache.get(track.url);
			if (cached !== undefined || probeDuration === false) return cached;
			const duration = await probeRemoteDuration(track.url);
			if (duration !== undefined) {
				cache.set(track.url, duration);
				changed = true;
			}
			return duration;
		},
		async save() {
			if (changed) await writeJson(path, Object.fromEntries(cache));
		},
	};
}

type UpgradeEntry = {
	trackId: string;
	action: "upgrade-lrc";
	mode?: "lossless" | "yrc-replace" | "timed-replace";
	allowTranslationLoss?: boolean;
	previousLrc: string;
	previousSha256: string;
	lrcFile: string;
	sha256: string;
};

const upgradeEntry: z.ZodType<UpgradeEntry> = z.strictObject({
	trackId: z.string().regex(trackIdPattern),
	action: z.literal("upgrade-lrc"),
	mode: z.enum(["lossless", "yrc-replace", "timed-replace"]).optional(),
	allowTranslationLoss: z.boolean().optional(),
	previousLrc: z.string().min(1),
	previousSha256: z.string().regex(sha256Pattern),
	lrcFile: z.string().trim().min(1),
	sha256: z.string().regex(sha256Pattern),
});
type TtmlUpgradeEntry = {
	trackId: string;
	action: "upgrade-ttml";
	previousLrc: string;
	previousSha256: string;
	ttmlFile: string;
	candidateSha256: string;
};
const ttmlUpgradeEntry: z.ZodType<TtmlUpgradeEntry> = z.strictObject({
	trackId: z.string().regex(trackIdPattern),
	action: z.literal("upgrade-ttml"),
	previousLrc: z.string().min(1),
	previousSha256: z.string().regex(sha256Pattern),
	ttmlFile: z.string().trim().min(1),
	candidateSha256: z.string().regex(sha256Pattern),
});
type LyricsUpgrade = UpgradeEntry | TtmlUpgradeEntry;

const approvedEntries = z.array(
	z.union([
		z.strictObject({
			trackId: z.string().regex(trackIdPattern),
			action: z.enum(["lrc", "instrumental", "skip"]),
			lrcFile: z.string().trim().min(1).optional(),
			url: z
				.string()
				.refine(isHttpsUrl, "Expected a trusted HTTPS URL")
				.optional(),
		}),
		upgradeEntry,
		ttmlUpgradeEntry,
	]),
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
	upgrade?: {
		entry: LyricsUpgrade;
		baselineSha256: string;
		base: string;
		content: string;
		publicBase: string;
	};
};

function checkUpgradeInputs(
	track: Track | undefined,
	entry: LyricsUpgrade,
	base: string | undefined,
) {
	if (!track || track.removed)
		throw new Error(
			`Cannot upgrade missing or removed track: ${entry.trackId}`,
		);
	if (track.lrc !== entry.previousLrc)
		throw new Error(`Previous LRC reference changed: ${entry.trackId}`);
	if (parseLRC(entry.previousLrc).length && base !== entry.previousLrc)
		throw new Error(
			`Inline LRC baseline differs from the manifest: ${entry.trackId}`,
		);
	if (base === undefined || sha256(base) !== entry.previousSha256)
		throw new Error(`Missing or changed base LRC: ${entry.trackId}`);
	return base;
}

function checkUpgrade(
	track: Track | undefined,
	entry: LyricsUpgrade,
	base: string | undefined,
	content: string | undefined,
) {
	const baseline = checkUpgradeInputs(track, entry, base);
	if (entry.action === "upgrade-ttml") {
		if (content === undefined || sha256(content) !== entry.candidateSha256)
			throw new Error(`Missing or changed candidate TTML: ${entry.trackId}`);
		const candidate = parseNativeTtml(content);
		const previous = parseLRC(baseline);
		if (!previous.some(isVocalLine) || isInstrumentalLyrics(previous))
			throw new Error(`Invalid or instrumental base LRC: ${entry.trackId}`);
		if (!candidate || normalizeLrcLayout(content) !== content)
			throw new Error(
				`Invalid or instrumental candidate TTML: ${entry.trackId}`,
			);
		const object = buildLyricsObjectKey(entry.trackId, content, ".ttml");
		checkNewLyricsKey(entry, object);
		return object;
	}
	if (content === undefined || sha256(content) !== entry.sha256)
		throw new Error(`Missing or changed candidate LRC: ${entry.trackId}`);
	const object = buildLyricsObjectKey(entry.trackId, content);
	const lines = parseLRC(content);
	if (entry.mode === "yrc-replace" || entry.mode === "timed-replace") {
		if (!lines.length || isInstrumentalLyrics(lines))
			throw new Error(
				`Invalid or instrumental candidate LRC: ${entry.trackId}`,
			);
		if (lines.some(({ text }) => possibleWordTag.test(text)))
			throw new Error(
				`Candidate LRC contains leaked word tags: ${entry.trackId}`,
			);
		const baseTrans = parseLRC(baseline).filter(
			({ translation }) => translation,
		).length;
		const candTrans = lines.filter(({ translation }) => translation).length;
		if (
			baseTrans > 0 &&
			candTrans < Math.ceil(baseTrans * 0.85) &&
			!entry.allowTranslationLoss
		)
			throw new Error(
				`Preserved only ${candTrans}/${baseTrans} base translations: ${entry.trackId}`,
			);
		checkNewLyricsKey(entry, object);
	} else verifyLosslessUpgrade(baseline, content);
	const insufficient = insufficientVocalCoverage(vocalWordCoverage(lines));
	if (insufficient) throw new Error(`${insufficient}: ${entry.trackId}`);
	return object;
}

function checkNewLyricsKey(
	entry: Pick<LyricsUpgrade, "previousLrc" | "trackId" | "action">,
	{ key }: LyricsObject,
) {
	const previousPath = isHttpsUrl(entry.previousLrc)
		? decodeURIComponent(new URL(entry.previousLrc).pathname)
		: entry.previousLrc;
	if (previousPath === key || previousPath.endsWith(`/${key}`))
		throw new Error(
			`Candidate ${entry.action === "upgrade-ttml" ? "TTML" : "LRC"} must use a new object key: ${entry.trackId}`,
		);
}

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
		readTtml?: (file: string) => string | undefined;
		readBaseLrc?: (trackId: string, previousLrc: string) => string | undefined;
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
	for (const entry of Array.isArray(approved) ? approved : approved.entries) {
		const { trackId, action } = entry;
		if (seen.has(trackId)) throw new Error(`Duplicate track ID: ${trackId}`);
		seen.add(trackId);
		const track = tracks.get(trackId);
		if (!track) throw new Error(`Unknown track ID: ${trackId}`);
		if (action === "skip") continue;
		if (action === "upgrade-lrc" || action === "upgrade-ttml") {
			if (Array.isArray(approved))
				throw new Error("Word upgrades require a manifest review baseline");
			const base = parseLRC(entry.previousLrc).length
				? entry.previousLrc
				: options.readBaseLrc?.(trackId, entry.previousLrc);
			const raw =
				action === "upgrade-ttml"
					? (options.readTtml ?? options.readLrc)(entry.ttmlFile)
					: options.readLrc(entry.lrcFile);
			const content =
				action === "upgrade-ttml" && raw !== undefined
					? normalizeLrcLayout(raw)
					: raw;
			const { key } = checkUpgrade(track, entry, base, content);
			if (base === undefined || content === undefined)
				throw new Error(`Missing upgrade inputs: ${trackId}`);
			const root = publicBase.replace(/\/+$/u, "");
			updates.push({
				trackId,
				lrc: `${root}/${key}`,
				upgrade: {
					entry,
					baselineSha256: approved.baselineSha256,
					base,
					content,
					publicBase: root,
				},
				...(options.uploadR2 ? { upload: { key, content } } : {}),
			});
			continue;
		}
		let update: Backfill = { trackId, lrc: instrumental };
		if (action === "lrc") {
			const { lrcFile, url } = entry;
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
		if (update.upgrade) {
			const { entry, baselineSha256, base, content, publicBase } =
				update.upgrade;
			if (sha256(JSON.stringify(manifest)) !== baselineSha256)
				throw new Error("Music manifest has changed since the review baseline");
			const { key } = checkUpgrade(
				tracks.get(update.trackId),
				entry,
				base,
				content,
			);
			if (
				entry.trackId !== update.trackId ||
				!isHttpsUrl(publicBase) ||
				/[?#]/u.test(publicBase) ||
				update.lrc !== `${publicBase}/${key}` ||
				(update.upload &&
					(update.upload.key !== key || update.upload.content !== content))
			)
				throw new Error(`Invalid word upgrade object: ${update.trackId}`);
		} else checkBackfill(tracks.get(update.trackId), update);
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

async function indexLocalFiles(directory: string, mode?: "words" | "ttml") {
	const index = new Map<string, string[]>();
	for (const entry of await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	})) {
		const ext = extname(entry.name);
		const extensions =
			mode === "ttml"
				? /^\.ttml$/iu
				: mode === "words"
					? /^\.(?:lrc|yrc|ttml)$/iu
					: /^\.(?:lrc|flac|mp3|wav)$/iu;
		if (!entry.isFile() || !extensions.test(ext)) continue;
		const stem = cleanName(basename(entry.name, ext));
		const files = index.get(stem) ?? [];
		files.push(join(entry.parentPath, entry.name));
		index.set(stem, files);
	}
	return index;
}

export function embeddedLyrics(
	metadata: IAudioMetadata,
	onReview?: (reason: string) => void,
): string[] {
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
		const review = () => {
			onReview?.(
				"Millisecond SYLT lacks unambiguous line boundaries or timestamps",
			);
			return "";
		};
		if (
			tag.syncText.length > 1 &&
			!tag.syncText.some(({ text }) => /[\r\n]/u.test(text))
		)
			return review();
		const lines: string[] = [];
		let start: number | undefined;
		let lastStart = -1;
		let current = "";
		for (const { timestamp, text } of tag.syncText) {
			if (!validMs(timestamp)) return review();
			for (const [index, part] of text.split(/\r\n?|\n/u).entries()) {
				if (index && current.trim() && start !== undefined) {
					if (start <= lastStart) return review();
					lines.push(`[${formatLrcTimestamp(start)}]${current}`);
					lastStart = start;
					current = "";
					start = undefined;
				}
				if (part) {
					start ??= timestamp;
					current += part;
				}
			}
		}
		if (current.trim() && start !== undefined) {
			if (start <= lastStart) return review();
			lines.push(`[${formatLrcTimestamp(start)}]${current}`);
		}
		return lines.join("\n");
	});
	return [...taggedLrc, ...syncedTags].filter(Boolean);
}

async function readLocalLrc(path: string): Promise<string> {
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
		await readFile(path),
	);
}

const lrclibResult = z.object({
	id: z.number(),
	trackName: z.string(),
	artistName: z.string(),
	duration: z.number().nullish(),
	syncedLyrics: z.string().nullish(),
	hasWordSync: z.boolean().optional(),
	lyricsfile: z.string().nullish(),
});

const lyricsfileInterval = z.object({
	start_ms: z.number().int(),
	end_ms: z.number().int().nullish(),
	duration_ms: z.number().int().nullish(),
});
const lyricsfileWord = lyricsfileInterval.extend({
	text: z.string().optional(),
	word: z.string().optional(),
});
const lyricsfileLine = lyricsfileInterval.extend({
	text: z.string().optional(),
	words: z.array(lyricsfileWord),
});

function lyricsfileEnd(timing: z.infer<typeof lyricsfileInterval>) {
	return (
		timing.end_ms ??
		(timing.duration_ms == null
			? undefined
			: timing.start_ms + timing.duration_ms)
	);
}

function restoreLyricsfileSpaces(words: LyricWord[], text: string) {
	let remaining = text.trim();
	let previous: LyricWord | undefined;
	for (const word of words) {
		const token = word.text.trim();
		const next = remaining.trimStart();
		if (!token || !next.startsWith(token)) return false;
		if (previous)
			previous.text += remaining.slice(0, remaining.length - next.length);
		word.text = token;
		remaining = next.slice(token.length);
		previous = word;
	}
	return !remaining;
}

function parseLyricsfile(source: string) {
	const { lines } = z
		.object({ lines: z.array(z.unknown()) })
		.parse(parseYaml(source, { maxAliasCount: 0 }));
	return rejectOverlappingLines(
		lines.map((input) => {
			const result = lyricsfileLine.safeParse(input);
			if (!result.success)
				return {
					startMs: Number.NaN,
					text: "",
					reason: "Invalid LRCLIB lyricsfile line",
				};
			const row = result.data;
			const startMs = row.start_ms;
			const endMs = lyricsfileEnd(row);
			const rawWords = row.words.map((word) => ({
				startMs: word.start_ms,
				endMs: lyricsfileEnd(word),
				text: word.text ?? word.word ?? "",
			}));
			const joined = rawWords
				.map((word) => word.text)
				.join("")
				.trim();
			const text = row.text?.trim() ?? joined;
			const line = { startMs, endMs, text };
			if (!validMs(startMs) || !validMs(endMs) || startMs >= endMs)
				return { ...line, reason: "Invalid LRCLIB line interval" };
			if (
				rawWords.some(({ text }) => !text || /[\r\n]/u.test(text)) ||
				/[\r\n]/u.test(text) ||
				(joined !== text && !restoreLyricsfileSpaces(rawWords, text))
			)
				return {
					...line,
					reason: "LRCLIB word text does not represent the line",
				};
			const cjk =
				text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/gu)
					?.length ?? 0;
			if (
				cjk > [...text.replace(/\s/gu, "")].length / 2 &&
				cjk > 4 * rawWords.filter(({ text }) => text.trim()).length
			)
				return { ...line, reason: "Coarsely segmented LRCLIB line" };
			const interpretations = [...new Set([0, startMs])]
				.map((offset) =>
					rawWords.map((word) => ({
						...word,
						startMs: word.startMs + offset,
						endMs: word.endMs === undefined ? undefined : word.endMs + offset,
					})),
				)
				.filter((words) =>
					words.every(
						(word) =>
							word.startMs >= startMs &&
							word.startMs < endMs &&
							(word.endMs === undefined || word.endMs <= endMs),
					),
				);
			if (interpretations.length !== 1)
				return {
					...line,
					reason: "Ambiguous or out-of-bounds LRCLIB word times",
				};
			return checkedTiming({ ...line, words: interpretations[0] });
		}),
	);
}

const neteaseSearchSong = z.object({
	id: z.number().int(),
	name: z.string(),
	artists: z.array(z.object({ name: z.string() })),
	duration: z.number(),
});
const neteaseSearchResult = z.object({
	code: z.literal(200),
	result: z
		.object({
			songs: z.array(neteaseSearchSong).optional(),
		})
		.optional(),
});
const neteaseLyricsResult = z.object({
	code: z.literal(200),
	nolyric: z.boolean().optional(),
	lrc: z.object({ lyric: z.string().optional() }).nullish(),
	tlyric: z.object({ lyric: z.string().optional() }).nullish(),
	yrc: z.object({ lyric: z.string().optional() }).nullish(),
});

function createNeteaseClient(
	words = false,
	wait: (ms: number) => Promise<void> = delay,
) {
	let nextRequest = 0;
	async function request(path: string, params: Record<string, string>) {
		const url = new URL(path, "https://music.163.com");
		url.search = new URLSearchParams(params).toString();
		const spacing = words ? (path === "/api/search/get/web" ? 1500 : 750) : 600;
		const backoffs = [0, 1500, 3000];
		for (const [attempt, backoff] of backoffs.entries()) {
			const lastAttempt = attempt === backoffs.length - 1;
			await wait(Math.max(backoff, nextRequest - Date.now()));
			const response = await fetch(url, {
				redirect: "error",
				signal: AbortSignal.timeout(8000),
				headers: {
					"User-Agent":
						"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
					Referer: "https://music.163.com/",
				},
			});
			try {
				if (response.status !== 200) {
					await response.body?.cancel();
					if (lastAttempt) throw new Error(`NetEase HTTP ${response.status}`);
					continue;
				}
				const data = await response.json();
				if (typeof data?.code === "number" && data.code !== 200) {
					if (lastAttempt) throw new Error(`NetEase API code ${data.code}`);
					continue;
				}
				return data;
			} finally {
				nextRequest = Date.now() + spacing;
			}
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
					...(words ? { yv: "1", ytv: "1" } : {}),
				}),
			);
		},
	};
}

const kugouSearchCandidate = z.object({
	id: z.union([z.string().min(1), z.number().int()]),
	accesskey: z.string().min(1),
	song: z.string(),
	singer: z.string(),
	duration: z.number().positive(),
	krctype: z.number().optional(),
	score: z.number().optional(),
});

function createKugouClient(fetcher: typeof fetch = fetch) {
	let nextRequest = 0;
	let rateLimited = false;
	async function request(url: URL) {
		if (rateLimited) throw new Error("KuGou requests paused after HTTP 429");
		const wait = nextRequest - Date.now();
		if (wait > 0) await delay(wait);
		try {
			const response = await fetcher(url, {
				redirect: "error",
				signal: AbortSignal.timeout(10_000),
			});
			if (!response.ok) {
				if (response.status === 429) rateLimited = true;
				await response.body?.cancel();
				throw new Error(`KuGou HTTP ${response.status}`);
			}
			return await response.json();
		} finally {
			nextRequest = Date.now() + 300;
		}
	}
	return {
		async search(track: Song) {
			const keyword = encodeURIComponent(`${track.artist} - ${track.name}`);
			const url = new URL(
				`https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${keyword}`,
			);
			const { candidates } = z
				.object({ candidates: z.array(z.unknown()).optional() })
				.parse(await request(url));
			return (candidates ?? [])
				.flatMap((candidate) => {
					const parsed = kugouSearchCandidate.safeParse(candidate);
					if (!parsed.success) return [];
					const result = parsed.data;
					const song = {
						name: result.song,
						artist: result.singer,
						duration: result.duration / 1000,
					};
					const confidence = compareSong(track, song);
					if (!confidence?.versionMatches) return [];
					return [{ result, song, confidence }];
				})
				.sort(
					(a, b) =>
						Number(b.confidence.status === "matched") -
							Number(a.confidence.status === "matched") ||
						Number(b.result.krctype === 2) - Number(a.result.krctype === 2) ||
						(b.result.score ?? 0) - (a.result.score ?? 0) ||
						(a.confidence.durationDelta ?? 0) -
							(b.confidence.durationDelta ?? 0),
				);
		},
		async lyrics(id: string | number, accesskey: string) {
			const url = new URL("https://lyrics.kugou.com/download");
			url.search = new URLSearchParams({
				ver: "1",
				client: "pc",
				id: String(id),
				accesskey,
				fmt: "krc",
				charset: "utf8",
			}).toString();
			const { content } = z
				.object({ content: z.string().min(1) })
				.parse(await request(url));
			return decodeKrc(content);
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
	source: "local" | "embedded" | "netease" | "kugou" | "lrclib";
	file?: string;
	neteaseId?: number;
	kugouId?: string;
	lrclibId?: number;
	withTranslation?: boolean;
	name?: string;
	artist?: string;
	duration?: number;
	durationDelta?: number;
	versionMatches?: boolean;
};

function neteaseSong(result: z.infer<typeof neteaseSearchSong>) {
	return {
		name: result.name,
		artist: result.artists.map(({ name }) => name).join(" / "),
		duration: result.duration / 1000,
	};
}

async function collectNetease(
	client: ReturnType<typeof createNeteaseClient>,
	track: Song,
	candidates: Candidate[],
	errors: string[],
) {
	let instrumentalSuggested = false;
	try {
		for (const result of await client.search(track)) {
			const song = neteaseSong(result);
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
					? embeddedLyrics(audio, (reason) => errors.push(`${file}: ${reason}`))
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

const lyricSourceValues = [
	"local",
	"netease",
	"kugou",
	"lrclib",
	"amll-db",
	"lunabeat",
	"all",
] as const;
type LyricSource = (typeof lyricSourceValues)[number];
const lyricSources = z.enum(lyricSourceValues);

type ReportCandidate = Omit<Candidate, "content" | "withTranslation"> &
	LyricsObject & {
		withTranslation: boolean;
		lrcFile: string;
		metrics?: Partial<UpgradeMetrics> &
			Partial<ReturnType<typeof buildWordSyncedLrcFromYrc>["metrics"]>;
		mode?: Exclude<UpgradeEntry["mode"], "lossless">;
	};
type TrackReport<T = ReportCandidate> = {
	trackId: string;
	name: string;
	artist: string;
	duration: number | undefined;
	status: Confidence;
	suggestedAction: "instrumental" | undefined;
	candidates: T[];
	errors: string[];
};
type DryRunResult<T = ReportCandidate> = {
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
	tracks: TrackReport<T>[];
};

function hasCompetingContent(candidates: readonly Candidate[]): boolean {
	return new Set(candidates.map(({ content }) => content)).size > 1;
}

async function writeJson(path: string, value: unknown) {
	await writeOutput(path, `${JSON.stringify(value, null, "\t")}\n`);
}

async function writeOutput(path: string, content: string) {
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, content, "utf8");
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true });
	}
}

type DryRunOptions = {
	localDir?: string;
	baseLyricsDir?: string;
	amllDbDir?: string;
	amllDbBase?: string;
	lunabeatBase?: string;
	target?: "words" | "ttml";
	source?: LyricSource;
	probeDuration?: boolean;
	track?: string;
	limit?: number;
	outDir: string;
	waitForNetease?: (ms: number) => Promise<void>;
	fetchKugou?: typeof fetch;
	fetchTtml?: typeof fetch;
	readTtmlFile?: typeof readLocalLrc;
};

function baseCachePath(outDir: string, trackId: string, reference: string) {
	return join(
		outDir,
		"base-lyrics",
		`${trackId}-${sha256(reference).slice(0, 12)}.lrc`,
	);
}

async function readBaseLyrics(
	trackId: string,
	reference: string,
	directory?: string,
	cache?: { outDir: string; fetchMissing?: boolean; fetcher?: typeof fetch },
) {
	if (parseLRC(reference).length) return reference;
	if (!trackIdPattern.test(trackId)) return;
	const file = basename(new URL(reference, defaultPublicBase).pathname);
	const cached =
		cache && isHttpsUrl(reference)
			? baseCachePath(cache.outDir, trackId, reference)
			: undefined;
	const paths = directory
		? [
				...new Set([
					`${trackId}.lrc`,
					...(extname(file).toLowerCase() === ".ttml"
						? [`${trackId}.ttml`, file]
						: []),
					...(extname(file).toLowerCase() === ".lrc" ? [file] : []),
					...(cached ? [basename(cached)] : []),
				]),
			].map((name) => join(directory, name))
		: [];
	if (cached) paths.push(cached);
	for (const path of paths) {
		try {
			return await readLocalLrc(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	if (!cached || !cache?.fetchMissing) return;
	const response = await (cache.fetcher ?? fetch)(reference, {
		redirect: "error",
		signal: AbortSignal.timeout(8000),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Base LRC HTTP ${response.status}`);
	}
	const content = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: true,
	}).decode(await response.arrayBuffer());
	if (!parseLRC(content).some(({ text }) => text))
		throw new Error("Invalid remote base LRC");
	await mkdir(dirname(cached), { recursive: true });
	await writeCandidate(cached, content);
	return content;
}

async function dryRunWordUpgrade(
	manifest: MusicManifest,
	baselineSha256: string,
	options: DryRunOptions,
): Promise<DryRunResult> {
	const source = options.source ?? "local";
	const files =
		options.localDir && (source === "local" || source === "all")
			? await indexLocalFiles(resolve(options.localDir), "words")
			: undefined;
	const netease =
		source === "all" || source === "netease"
			? createNeteaseClient(true, options.waitForNetease)
			: undefined;
	const kugou =
		source === "all" || source === "kugou"
			? createKugouClient(options.fetchKugou)
			: undefined;
	const searchLrclib = source === "lrclib" ? createLrclibSearch() : undefined;
	const durationCache =
		netease || kugou || searchLrclib
			? await readDurationCache(join(options.outDir, "duration-cache.json"))
			: undefined;
	const active = manifest.tracks.filter(({ removed }) => !removed);
	const stemCount = new Map<string, number>();
	for (const track of active) {
		for (const stem of localStems(track))
			stemCount.set(stem, (stemCount.get(stem) ?? 0) + 1);
	}
	const targets = active
		.filter(
			({ id, lrc }) =>
				lrc &&
				!isInstrumentalLyrics(parseLRC(lrc)) &&
				(!options.track || id === options.track),
		)
		.slice(0, options.limit);
	const tracks: TrackReport[] = [];
	const entries: z.infer<typeof approvedEntries> = [];
	await mkdir(join(options.outDir, "lyrics"), { recursive: true });
	for (const track of targets) {
		const previousLrc = track.lrc;
		if (!previousLrc) continue;
		const errors: string[] = [];
		const candidates: ReportCandidate[] = [];
		const duration = [
			track.duration,
			track.durationSeconds,
			durationCache?.get(track.url),
		].find(validDuration);
		let base: string | undefined;
		try {
			base = await readBaseLyrics(
				track.id,
				previousLrc,
				options.baseLyricsDir,
				{
					outDir: options.outDir,
					fetchMissing: true,
				},
			);
		} catch (error) {
			errors.push(`Base LRC: ${String(error)}`);
		}
		if (base === undefined) {
			if (!errors.length) errors.push("Missing base LRC");
		} else {
			const lines = parseLRC(base).filter(({ text }) => text);
			if (
				lines.length &&
				(isInstrumentalLyrics(lines) || lines.every(({ words }) => words))
			)
				continue;
			if (!lines.length) errors.push("Invalid base LRC");
			else {
				const baseline = base;
				const withTranslation = lines.some(({ translation }) =>
					Boolean(translation),
				);
				async function addCandidate(
					timings: readonly TimedLine[],
					details: Omit<Candidate, "content" | "withTranslation">,
					label: string,
				) {
					if (!timings.length) {
						errors.push(`${label}: No recognized word timings`);
						return;
					}
					const result = injectWordTimingsIntoLrc(baseline, timings);
					const replacement =
						details.source === "netease" &&
						(!result.content ||
							vocalWordCoverage(parseLRC(result.content)).coverage <
								minVocalWordCoverage)
							? buildWordSyncedLrcFromYrc(baseline, timings)
							: undefined;
					const reasons = replacement?.content
						? replacement.reasons
						: [...result.reasons, ...(replacement?.reasons ?? [])];
					errors.push(...reasons.map((reason) => `${label}: ${reason}`));
					const content = replacement ? replacement.content : result.content;
					if (!content) return;
					if (details.source === "kugou") {
						const insufficient = insufficientVocalCoverage(
							vocalWordCoverage(parseLRC(content)),
						);
						if (insufficient) {
							errors.push(`${label}: ${insufficient}`);
							return;
						}
					}
					const object = buildLyricsObjectKey(track.id, content);
					await writeCandidate(join(options.outDir, object.key), content);
					candidates.push({
						...details,
						...object,
						lrcFile: object.key,
						...(replacement
							? {
									status: "review" as const,
									mode: "yrc-replace" as const,
									withTranslation:
										replacement.metrics.preservedTranslations > 0,
									metrics: replacement.metrics,
								}
							: { withTranslation, metrics: result.metrics }),
					});
				}
				for (const stem of localStems(track)) {
					for (const file of [...(files?.get(stem) ?? [])].sort()) {
						try {
							const extension = extname(file).toLowerCase();
							const timings = parseLocalWordLyrics(
								await readLocalLrc(file),
								extension,
							);
							if (
								extension === ".lrc" &&
								timings.length &&
								timings.every(
									({ reason }) => reason === "Insufficient word timings",
								)
							)
								continue;
							await addCandidate(
								timings,
								{
									file,
									source: "local",
									status: stemCount.get(stem) === 1 ? "matched" : "review",
								},
								file,
							);
						} catch (error) {
							errors.push(`${file}: ${String(error)}`);
						}
					}
				}
				const songToMatch = { ...track, duration };
				if (netease && !candidates.length) {
					try {
						for (const result of await netease.search(songToMatch)) {
							const song = neteaseSong(result);
							const confidence = compareSong(songToMatch, song);
							if (!confidence) continue;
							const label = `NetEase ${result.id}`;
							try {
								const lyrics = await netease.lyrics(result.id);
								if (lyrics.nolyric || !lyrics.yrc?.lyric?.trim()) continue;
								await addCandidate(
									parseLocalWordLyrics(lyrics.yrc.lyric, ".yrc"),
									{
										...song,
										...confidence,
										source: "netease",
										neteaseId: result.id,
									},
									label,
								);
							} catch (error) {
								errors.push(`${label}: ${String(error)}`);
							}
						}
					} catch (error) {
						errors.push(String(error));
					}
				}
				if (kugou && !candidates.length) {
					try {
						for (const { result, song, confidence } of await kugou.search(
							songToMatch,
						)) {
							const label = `KuGou ${result.id}`;
							try {
								await addCandidate(
									parseKrc(await kugou.lyrics(result.id, result.accesskey)),
									{
										...song,
										...confidence,
										source: "kugou",
										kugouId: String(result.id),
									},
									label,
								);
								if (candidates.length) break;
							} catch (error) {
								errors.push(`${label}: ${String(error)}`);
							}
						}
					} catch (error) {
						errors.push(String(error));
					}
				}
				if (searchLrclib && !candidates.length) {
					try {
						for (const result of await searchLrclib(track)) {
							if (result.hasWordSync !== true || !result.lyricsfile?.trim())
								continue;
							const song = {
								name: result.trackName,
								artist: result.artistName,
								duration: result.duration ?? undefined,
							};
							const confidence = compareSong(songToMatch, song);
							if (!confidence) continue;
							const label = `LRCLIB ${result.id}`;
							try {
								await addCandidate(
									parseLyricsfile(result.lyricsfile),
									{
										...song,
										...confidence,
										source: "lrclib",
										lrclibId: result.id,
									},
									label,
								);
							} catch (error) {
								errors.push(`${label}: ${String(error)}`);
							}
						}
					} catch (error) {
						errors.push(String(error));
					}
				}
			}
		}
		const distinctCandidates = new Set(candidates.map(({ sha256 }) => sha256));
		const status =
			errors.length ||
			candidates.some(({ status }) => status === "review") ||
			distinctCandidates.size > 1
				? "review"
				: candidates.length
					? "matched"
					: "not-found";
		tracks.push({
			trackId: track.id,
			name: track.name,
			artist: track.artist,
			duration,
			status,
			suggestedAction: undefined,
			candidates,
			errors,
		});
		const candidate = candidates[0];
		if (base !== undefined && status === "matched") {
			const { lrcFile, sha256: hash, mode } = candidate;
			entries.push({
				trackId: track.id,
				action: "upgrade-lrc",
				previousLrc,
				previousSha256: sha256(base),
				lrcFile,
				sha256: hash,
				...(mode ? { mode } : {}),
			});
		} else entries.push({ trackId: track.id, action: "skip" });
	}
	const summary = {
		total: tracks.length,
		matched: tracks.filter(({ status }) => status === "matched").length,
		review: tracks.filter(({ status }) => status === "review").length,
		instrumentalSuggested: 0,
		notFound: tracks.filter(({ status }) => status === "not-found").length,
		withTranslation: tracks.filter(({ candidates }) =>
			candidates.some(({ withTranslation }) => withTranslation),
		).length,
	};
	const reportPath = join(options.outDir, "report.json");
	const draftPath = join(options.outDir, "approved.draft.json");
	await writeJson(reportPath, {
		baselineSha256,
		target: "words",
		summary,
		tracks,
	});
	await writeJson(draftPath, { baselineSha256, entries });
	return { reportPath, draftPath, summary, tracks };
}

function parseNativeTtml(content: string) {
	if (
		!/^(?:<\?xml\b[^?]*\?>\s*)?<tt(?=[\s>])[\s\S]*<\/tt>\s*$/iu.test(
			content.trim(),
		)
	)
		return;
	const lines = parseLRC(content);
	if (
		lines.some((line) => !line.isBG && isVocalLine(line)) &&
		!isInstrumentalLyrics(lines)
	)
		return lines;
}

const amllIndexRow = z.object({
	metadata: z.array(z.tuple([z.string(), z.array(z.string())])),
	rawLyricFile: z.string().regex(/^[\w-][\w.,-]*\.ttml$/u),
});

function parseAmllIndex(input: string) {
	return normalizeLrcLayout(input)
		.split("\n")
		.flatMap((line, i) => {
			if (!line.trim()) return [];
			try {
				const { metadata, rawLyricFile } = amllIndexRow.parse(JSON.parse(line));
				const fields = new Map(metadata);
				const names = fields.get("musicName")?.filter((value) => value.trim());
				const artists = fields.get("artists")?.filter((value) => value.trim());
				if (!names?.length || !artists?.length) return [];
				return [
					{
						name: names[0],
						names,
						artists,
						rawLyricFile,
						author: fields.get("ttmlAuthorGithubLogin")?.[0],
					},
				];
			} catch (error) {
				throw new Error(`Invalid AMLL index row ${i + 1}`, { cause: error });
			}
		});
}

function parseTtmlBase(value: string, flag: string) {
	const error = `${flag} requires a valid HTTPS URL for the database root`;
	if (
		!/^https:\/\/[^/]/iu.test(value) ||
		/[\s\\?#]/u.test(value) ||
		!URL.canParse(value)
	)
		throw new Error(error);
	const url = new URL(value);
	if (url.username || url.password) throw new Error(error);
	return url.href.replace(/\/+$/u, "");
}

async function fetchTtmlBytes(
	base: string,
	path: string,
	fetcher: typeof fetch,
	provider: string,
	timeout: number,
) {
	const response = await fetcher(`${base}/${path}`, {
		redirect: "error",
		signal: AbortSignal.timeout(timeout),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`${provider} HTTP ${response.status}: ${path}`);
	}
	return Buffer.from(await response.arrayBuffer());
}

function decodeTtmlBytes(bytes: Uint8Array) {
	return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function fetchAmllText(
	base: string,
	path: string,
	fetcher: typeof fetch,
) {
	const timeout = path === amllIndexPath ? 60_000 : 15_000;
	return decodeTtmlBytes(
		await fetchTtmlBytes(base, path, fetcher, "AMLL TTML DB", timeout),
	);
}

async function readAmllIndex(
	{ outDir, amllDbDir, amllDbBase = defaultAmllDbBase }: DryRunOptions,
	read: typeof readLocalLrc,
	fetcher: typeof fetch,
) {
	if (amllDbDir !== undefined)
		return parseAmllIndex(await read(join(amllDbDir, amllIndexPath)));
	const path = join(
		outDir,
		amllDbBase === defaultAmllDbBase
			? "amll-db-index.jsonl"
			: `amll-db-index-${sha256(amllDbBase)}.jsonl`,
	);
	try {
		return parseAmllIndex(await read(path));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const content = await fetchAmllText(amllDbBase, amllIndexPath, fetcher);
	const index = parseAmllIndex(content);
	await writeOutput(path, content);
	return index;
}

async function readAmllLocalTtml(
	dbDir: string,
	file: string,
	read: typeof readLocalLrc,
) {
	// The index schema admits only plain TTML filenames. Check symlink targets too.
	const directory = await realpath(join(dbDir, "raw-lyrics"));
	const path = await realpath(join(directory, file));
	if (dirname(path) !== directory)
		throw new Error(`AMLL TTML file escapes the raw-lyrics directory: ${file}`);
	return read(path);
}

const lunabeatIndexSchema = z.object({
	schemaVersion: z.number().optional(),
	revision: z.string().optional(),
	songs: z.array(
		z.object({
			id: z.string().min(1),
			title: z.string().min(1),
			aliases: z.array(z.string()).optional(),
			artists: z.array(z.string()),
			path: z.string(),
			sha256: z
				.string()
				.regex(/^[a-f0-9]{64}$/iu)
				.optional(),
		}),
	),
});

async function readLunabeatIndex(
	outDir: string,
	base: string,
	read: typeof readLocalLrc,
	fetcher: typeof fetch,
) {
	const cache = join(outDir, `lunabeat-index-${sha256(base)}.json`);
	const parse = (text: string) => lunabeatIndexSchema.parse(JSON.parse(text));
	try {
		return parse(await read(cache));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const content = decodeTtmlBytes(
		await fetchTtmlBytes(base, lunabeatIndexPath, fetcher, "LunaBeat", 60_000),
	);
	const index = parse(content);
	await writeOutput(cache, content);
	return index;
}

async function readLunabeatTtml(
	base: string,
	{ file, expectedSha256 }: TtmlSource,
	fetcher: typeof fetch,
) {
	const invalidPath = () => new Error(`Invalid LunaBeat TTML path: ${file}`);
	let segments: string[];
	try {
		segments = file.split("/").map(decodeURIComponent);
	} catch {
		throw invalidPath();
	}
	if (
		!file.endsWith(".ttml") ||
		segments.some(
			(part) =>
				!part ||
				part !== part.trim() ||
				part === "." ||
				part === ".." ||
				/[/\\%?#:\p{Cc}]/u.test(part),
		)
	)
		throw invalidPath();
	const bytes = await fetchTtmlBytes(
		base,
		segments.map(encodeURIComponent).join("/"),
		fetcher,
		"LunaBeat",
		15_000,
	);
	if (
		expectedSha256 &&
		createHash("sha256").update(bytes).digest("hex") !==
			expectedSha256.toLowerCase()
	)
		throw new Error("LunaBeat TTML SHA-256 mismatch");
	return decodeTtmlBytes(bytes);
}

function splitAmllArtists(artist: string) {
	return artist
		.normalize("NFKC")
		.split(/\s*(?:[,、/&;]|\b(?:feat\.?|ft\.?|featuring)\s+)\s*/iu)
		.map(cleanArtist)
		.filter(Boolean);
}

function matchAmllSong(track: Song, names: string[], artists: string[]) {
	const target = splitTitle(track.name, true);
	if (!target.base) return;
	const titles = names.map((name) => splitTitle(name, true));
	const matchingTitles = titles.filter(({ base }) => base === target.base);
	if (!matchingTitles.length) return;

	const aliases = new Set(
		artists.flatMap((artist) => [
			cleanArtist(artist),
			...splitAmllArtists(artist),
		]),
	);
	aliases.delete("");
	const trackArtists = splitAmllArtists(track.artist);
	if (
		!aliases.has(cleanArtist(track.artist)) &&
		(!trackArtists.length ||
			!trackArtists.every((artist) => aliases.has(artist)))
	)
		return;

	// An unqualified alias must not hide a conflicting version in the same row.
	return {
		versionMatches:
			matchingTitles.some(({ version }) => version === target.version) &&
			titles.every(({ version }) => !version || version === target.version),
	};
}

function ttmlMetrics(lines: LyricLine[]): {
	vocalLines: number;
	wordSyncedLines: number;
	coverage: number;
	isDuet: boolean;
	isBG: boolean;
	translation: boolean;
	romanization: boolean;
	translationLines: number;
} {
	const primary = lines.filter((line) => !line.isBG);
	return {
		...vocalWordCoverage(primary),
		isDuet: lines.some(({ isDuet }) => isDuet),
		isBG: lines.some(({ isBG }) => isBG),
		translation: lines.some(({ translation }) => translation?.trim()),
		romanization: lines.some(({ romanization }) => romanization?.trim()),
		translationLines: primary.filter(({ translation }) => translation?.trim())
			.length,
	};
}

function chineseTranslationLines(lines: LyricLine[]) {
	// parseLRC prefers tagged Chinese translations but exposes only their text.
	return lines.filter(
		({ isBG, translation }) =>
			!isBG &&
			translation &&
			/\p{Script=Han}/u.test(translation) &&
			!/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
				translation,
			),
	).length;
}

type TtmlSource = {
	source: "local" | "amll-db" | "lunabeat";
	file: string;
	songId?: string;
	revision?: string;
	expectedSha256?: string;
	name?: string;
	names?: string[];
	artists?: string[];
	author?: string;
	versionMatches?: boolean;
};

type TtmlReportCandidate = TtmlSource &
	LyricsObject & {
		status: Exclude<Confidence, "not-found">;
		ttmlFile: string;
		metrics: ReturnType<typeof ttmlMetrics>;
		withTranslation: boolean;
		chineseTranslationLines: number;
		translationRetention: number;
		errors: string[];
		durationDelta?: number;
	};

function ttmlFeatureCount({
	romanization,
	isDuet,
	isBG,
}: TtmlReportCandidate["metrics"]) {
	return Number(romanization) + Number(isDuet) + Number(isBG);
}

function compareTtmlCandidates(
	a: Omit<TtmlReportCandidate, "ttmlFile">,
	b: Omit<TtmlReportCandidate, "ttmlFile">,
) {
	return (
		Number(b.status === "matched") - Number(a.status === "matched") ||
		Number(b.chineseTranslationLines > 0) -
			Number(a.chineseTranslationLines > 0) ||
		b.translationRetention - a.translationRetention ||
		ttmlFeatureCount(b.metrics) - ttmlFeatureCount(a.metrics) ||
		b.metrics.coverage - a.metrics.coverage ||
		b.file.localeCompare(a.file, "en", { numeric: true })
	);
}

async function dryRunTtmlUpgrade(
	manifest: MusicManifest,
	baselineSha256: string,
	options: DryRunOptions,
): Promise<DryRunResult<TtmlReportCandidate>> {
	const source = options.source ?? "all";
	const providers = (["local", "amll-db", "lunabeat"] as const).filter(
		(provider) => source === "all" || source === provider,
	);
	const read = options.readTtmlFile ?? readLocalLrc;
	const fetcher = options.fetchTtml ?? fetch;
	const { amllDbDir, amllDbBase = defaultAmllDbBase } = options;
	const lunabeatBase =
		options.lunabeatBase === undefined
			? defaultLunabeatBase
			: parseTtmlBase(options.lunabeatBase, "--lunabeat-base");
	const readAmllTtml = (file: string) =>
		amllDbDir === undefined
			? fetchAmllText(amllDbBase, `raw-lyrics/${file}`, fetcher)
			: readAmllLocalTtml(amllDbDir, file, read);
	const readers = {
		local: ({ file }: TtmlSource) => read(file),
		"amll-db": ({ file }: TtmlSource) => readAmllTtml(file),
		lunabeat: (details: TtmlSource) =>
			readLunabeatTtml(lunabeatBase, details, fetcher),
	};
	const localFiles =
		options.localDir && (source === "local" || source === "all")
			? await indexLocalFiles(resolve(options.localDir), "ttml")
			: undefined;
	const active = manifest.tracks.filter(({ removed }) => !removed);
	const stemCount = new Map<string, number>();
	for (const track of active) {
		for (const stem of localStems(track))
			stemCount.set(stem, (stemCount.get(stem) ?? 0) + 1);
	}
	const targets = active
		.filter(
			({ id, lrc }) =>
				lrc &&
				!isInstrumentalLyrics(parseLRC(lrc)) &&
				(!options.track || id === options.track),
		)
		.slice(0, options.limit);
	const tracks: TrackReport<TtmlReportCandidate>[] = [];
	const entries: z.infer<typeof approvedEntries> = [];
	await mkdir(join(options.outDir, "candidates"), { recursive: true });
	let index: ReturnType<typeof readAmllIndex> | undefined;
	let lunabeatIndex: ReturnType<typeof readLunabeatIndex> | undefined;
	let durationCache: Awaited<ReturnType<typeof openDurationCache>> | undefined;
	for (const track of targets) {
		const { id: trackId, name, artist, lrc: previousLrc } = track;
		if (!previousLrc) continue;
		let duration = [track.duration, track.durationSeconds].find(validDuration);
		const report: TrackReport<TtmlReportCandidate> & {
			selectedCandidate?: { source: TtmlSource["source"]; file: string };
			alternatives: {
				source: TtmlSource["source"];
				file: string;
				errors: string[];
			}[];
		} = {
			trackId,
			name,
			artist,
			duration,
			status: "not-found",
			suggestedAction: undefined,
			candidates: [],
			alternatives: [],
			errors: [],
		};
		tracks.push(report);
		entries.push({ trackId, action: "skip" });
		const { errors } = report;
		try {
			if (!trackIdPattern.test(trackId))
				throw new Error(`Invalid track ID: ${trackId}`);
			const localMatches = new Map<string, boolean>();
			for (const stem of localStems(track)) {
				for (const file of localFiles?.get(stem) ?? [])
					localMatches.set(
						file,
						localMatches.get(file) !== false && (stemCount.get(stem) ?? 0) > 1,
					);
			}
			const sources: Record<TtmlSource["source"], () => Promise<TtmlSource[]>> =
				{
					local: async () =>
						[...localMatches.keys()]
							.sort()
							.map((file) => ({ source: "local", file })),
					"amll-db": async () => {
						index ??= readAmllIndex(options, read, fetcher);
						return (await index).flatMap(({ rawLyricFile, ...song }) => {
							const match = matchAmllSong(track, song.names, song.artists);
							return match
								? [{ source: "amll-db", file: rawLyricFile, ...song, ...match }]
								: [];
						});
					},
					lunabeat: async () => {
						lunabeatIndex ??= readLunabeatIndex(
							options.outDir,
							lunabeatBase,
							read,
							fetcher,
						);
						const { songs, revision } = await lunabeatIndex;
						return songs.flatMap(
							({ id, title, aliases, artists, path, sha256 }) => {
								const names = [title, ...(aliases ?? [])];
								const match = matchAmllSong(track, names, artists);
								return match
									? [
											{
												source: "lunabeat",
												file: path,
												songId: id,
												revision,
												expectedSha256: sha256,
												name: title,
												names,
												artists,
												...match,
											},
										]
									: [];
							},
						);
					},
				};
			const readBase = async () => {
				const errors: string[] = [];
				let base: string | undefined;
				try {
					base = await readBaseLyrics(
						trackId,
						previousLrc,
						options.baseLyricsDir,
						{
							outDir: options.outDir,
							fetchMissing: amllDbDir === undefined || source === "lunabeat",
							fetcher,
						},
					);
				} catch (error) {
					errors.push(`Base LRC: ${String(error)}`);
				}
				const lines = base === undefined ? [] : parseLRC(base);
				if (!lines.some(isVocalLine) || isInstrumentalLyrics(lines))
					errors.push("Missing, invalid or instrumental base LRC");
				return { base, lines, errors };
			};
			let baseline: ReturnType<typeof readBase> | undefined;
			let durationProbed = false;
			const evaluate = async (details: TtmlSource) => {
				const content = normalizeLrcLayout(
					await readers[details.source](details),
				);
				const lines = parseNativeTtml(content);
				if (!lines) throw new Error("Invalid or instrumental candidate TTML");
				baseline ??= readBase();
				const { lines: baseLines, errors: baseErrors } = await baseline;
				const errors = [...baseErrors];
				const baseMetrics = ttmlMetrics(baseLines);
				const metrics = ttmlMetrics(lines);
				const baseChinese = chineseTranslationLines(baseLines);
				const chineseLines = chineseTranslationLines(lines);
				const translationRetention = baseChinese
					? Math.min(1, chineseLines / baseChinese)
					: chineseLines / Math.max(1, metrics.vocalLines);
				if (baseMetrics.translation && !metrics.translation)
					errors.push("TTML lacks translations present in the base lyrics");
				if (
					metrics.translationLines <
					Math.ceil(baseMetrics.translationLines * 0.95)
				)
					errors.push(
						`TTML preserves only ${metrics.translationLines}/${baseMetrics.translationLines} base translation lines (need at least 95%)`,
					);
				if (chineseLines < Math.ceil(baseChinese * 0.95))
					errors.push(
						`TTML preserves only ${chineseLines}/${baseChinese} base Chinese translation lines (need at least 95%)`,
					);
				if (metrics.coverage < minVocalWordCoverage)
					errors.push(
						`Insufficient TTML word coverage: ${metrics.wordSyncedLines}/${metrics.vocalLines} vocal lines`,
					);
				let durationDelta: number | undefined;
				if (details.source !== "local") {
					const provider = details.source === "amll-db" ? "AMLL" : "LunaBeat";
					if (!details.versionMatches)
						errors.push("TTML song version differs from the track");
					if (duration === undefined && !durationProbed) {
						durationProbed = true;
						durationCache ??= await openDurationCache(options);
						duration = await durationCache.resolve(track);
						report.duration = duration;
					}
					const body = /<body\b([^<>]*)>/iu.exec(content)?.[1] ?? "";
					const hasDocumentDuration = /(?:^|\s)dur\s*=/u.test(body);
					const documentDuration = ttmlTime(body, "dur") / 1000;
					if (duration !== undefined && validDuration(documentDuration))
						durationDelta = Math.abs(duration - documentDuration);
					const lastLine = lines.findLast(
						(line) => !line.isBG && isVocalLine(line),
					);
					if (duration === undefined)
						errors.push(`${provider} track duration is unconfirmed`);
					else if (
						hasDocumentDuration &&
						(!validDuration(documentDuration) ||
							documentDuration < duration * 0.5 ||
							documentDuration > duration + maxDurationTolerance)
					)
						errors.push(
							`${provider} body duration is outside the track duration bounds`,
						);
					if (
						!hasDocumentDuration &&
						(lastLine?.endTime === undefined ||
							lastLine.endTime <= lastLine.time)
					)
						errors.push(
							`${provider} TTML without body duration needs an explicit last vocal end`,
						);
					const baseLastVocalTime = baseLines.findLast(isVocalLine)?.time;
					const lastWord = lastLine?.words?.at(-1);
					const candidateLastVocalEnd =
						lastLine?.endTime ??
						(lastWord?.endMs === undefined
							? documentDuration
							: lastWord.endMs / 1000);
					if (
						baseLastVocalTime !== undefined &&
						Number.isFinite(candidateLastVocalEnd) &&
						Math.abs(candidateLastVocalEnd - baseLastVocalTime) > 15
					)
						errors.push(
							`${provider} last vocal end differs from the base LRC by more than 15 seconds`,
						);
				} else if (localMatches.get(details.file)) {
					errors.push("Local TTML filename matches multiple tracks");
				}
				const maxTimeline =
					duration === undefined ? undefined : duration + maxDurationTolerance;
				if (
					maxTimeline !== undefined &&
					lines.some(
						({ time, endTime, words }) =>
							Math.max(time, endTime ?? time) > maxTimeline ||
							words?.some(
								({ startMs, endMs }) =>
									Math.max(startMs, endMs ?? startMs) / 1000 > maxTimeline,
							),
					)
				)
					errors.push("TTML timeline exceeds the track duration tolerance");
				const object = buildLyricsObjectKey(trackId, content, ".ttml");
				try {
					checkNewLyricsKey(
						{ trackId, previousLrc, action: "upgrade-ttml" },
						object,
					);
				} catch (error) {
					errors.push(String(error));
				}
				const candidate: Omit<TtmlReportCandidate, "ttmlFile"> = {
					...details,
					...object,
					status: errors.length ? "review" : "matched",
					metrics,
					withTranslation: metrics.translation,
					chineseTranslationLines: chineseLines,
					translationRetention,
					errors,
					durationDelta,
				};
				return { candidate, content };
			};
			const evaluated: Awaited<ReturnType<typeof evaluate>>[] = [];
			let remaining = maxTtmlCandidates;
			for (const provider of providers) {
				try {
					const matches = (await sources[provider]()).slice(0, remaining);
					remaining -= matches.length;
					for (const details of matches) {
						try {
							evaluated.push(await evaluate(details));
						} catch (error) {
							report.alternatives.push({
								source: provider,
								file: details.file,
								errors: [String(error)],
							});
						}
					}
				} catch (error) {
					errors.push(`${provider}: ${String(error)}`);
				}
				if (
					!remaining ||
					evaluated.some(({ candidate }) => candidate.status === "matched")
				)
					break;
			}
			evaluated.sort((a, b) => compareTtmlCandidates(a.candidate, b.candidate));
			for (const [i, { candidate, content }] of evaluated.entries()) {
				const ttmlFile = `candidates/${trackId}${i ? `.${i + 1}` : ""}.ttml`;
				await writeOutput(join(options.outDir, ttmlFile), content);
				report.candidates.push({ ...candidate, ttmlFile });
			}
			const [primary, ...alternatives] = report.candidates;
			report.alternatives.unshift(
				...alternatives.map(({ source, file, errors }) => ({
					source,
					file,
					errors,
				})),
			);
			if (primary) {
				report.selectedCandidate = {
					source: primary.source,
					file: primary.file,
				};
				report.status = primary.status;
				errors.push(...primary.errors);
			} else {
				for (const { file, errors: failures } of report.alternatives)
					errors.push(...failures.map((error) => `${file}: ${error}`));
			}
			const base = (await baseline)?.base;
			if (primary?.status === "matched" && base !== undefined)
				entries[entries.length - 1] = {
					trackId,
					action: "upgrade-ttml",
					ttmlFile: primary.ttmlFile,
					previousLrc,
					previousSha256: sha256(base),
					candidateSha256: primary.sha256,
				};
		} catch (error) {
			errors.push(String(error));
		}
		if (errors.length && report.status !== "matched") report.status = "review";
	}
	await durationCache?.save();
	const summary = {
		total: tracks.length,
		matched: tracks.filter(({ status }) => status === "matched").length,
		review: tracks.filter(({ status }) => status === "review").length,
		instrumentalSuggested: 0,
		notFound: tracks.filter(({ status }) => status === "not-found").length,
		withTranslation: tracks.filter(({ candidates }) =>
			candidates.some(({ withTranslation }) => withTranslation),
		).length,
	};
	const reportPath = join(options.outDir, "report.json");
	const draftPath = join(options.outDir, "approved.draft.json");
	await writeJson(reportPath, {
		baselineSha256,
		target: "ttml",
		summary,
		tracks,
	});
	await writeJson(draftPath, { baselineSha256, entries });
	return { reportPath, draftPath, summary, tracks };
}

export function dryRun(
	manifest: MusicManifest,
	baselineSha256: string,
	options: DryRunOptions & { target: "ttml" },
): Promise<DryRunResult<TtmlReportCandidate>>;
export function dryRun(
	manifest: MusicManifest,
	baselineSha256: string,
	options: DryRunOptions & { target?: "words" },
): Promise<DryRunResult>;
export function dryRun(
	manifest: MusicManifest,
	baselineSha256: string,
	options: DryRunOptions,
): Promise<DryRunResult | DryRunResult<TtmlReportCandidate>>;
export async function dryRun(
	manifest: MusicManifest,
	baselineSha256: string,
	options: DryRunOptions,
): Promise<DryRunResult | DryRunResult<TtmlReportCandidate>> {
	if (
		options.track &&
		!manifest.tracks.some((track) => track.id === options.track)
	) {
		throw new Error(`Unknown track ID: ${options.track}`);
	}
	if (options.source === "kugou" && options.target !== "words")
		throw new Error("--source kugou requires --target words");
	if (options.lunabeatBase !== undefined && options.target !== "ttml")
		throw new Error("--lunabeat-base requires --dry-run --target ttml");
	if (options.target === "ttml") {
		if (options.source === "netease" || options.source === "lrclib")
			throw new Error(
				"--target ttml supports --source local, amll-db, lunabeat or all",
			);
		return dryRunTtmlUpgrade(manifest, baselineSha256, options);
	}
	if (options.source === "amll-db" || options.source === "lunabeat")
		throw new Error(`--source ${options.source} requires --target ttml`);
	if (options.target === "words")
		return dryRunWordUpgrade(manifest, baselineSha256, options);
	const source = options.source ?? "all";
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
		source === "all" || source === "netease"
			? createNeteaseClient(false, options.waitForNetease)
			: undefined;
	const searchLrclib =
		source === "all" || source === "lrclib" ? createLrclibSearch() : undefined;
	const durationCache = await openDurationCache(options);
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
			source === "all" || source === "local",
		);
		const duration = await durationCache.resolve(track, audioDuration);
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
	await durationCache.save();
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

type LyricsUpload = NonNullable<Backfill["upload"]>;

function lyricsMime(extension: string) {
	return extension.toLowerCase() === ".ttml"
		? "application/ttml+xml"
		: "text/plain";
}

export async function putLyricsObject(
	bucket: string,
	upload: LyricsUpload,
	run: (command: string, args: string[]) => Promise<unknown> = promisify(
		execFile,
	),
): Promise<void> {
	const wrangler = fileURLToPath(
		new URL("bin/wrangler.js", import.meta.resolve("wrangler/package.json")),
	);
	const extension = extname(upload.key);
	const temp = join(tmpdir(), `music-lyrics-${randomUUID()}${extension}`);
	try {
		await writeFile(temp, upload.content, { encoding: "utf8", flag: "wx" });
		for (let attempt = 1; ; attempt++) {
			try {
				await run(process.execPath, [
					wrangler,
					"r2",
					"object",
					"put",
					`${bucket}/${upload.key}`,
					"--file",
					temp,
					"--content-type",
					`${lyricsMime(extension)}; charset=utf-8`,
					"--cache-control",
					"public, max-age=31536000, immutable",
					"--remote",
				]);
				break;
			} catch (error) {
				if (attempt >= 3) throw error;
				await delay(2000 * attempt);
			}
		}
	} finally {
		await rm(temp, { force: true });
	}
}

export async function verifyUploadedLyrics(
	url: string,
	expectedSha256: string,
	fetcher: typeof fetch = fetch,
): Promise<void> {
	const mime = lyricsMime(extname(new URL(url).pathname));
	const response = await fetcher(url, {
		method: "GET",
		redirect: "error",
		signal: AbortSignal.timeout(8000),
	});
	if (response.status !== 200) {
		await response.body?.cancel();
		throw new Error(
			`Public lyrics verification failed for ${url}: HTTP ${response.status}`,
		);
	}
	if (!response.headers.get("content-type")?.toLowerCase().startsWith(mime)) {
		await response.body?.cancel();
		throw new Error(
			`Public lyrics verification failed for ${url}: expected ${mime}`,
		);
	}
	const body = new Uint8Array(await response.arrayBuffer());
	if (createHash("sha256").update(body).digest("hex") !== expectedSha256)
		throw new Error(
			`Public lyrics verification failed for ${url}: SHA-256 mismatch`,
		);
}

export async function uploadBackfill(
	updates: Backfill[],
	bucket: string,
	publicBase: string,
	{
		putObject = putLyricsObject,
		verifyPublicUrl = verifyUploadedLyrics,
	}: {
		putObject?: typeof putLyricsObject;
		verifyPublicUrl?: typeof verifyUploadedLyrics;
	} = {},
): Promise<void> {
	if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket))
		throw new Error("Invalid R2 bucket name");
	const root = publicBase.replace(/\/+$/u, "");
	const pending = updates.values();
	let failed = false;
	async function uploadWorker() {
		try {
			while (!failed) {
				const { value, done } = pending.next();
				if (done) return;
				const { upload } = value;
				if (!upload) continue;
				await putObject(bucket, upload);
				// A GET before the PUT completes could cache a 404 at the CDN.
				await verifyPublicUrl(`${root}/${upload.key}`, sha256(upload.content));
			}
		} catch (error) {
			failed = true;
			throw error;
		}
	}
	const results = await Promise.allSettled(
		Array.from({ length: Math.min(4, updates.length) }, uploadWorker),
	);
	const failure = results.find(
		(result): result is PromiseRejectedResult => result.status === "rejected",
	);
	if (failure) throw failure.reason;
}

export async function runLyricsCli(
	args: string[],
	{
		path = manifestPath,
		upload = uploadBackfill,
		fetchKugou,
	}: {
		path?: string;
		upload?: typeof uploadBackfill;
		fetchKugou?: typeof fetch;
	} = {},
): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			scan: { type: "boolean" },
			"dry-run": { type: "boolean" },
			validate: { type: "boolean" },
			apply: { type: "boolean" },
			"local-dir": { type: "string" },
			"base-lyrics-dir": { type: "string" },
			"amll-db-dir": { type: "string" },
			"amll-db-base": { type: "string" },
			"lunabeat-base": { type: "string" },
			target: { type: "string" },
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
	const amllDbDir = values["amll-db-dir"];
	const amllBaseValue = values["amll-db-base"];
	if (amllDbDir !== undefined || amllBaseValue !== undefined) {
		if (mode !== "dry-run" || values.target !== "ttml")
			throw new Error(
				"--amll-db-dir and --amll-db-base require --dry-run --target ttml",
			);
		if (amllDbDir !== undefined && amllBaseValue !== undefined)
			throw new Error(
				"--amll-db-dir and --amll-db-base are mutually exclusive",
			);
		if (amllDbDir !== undefined && !amllDbDir.trim())
			throw new Error("--amll-db-dir requires a directory");
	}
	const amllDbBase =
		amllBaseValue === undefined
			? undefined
			: parseTtmlBase(amllBaseValue, "--amll-db-base");
	const lunabeatBase = values["lunabeat-base"];
	if (
		lunabeatBase !== undefined &&
		(mode !== "dry-run" || values.target !== "ttml")
	)
		throw new Error("--lunabeat-base requires --dry-run --target ttml");
	if (lunabeatBase !== undefined)
		parseTtmlBase(lunabeatBase, "--lunabeat-base");
	const flags: Record<(typeof modes)[number], string[]> = {
		scan: [],
		"dry-run": [
			"local-dir",
			"base-lyrics-dir",
			"amll-db-dir",
			"amll-db-base",
			"lunabeat-base",
			"target",
			"source",
			"limit",
			"track",
			"out-dir",
			"no-probe-duration",
		],
		validate: ["approved", "base-lyrics-dir", "upload-r2", "public-base"],
		apply: [
			"approved",
			"base-lyrics-dir",
			"upload-r2",
			"bucket",
			"public-base",
		],
	};
	for (const flag of Object.keys(values)) {
		if (flag !== mode && !flags[mode].includes(flag))
			throw new Error(`Unexpected option for --${mode}: --${flag}`);
	}
	const original = await readFile(path, "utf8");
	const input: unknown = JSON.parse(original);
	const manifest = musicManifestSchema.parse(input);
	if (mode === "scan") {
		console.log(
			JSON.stringify(
				scanMusicManifest(manifest, { includeWordSynced: true }),
				null,
				"\t",
			),
		);
		return;
	}
	if (mode === "dry-run") {
		const target = z.enum(["words", "ttml"]).optional().parse(values.target);
		const source = lyricSources.parse(
			values.source ?? (target === "words" ? "local" : "all"),
		);
		if (!target && values["base-lyrics-dir"])
			throw new Error(
				"--base-lyrics-dir requires --target words or ttml in dry runs",
			);
		const limit = values.limit === undefined ? undefined : Number(values.limit);
		if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
			throw new Error("--limit must be a positive integer");
		const { reportPath, draftPath, summary } = await dryRun(
			manifest,
			sha256(JSON.stringify(input)),
			{
				source,
				target,
				fetchKugou,
				baseLyricsDir: values["base-lyrics-dir"],
				amllDbDir,
				amllDbBase,
				lunabeatBase,
				probeDuration: !values["no-probe-duration"],
				limit,
				localDir: values["local-dir"],
				track: values.track,
				outDir: resolve(
					values["out-dir"] ?? `.tmp/music-lyrics-${target ?? "sync"}`,
				),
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
	const baseFiles = new Map<string, string>();
	for (const entry of Array.isArray(plan) ? plan : plan.entries) {
		const file =
			entry.action === "upgrade-ttml"
				? entry.ttmlFile
				: entry.action === "lrc" || entry.action === "upgrade-lrc"
					? entry.lrcFile
					: undefined;
		if (file && !files.has(file)) {
			files.set(file, await readLocalLrc(resolve(dirname(approvedPath), file)));
		}
		if (entry.action === "upgrade-lrc" || entry.action === "upgrade-ttml") {
			const base = await readBaseLyrics(
				entry.trackId,
				entry.previousLrc,
				values["base-lyrics-dir"],
				{ outDir: dirname(approvedPath) },
			);
			if (base !== undefined) baseFiles.set(entry.trackId, base);
		}
	}
	const updates = validateApprovedPlan(input, plan, {
		readLrc: (file) => files.get(file),
		readBaseLrc: (trackId) => baseFiles.get(trackId),
		uploadR2: values["upload-r2"],
		publicBase: values["public-base"],
	});
	const next = applyApprovedBackfill(input as MusicManifest, updates);
	if (mode === "validate") {
		const label = updates.some(({ upgrade }) => upgrade)
			? "updates"
			: "backfills";
		console.log(`Validated ${updates.length} lyrics ${label}`);
		return;
	}
	const missingUpload = updates.find(
		({ upgrade, upload }) => upgrade && !upload,
	);
	if (missingUpload)
		throw new Error(
			missingUpload.upgrade?.entry.action === "upgrade-ttml"
				? "Applying a TTML upgrade requires --upload-r2"
				: "Applying a word upgrade requires --upload-r2",
		);
	const changed = updates.filter(
		({ trackId, lrc }) =>
			manifest.tracks.find(({ id }) => id === trackId)?.lrc !== lrc,
	);
	if (!changed.length) {
		console.log("No lyrics changes to apply");
		return;
	}
	const checkBaseline = async () => {
		if ((await readFile(path, "utf8")) !== original)
			throw new Error("Music manifest changed during backfill");
	};
	await checkBaseline();
	if (changed.some(({ upload }) => upload))
		await upload(
			changed,
			values.bucket ?? defaultBucket,
			values["public-base"] ?? defaultPublicBase,
		);
	const json = JSON.stringify(next, null, "\t").replace(
		/("(?:dominant|secondary|accent|neutral)": )\[\n\t+([-\d.]+),\n\t+([-\d.]+),\n\t+([-\d.]+)\n\t+\]/gu,
		"$1[$2, $3, $4]",
	);
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, `${json}\n`, { encoding: "utf8", flag: "wx" });
		await checkBaseline();
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true });
	}
	console.log(`Applied ${changed.length} lyrics backfills`);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	runLyricsCli(process.argv.slice(2)).catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
