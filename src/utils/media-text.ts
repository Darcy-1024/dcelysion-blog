import type { LyricLine as AmllLyricLine } from "@applemusic-like-lyrics/core";

export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
	const min = Math.floor(seconds / 60);
	const sec = Math.floor(seconds % 60);
	return `${min}:${sec < 10 ? "0" : ""}${sec}`;
}

export interface LyricWord {
	text: string;
	startMs: number;
	endMs?: number;
}

export interface LyricLine {
	time: number;
	endTime?: number;
	text: string;
	translation?: string;
	romanization?: string;
	words?: readonly LyricWord[];
	isBG?: boolean;
	isDuet?: boolean;
}

function timestampMs(minutes: string, seconds: string, fraction = "") {
	return (
		Number(minutes) * 60_000 +
		Number(seconds) * 1_000 +
		Number(fraction.padEnd(3, "0"))
	);
}

function parseWordTags(raw: string, offsetMs: number) {
	const tags = [...raw.matchAll(/<[+-]?\d+:[^<>]*>/g)];
	const times = tags.map(([tag]) => {
		const match = /^<(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?>$/.exec(tag);
		return match && Number(match[2]) < 60
			? timestampMs(match[1], match[2], match[3])
			: undefined;
	});
	// Keep text markup such as <Love> and malformed timestamps as literal text.
	const text = raw.replace(/<(\d{1,3}):([0-5]\d)(?:\.\d{1,3})?>/g, "").trim();
	const first = tags[0];
	if (
		!first ||
		raw.slice(0, first.index).trim() ||
		times.some(
			(time, index) => time === undefined || time < (times[index - 1] ?? 0),
		)
	)
		return { text };
	const words: LyricWord[] = [];
	for (const [index, tag] of tags.entries()) {
		const next = tags[index + 1];
		const segment = raw.slice(tag.index + tag[0].length, next?.index);
		if (!segment) continue;
		const start = times[index];
		if (start === undefined) return { text };
		const end = times[index + 1];
		if (end === start) return { text };
		const word: LyricWord = {
			text: segment,
			startMs: Math.max(0, start - offsetMs),
		};
		if (end !== undefined) word.endMs = Math.max(0, end - offsetMs);
		words.push(word);
	}
	while (words.length && !words[0].text.trim()) words.shift();
	while (words.length && !words.at(-1)?.text.trim()) words.pop();
	if (words.filter((word) => word.text.trim()).length < 2) return { text };
	words[0].text = words[0].text.trimStart();
	const last = words[words.length - 1];
	last.text = last.text.trimEnd();
	return { text, words };
}

function decodeXmlEntities(input: string): string {
	return input
		.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (entity, hex, dec) => {
			const cp = Number.parseInt(hex ?? dec, hex === undefined ? 10 : 16);
			return cp >= 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
				? String.fromCodePoint(cp)
				: entity;
		})
		.replace(/&apos;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&gt;/g, ">")
		.replace(/&lt;/g, "<")
		.replace(/&amp;/g, "&");
}

function parseTtmlTimestampMs(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	const msMatch = /^(\d+(?:\.\d+)?)ms$/i.exec(trimmed);
	if (msMatch) return Math.round(Number(msMatch[1]));
	const sMatch = /^(\d+(?:\.\d+)?)s$/i.exec(trimmed);
	if (sMatch) return Math.round(Number(sMatch[1]) * 1000);
	const parts = trimmed.split(":");
	if (parts.length === 1 && /^\d+(?:\.\d+)?$/.test(trimmed)) {
		return Math.round(Number(trimmed) * 1000);
	}
	if (parts.length === 2 || parts.length === 3) {
		const nums = parts.map(Number);
		if (nums.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
		if (parts.length === 2) {
			return Math.round((nums[0] * 60 + nums[1]) * 1000);
		}
		return Math.round((nums[0] * 3600 + nums[1] * 60 + nums[2]) * 1000);
	}
	return undefined;
}

function readXmlAttr(attrs: string, name: string): string | undefined {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(
		`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
		"i",
	).exec(attrs);
	return match ? decodeXmlEntities(match[1] ?? match[2] ?? "") : undefined;
}

function readXmlLang(attrs: string): string | undefined {
	return readXmlAttr(attrs, "xml:lang") ?? readXmlAttr(attrs, "lang");
}

function readTtmlText(fragment: string): string {
	return decodeXmlEntities(fragment.replace(/<[^>]+>/g, "")).trim();
}

interface TtmlSupplement {
	text: string;
	lang?: string;
}

function selectTtmlTranslation(
	entries: readonly TtmlSupplement[],
): string | undefined {
	return (
		entries.find(({ text, lang }) => text && /^zh(?:-|$)/i.test(lang ?? ""))
			?.text ?? entries.find(({ text }) => text)?.text
	);
}

function readTtmlMetadata(
	metadata: string,
	kind: "translation" | "transliteration",
) {
	const section =
		new RegExp(`<${kind}s\\b[^>]*>([\\s\\S]*?)<\\/${kind}s>`, "i").exec(
			metadata,
		)?.[1] ?? "";
	const entryRe = new RegExp(
		`<${kind}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${kind}>)`,
		"gi",
	);
	const byKey = new Map<string, TtmlSupplement[]>();
	for (const [, attrs, inner = ""] of section.matchAll(entryRe)) {
		const lang = readXmlLang(attrs);
		for (const [, textAttrs, fragment = ""] of inner.matchAll(
			/<text\b([^>]*?)(?:\/>|>([\s\S]*?)<\/text>)/gi,
		)) {
			const key = readXmlAttr(textAttrs, "for");
			const text = readTtmlText(fragment);
			if (!key || !text) continue;
			const entries = byKey.get(key) ?? [];
			entries.push({ text, lang: readXmlLang(textAttrs) ?? lang });
			byKey.set(key, entries);
		}
	}
	return byKey;
}

function escapeXmlText(input: string): string {
	return input
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function normalizeTtmlRuby(input: string): string {
	const withoutHtmlRuby = input
		.replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, "")
		.replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, "");
	if (!/tts:ruby\s*=/i.test(withoutHtmlRuby)) return withoutHtmlRuby;

	const tagRe = /<(\/?)span\b([^>]*)>/gi;
	let result = "";
	let cursor = 0;
	let depth = 0;
	let innerStart = 0;

	for (const match of withoutHtmlRuby.matchAll(tagRe)) {
		const index = match.index ?? 0;
		const isClose = match[1] === "/";
		const attrs = match[2] ?? "";
		const tagEnd = index + match[0].length;
		if (!isClose) {
			const rubyRole = readXmlAttr(attrs, "tts:ruby");
			const selfClosing = attrs.trimEnd().endsWith("/");
			if (depth === 0 && rubyRole === "container") {
				result += withoutHtmlRuby.slice(cursor, index);
				if (selfClosing) {
					cursor = tagEnd;
					continue;
				}
				depth = 1;
				innerStart = tagEnd;
			} else if (depth > 0 && !selfClosing) {
				depth += 1;
			}
		} else if (depth > 0) {
			depth -= 1;
			if (depth === 0) {
				const inner = withoutHtmlRuby.slice(innerStart, index);
				let baseText = "";
				for (const baseMatch of inner.matchAll(
					/<span\b([^>]*)>([\s\S]*?)<\/span>/gi,
				)) {
					if (readXmlAttr(baseMatch[1] ?? "", "tts:ruby") === "base") {
						baseText += decodeXmlEntities(
							(baseMatch[2] ?? "").replace(/<[^>]+>/g, ""),
						);
					}
				}
				let minBegin: number | undefined;
				let maxEnd: number | undefined;
				for (const spanMatch of inner.matchAll(/<span\b([^>]*)>/gi)) {
					const spanAttrs = spanMatch[1] ?? "";
					const b = parseTtmlTimestampMs(readXmlAttr(spanAttrs, "begin"));
					const e = parseTtmlTimestampMs(readXmlAttr(spanAttrs, "end"));
					if (b !== undefined && (minBegin === undefined || b < minBegin))
						minBegin = b;
					if (e !== undefined && (maxEnd === undefined || e > maxEnd))
						maxEnd = e;
				}
				if (baseText) {
					const escaped = escapeXmlText(baseText);
					if (minBegin !== undefined) {
						const endAttr =
							maxEnd !== undefined && maxEnd >= minBegin
								? ` end="${maxEnd}ms"`
								: "";
						result += `<span begin="${minBegin}ms"${endAttr}>${escaped}</span>`;
					} else {
						result += escaped;
					}
				}
				cursor = tagEnd;
			}
		}
	}
	if (depth === 0) result += withoutHtmlRuby.slice(cursor);
	else return withoutHtmlRuby;
	return result;
}

function parseTtmlWordSpans(
	rawFragment: string,
	lineEndMs?: number,
	minWords = 2,
): {
	text: string;
	words?: LyricWord[];
} {
	const fragment = normalizeTtmlRuby(rawFragment);
	const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
	const words: LyricWord[] = [];
	let plain = "";
	let leadingText = "";
	let lastIndex = 0;

	function appendUntimed(text: string) {
		plain += text;
		const previous = words.at(-1);
		if (previous) previous.text += text;
		else leadingText += text;
	}

	for (const match of fragment.matchAll(spanRe)) {
		const index = match.index ?? 0;
		const between = decodeXmlEntities(
			fragment.slice(lastIndex, index).replace(/<[^>]+>/g, ""),
		);
		appendUntimed(between);
		lastIndex = index + match[0].length;
		const attrs = match[1] ?? "";
		const role = readXmlAttr(attrs, "ttm:role") ?? readXmlAttr(attrs, "role");
		if (role === "x-translation" || role === "x-roman" || role === "x-bg") {
			continue;
		}
		const content = decodeXmlEntities(match[2].replace(/<[^>]+>/g, ""));
		const startMs = parseTtmlTimestampMs(readXmlAttr(attrs, "begin"));
		const endMs = parseTtmlTimestampMs(readXmlAttr(attrs, "end"));
		if (startMs !== undefined && content.trim()) {
			plain += content;
			const word: LyricWord = { text: leadingText + content, startMs };
			leadingText = "";
			if (endMs !== undefined && endMs >= startMs) word.endMs = endMs;
			words.push(word);
		} else {
			appendUntimed(content);
		}
	}
	appendUntimed(
		decodeXmlEntities(fragment.slice(lastIndex).replace(/<[^>]+>/g, "")),
	);
	const text = plain.replace(/\s+/g, " ").trim();
	if (words.length >= minWords) {
		for (const [index, word] of words.entries()) {
			const next = words[index + 1];
			if (word.endMs !== undefined || !next) continue;
			if (next.startMs > word.startMs) word.endMs = next.startMs;
			else if (lineEndMs !== undefined && lineEndMs > word.startMs)
				word.endMs = lineEndMs;
			else return { text };
		}
		words[0].text = words[0].text.trimStart();
		const last = words[words.length - 1];
		last.text = last.text.trimEnd();
		return { text, words };
	}
	return { text };
}

function extractBalancedRoleSpans(
	input: string,
	targetRole: string,
): { rest: string; matches: Array<{ attrs: string; inner: string }> } {
	const tagRe = /<(\/?)span\b([^>]*)>/gi;
	const matches: Array<{ attrs: string; inner: string }> = [];
	let rest = "";
	let cursor = 0;
	let captureDepth = 0;
	let captureStart = 0;
	let captureAttrs = "";
	let innerStart = 0;

	for (const match of input.matchAll(tagRe)) {
		const index = match.index ?? 0;
		const isClose = match[1] === "/";
		const attrs = match[2] ?? "";
		const tagEnd = index + match[0].length;
		if (!isClose) {
			const role = readXmlAttr(attrs, "ttm:role") ?? readXmlAttr(attrs, "role");
			const selfClosing = attrs.trimEnd().endsWith("/");
			if (captureDepth === 0 && role === targetRole) {
				rest += input.slice(cursor, index);
				if (selfClosing) {
					cursor = tagEnd;
					continue;
				}
				captureDepth = 1;
				captureStart = index;
				captureAttrs = attrs;
				innerStart = tagEnd;
			} else if (captureDepth > 0 && !selfClosing) {
				captureDepth += 1;
			}
		} else if (captureDepth > 0) {
			captureDepth -= 1;
			if (captureDepth === 0) {
				matches.push({
					attrs: captureAttrs,
					inner: input.slice(innerStart, index),
				});
				cursor = tagEnd;
			}
		}
	}
	if (captureDepth > 0) {
		rest += input.slice(captureStart);
	} else {
		rest += input.slice(cursor);
	}
	return { rest, matches };
}

function parseTTML(source: string): LyricLine[] {
	const lines: LyricLine[] = [];
	let primaryAgent: string | undefined;
	const metadata =
		/<iTunesMetadata\b[^>]*>([\s\S]*?)<\/iTunesMetadata>/i.exec(source)?.[1] ??
		"";
	const translations = readTtmlMetadata(metadata, "translation");
	const transliterations = readTtmlMetadata(metadata, "transliteration");
	const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
	for (const match of source.matchAll(pRe)) {
		const attrs = match[1] ?? "";
		const startMs = parseTtmlTimestampMs(readXmlAttr(attrs, "begin"));
		const endMs = parseTtmlTimestampMs(readXmlAttr(attrs, "end"));
		if (startMs === undefined) continue;

		const agent =
			readXmlAttr(attrs, "ttm:agent") ?? readXmlAttr(attrs, "agent");
		if (agent && !primaryAgent) primaryAgent = agent;
		const isDuet = Boolean(agent && primaryAgent && agent !== primaryAgent);

		const bgExtracted = extractBalancedRoleSpans(match[2] ?? "", "x-bg");
		const bgLines: LyricLine[] = [];
		for (const bg of bgExtracted.matches) {
			const bgTrans = extractBalancedRoleSpans(bg.inner, "x-translation");
			const bgRom = extractBalancedRoleSpans(bgTrans.rest, "x-roman");
			const bgTranslation = selectTtmlTranslation(
				bgTrans.matches.map(({ attrs, inner }) => ({
					text: readTtmlText(inner),
					lang: readXmlLang(attrs),
				})),
			);
			const bgRoman = bgRom.matches
				.map(({ inner }) => readTtmlText(inner))
				.find(Boolean);
			const bgEndAttr = parseTtmlTimestampMs(readXmlAttr(bg.attrs, "end"));
			const parsedBg = parseTtmlWordSpans(bgRom.rest, bgEndAttr ?? endMs, 1);
			if (!parsedBg.text) continue;
			const bgStart =
				parseTtmlTimestampMs(readXmlAttr(bg.attrs, "begin")) ??
				parsedBg.words?.[0]?.startMs ??
				startMs;
			const bgEnd = bgEndAttr ?? parsedBg.words?.at(-1)?.endMs ?? endMs;
			const bgLine: LyricLine = {
				time: bgStart / 1000,
				text: parsedBg.text,
				isBG: true,
			};
			if (bgEnd !== undefined && bgEnd >= bgStart)
				bgLine.endTime = bgEnd / 1000;
			if (parsedBg.words) bgLine.words = parsedBg.words;
			if (bgTranslation) bgLine.translation = bgTranslation;
			if (bgRoman) bgLine.romanization = bgRoman;
			if (isDuet) bgLine.isDuet = true;
			bgLines.push(bgLine);
		}

		const transExtracted = extractBalancedRoleSpans(
			bgExtracted.rest,
			"x-translation",
		);
		const romanExtracted = extractBalancedRoleSpans(
			transExtracted.rest,
			"x-roman",
		);
		const key = readXmlAttr(attrs, "itunes:key");
		const translation =
			selectTtmlTranslation(
				transExtracted.matches.map(({ attrs, inner }) => ({
					text: readTtmlText(inner),
					lang: readXmlLang(attrs),
				})),
			) ??
			(key ? selectTtmlTranslation(translations.get(key) ?? []) : undefined);
		const romanization =
			romanExtracted.matches
				.map(({ inner }) => readTtmlText(inner))
				.find(Boolean) ??
			(key ? transliterations.get(key)?.[0]?.text : undefined);

		const parsed = parseTtmlWordSpans(romanExtracted.rest, endMs);
		if (parsed.text) {
			const line: LyricLine = {
				time: startMs / 1000,
				text: parsed.text,
			};
			if (endMs !== undefined && endMs >= startMs) line.endTime = endMs / 1000;
			if (parsed.words) line.words = parsed.words;
			if (translation) line.translation = translation;
			if (romanization) line.romanization = romanization;
			if (isDuet) line.isDuet = true;
			lines.push(line);
		}
		lines.push(...bgLines);
	}
	return lines.sort((a, b) => a.time - b.time);
}

function parseYRC(source: string): LyricLine[] {
	const lines: LyricLine[] = [];
	const lineRe = /^\[(\d+),(\d+)\](.*)$/;
	const wordRe = /\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)/g;
	for (const rawLine of source.split("\n")) {
		const trimmed = rawLine.trim();
		const match = lineRe.exec(trimmed);
		if (!match) continue;
		const startMs = Number(match[1]);
		const durationMs = Number(match[2]);
		const body = match[3] ?? "";
		const words: LyricWord[] = [];
		let text = "";
		for (const wordMatch of body.matchAll(wordRe)) {
			const wStart = Number(wordMatch[1]);
			const wDur = Number(wordMatch[2]);
			const wText = wordMatch[3] ?? "";
			if (!wText) continue;
			text += wText;
			words.push({
				text: wText,
				startMs: wStart,
				endMs: wStart + Math.max(0, wDur),
			});
		}
		const cleanText = text.trim();
		if (!cleanText) continue;
		const line: LyricLine = {
			time: startMs / 1000,
			endTime: (startMs + Math.max(0, durationMs)) / 1000,
			text: cleanText,
		};
		if (words.filter((word) => word.text.trim()).length >= 2) {
			words[0].text = words[0].text.trimStart();
			const last = words[words.length - 1];
			last.text = last.text.trimEnd();
			line.words = words;
		}
		lines.push(line);
	}
	return lines.sort((a, b) => a.time - b.time);
}

function isLikelyRomanization(text: string): boolean {
	return (
		/[a-zA-Z]/.test(text) &&
		!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
			text,
		)
	);
}

export function parseLRC(lrc: string): LyricLine[] {
	const source = lrc
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.trim();
	if (/^<(?:!doctype\b|html\b|head\b|body\b|!--)/i.test(source)) return [];
	if (/^(?:<\?xml\b[\s\S]*?)?<tt\b/i.test(source) && /<\/tt>/i.test(source)) {
		return parseTTML(source);
	}
	if (/^\[\d+,\d+\]\(\d+,\d+,\d+\)/m.test(source)) {
		const yrcLines = parseYRC(source);
		if (yrcLines.length) return yrcLines;
	}

	const offsets = source.matchAll(/^\s*\[offset:([+-]?\d+)\][ \t]*$/gim);
	let offsetMs = 0;
	for (const [, value] of offsets) {
		const offset = Number(value);
		if (Number.isSafeInteger(offset)) offsetMs = offset;
	}

	const linesByTime = new Map<number, ReturnType<typeof parseWordTags>[]>();
	for (const line of source.split("\n")) {
		const content = line.trimStart();
		const tagged = content.match(/^(?:\[\d+:[^\]]*\][ \t]*)+/);
		if (!tagged) continue;
		const { text, words } = parseWordTags(
			content.slice(tagged[0].length),
			offsetMs,
		);
		if (text && /^[\uFFFD\s]+$/.test(text)) continue;

		const timestamps = new Set<number>();
		for (const [, minutes, seconds, fraction = ""] of tagged[0].matchAll(
			/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g,
		)) {
			if (Number(seconds) >= 60) continue;
			timestamps.add(timestampMs(minutes, seconds, fraction));
		}
		for (const rawMs of timestamps) {
			const variants = linesByTime.get(rawMs) ?? [];
			variants.push(
				words && timestamps.size === 1 ? { text, words } : { text },
			);
			linesByTime.set(rawMs, variants);
		}
	}

	const lines = [...linesByTime.entries()]
		.sort(([a], [b]) => a - b)
		.map(([rawMs, variants]) => {
			const enhanced = variants.find(({ words }) => words);
			const primary =
				enhanced ?? variants.find(({ text }) => text) ?? variants[0];
			const line: LyricLine = {
				time: Math.max(0, rawMs - offsetMs) / 1_000,
				...primary,
			};
			const extras = variants.filter(
				({ text, words }) =>
					text && text !== primary.text && (!enhanced || !words),
			);
			const [first, second] = extras;
			if (first) {
				line.translation = first.text;
				if (second) {
					const firstIsRoman = isLikelyRomanization(first.text);
					const secondIsRoman = isLikelyRomanization(second.text);
					if (firstIsRoman !== secondIsRoman) {
						line.romanization = firstIsRoman ? first.text : second.text;
						line.translation = firstIsRoman ? second.text : first.text;
					}
				}
			}
			return line;
		});
	return lines.some(({ text }) => text) ? lines : [];
}

type WordProgress =
	| { state: "upcoming"; index: -1 }
	| { state: "active"; index: number; progress?: number }
	| { state: "pause" | "complete"; index: number; progress: 1 };

// Words before index are complete, and words after index are upcoming.
export function wordProgressAt(
	words: readonly LyricWord[],
	timeMs: number,
): WordProgress {
	const index = timelineIndexAt(words.length, (i) => words[i].startMs, timeMs);
	if (index < 0) return { state: "upcoming", index: -1 };
	const { startMs, endMs } = words[index];
	if (endMs === undefined) return { state: "active", index };
	if (timeMs < endMs)
		return {
			state: "active",
			index,
			progress: (timeMs - startMs) / (endMs - startMs),
		};
	return {
		state: index + 1 < words.length ? "pause" : "complete",
		index,
		progress: 1,
	};
}

export function lyricDisplayWords(
	words: readonly LyricWord[],
	nextLineMs: number,
	trackEndMs: number,
): readonly LyricWord[] {
	const last = words.at(-1);
	if (!last || last.endMs !== undefined) return words;
	const durations = words
		.filter(({ text }) => /[\p{L}\p{N}]/u.test(text))
		.map(({ startMs, endMs }) => (endMs ?? startMs) - startMs)
		.filter((duration) => duration > 0)
		.sort((a, b) => a - b);
	const middle = Math.floor(durations.length / 2);
	const typical = durations.length
		? (durations[middle] + durations[Math.floor((durations.length - 1) / 2)]) /
			2
		: 420;
	const endMs = Math.max(
		last.startMs,
		Math.min(
			last.startMs + Math.min(700, Math.max(250, typical)),
			nextLineMs,
			trackEndMs,
		),
	);
	return [...words.slice(0, -1), { ...last, endMs }];
}

export function toAmllLyricLines(
	lines: readonly LyricLine[],
	durationSec: number,
): AmllLyricLine[] {
	const trackEndMs =
		Number.isFinite(durationSec) && durationSec > 0
			? Math.round(durationSec * 1000)
			: Number.POSITIVE_INFINITY;
	const hasWordTiming = lines.some(
		(line) => Boolean(line.text.trim()) && (line.words?.length ?? 0) > 1,
	);

	return lines.flatMap((line, index) => {
		if (!line.text.trim()) return [];
		const startMs = Math.round(line.time * 1000);
		const explicitEndMs =
			line.endTime !== undefined && Number.isFinite(line.endTime)
				? Math.round(line.endTime * 1000)
				: undefined;
		let nextIndex = index + 1;
		if (!line.isBG && explicitEndMs === undefined) {
			while (lines[nextIndex]?.isBG) nextIndex++;
		}
		const next = lines[nextIndex];
		const nextMs = next
			? Math.round(next.time * 1000)
			: Number.POSITIVE_INFINITY;
		const lineLimitMs = Math.min(nextMs, trackEndMs);
		if (line.words?.length) {
			const words = lyricDisplayWords(
				line.words,
				explicitEndMs ?? nextMs,
				trackEndMs,
			).map((word) => ({
				word: word.text,
				startTime: word.startMs,
				endTime: Math.round(word.endMs ?? word.startMs),
				obscene: false,
			}));
			return {
				words,
				startTime: words[0].startTime,
				endTime: Math.max(
					words[words.length - 1].endTime,
					explicitEndMs ?? words[words.length - 1].endTime,
				),
				translatedLyric: line.translation ?? "",
				romanLyric: line.romanization ?? "",
				isBG: Boolean(line.isBG),
				isDuet: Boolean(line.isDuet),
			};
		}
		const lineEndMs = Math.max(
			startMs,
			explicitEndMs !== undefined
				? Math.min(explicitEndMs, trackEndMs)
				: Number.isFinite(lineLimitMs)
					? lineLimitMs
					: startMs + 4000,
		);
		return {
			words: [
				{
					word: line.text,
					startTime: startMs,
					// In mixed word-timed lyrics, AMLL applies karaoke mask sweeps to
					// every line. Reveal untimed lines immediately instead of sweeping
					// slowly across the gap until the next line.
					endTime: hasWordTiming ? Math.min(lineEndMs, startMs + 1) : lineEndMs,
					obscene: false,
				},
			],
			startTime: startMs,
			endTime: lineEndMs,
			translatedLyric: line.translation ?? "",
			romanLyric: line.romanization ?? "",
			isBG: Boolean(line.isBG),
			isDuet: Boolean(line.isDuet),
		};
	});
}

export function lyricSingingStart(
	line: Pick<LyricLine, "time" | "words">,
): number {
	return line.words?.length ? line.words[0].startMs / 1000 : line.time;
}

// Preserve the source index used by the drawer and floating lyrics. Word starts
// need their own ordering because a source line head can precede its first word.
export function createSingingLyricIndex(
	lines: readonly LyricLine[],
	duration: number,
): (time: number) => number {
	const sourceIndices = lines.flatMap((line, index) =>
		line.text.trim() ? [index] : [],
	);
	const entries = toAmllLyricLines(lines, duration)
		.flatMap(({ startTime, endTime, isBG }, index) =>
			isBG ? [] : [{ startTime, endTime, index: sourceIndices[index] }],
		)
		.sort((a, b) => a.startTime - b.startTime);
	const latestEnd: number[] = [];
	for (const entry of entries) {
		latestEnd.push(Math.max(latestEnd.at(-1) ?? 0, entry.endTime));
	}

	return (time) => {
		const ms = Math.round(time * 1000);
		const latest = timelineIndexAt(
			entries.length,
			(i) => entries[i].startTime,
			ms,
		);
		for (let i = latest; i >= 0; i--) {
			if (ms >= latestEnd[i]) break;
			const entry = entries[i];
			if (ms < entry.endTime) return entry.index;
		}
		return -1;
	};
}

export function lyricSpringFrequency(gap: number): number {
	if (!Number.isFinite(gap) || gap <= 0) return 11;
	return (
		16 -
		3 * lyricEase(lyricRatio((gap - 0.15) / 0.7)) -
		2 * lyricEase(lyricRatio((gap - 0.85) / 0.75))
	);
}

export function lyricLeadTime(gap: number, silence: boolean): number {
	if (silence) return 0.4;
	if (gap > 0 && gap < 0.7) return Math.min(0.22, Math.max(0.12, gap * 0.32));
	return 0.32 + 0.08 * lyricEase(lyricRatio((gap - 1.6) / 2));
}

const lyricRatio = (value: number) => Math.min(1, Math.max(0, value));
const lyricEase = (progress: number) =>
	progress * progress * (3 - 2 * progress);

export function lyricWordSweep(
	words: readonly LyricWord[],
	index: number,
	timeMs: number,
): { position: number; feather: number } | "idle" | "done" {
	const word = words[index];
	const previous = words[index - 1];
	const next = words[index + 1];
	const previousEndMs = previous?.endMs;
	const endMs = word.endMs;
	const fromPrevious =
		previousEndMs !== undefined && word.startMs - previousEndMs <= 50;
	const toNext = endMs !== undefined && next && next.startMs - endMs <= 50;
	const end = toNext ? Math.min(endMs, next.startMs) : endMs;
	if (timeMs < word.startMs) {
		if (!fromPrevious) return "idle";
		const previousEnd = Math.min(previousEndMs, word.startMs);
		const warmup = Math.max(1, (previousEnd - previous.startMs) * 0.22);
		const progress = lyricRatio(1 + (timeMs - previousEnd) / warmup);
		return progress > 0 ? { position: 0, feather: progress / 2 } : "idle";
	}
	if (end === undefined) return { position: 0, feather: 0 };
	const elapsed = timeMs - word.startMs;
	if (timeMs < end) {
		const position = elapsed / (end - word.startMs);
		const entry = fromPrevious ? 0.5 : 0;
		const exit = toNext ? 0.5 : 1;
		return { position, feather: entry + (exit - entry) * position };
	}
	if (toNext && timeMs < next.startMs + 70) {
		return {
			position: 1,
			feather: 0.5 + 0.5 * lyricRatio((timeMs - next.startMs) / 70),
		};
	}
	return "done";
}

export function lyricWordFloat(elapsed: number, duration: number): number {
	const floatDuration = Math.min(
		1500,
		Math.max(750, Math.max(950, duration * 1.15)),
	);
	const progress = lyricRatio(elapsed / floatDuration);
	return Math.expm1(-5 * progress) / Math.expm1(-5);
}

export function lyricLongWordIntensity(word: LyricWord): number {
	const duration = (word.endMs ?? word.startMs) - word.startMs;
	return duration >= 900 && /[\p{L}\p{N}]/u.test(word.text)
		? lyricEase(lyricRatio((duration - 900) / 1600))
		: 0;
}

export function lyricLongWordGlow(elapsed: number, duration: number): number {
	if (elapsed <= duration) {
		const attack = lyricEase(lyricRatio(elapsed / 180));
		const release = lyricEase(lyricRatio((duration - elapsed) / 240));
		return attack * (0.35 + 0.65 * release);
	}
	return 0.35 * (1 - lyricEase(lyricRatio((elapsed - duration) / 280)));
}

export function isInstrumentalLyrics(lines: readonly LyricLine[]): boolean {
	const marker =
		/^(?:(?:纯音乐|純音樂)(?:[，, ]\s*(?:请欣赏|請欣賞))?|instrumental)$/i;
	const content = lines.filter(({ text }) => text.trim());
	return (
		content.length > 0 &&
		content.every(
			({ text, translation }) =>
				marker.test(text.trim()) &&
				(!translation || marker.test(translation.trim())),
		)
	);
}

// Search backwards from the latest start so an earlier overlapping line can
// remain active after a shorter line ends.
export function lyricIndexAt(
	lines: readonly Pick<LyricLine, "time" | "endTime" | "isBG">[],
	time: number,
): number {
	const index = timelineIndexAt(lines.length, (i) => lines[i].time, time);
	for (let i = index; i >= 0; i--) {
		const { endTime, isBG } = lines[i];
		if (!isBG && (endTime === undefined || time <= endTime)) return i;
	}
	return -1;
}

function timelineIndexAt(
	size: number,
	at: (index: number) => number,
	time: number,
) {
	let low = 0;
	let high = size;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (at(middle) <= time) low = middle + 1;
		else high = middle;
	}
	return low - 1;
}
