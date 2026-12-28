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
	text: string;
	translation?: string;
	words?: readonly LyricWord[];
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

export function parseLRC(lrc: string): LyricLine[] {
	const source = lrc
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n")
		.trim();
	if (/^<(?:!doctype\b|html\b|head\b|body\b|!--)/i.test(source)) return [];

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
			const translation = variants.find(
				({ text, words }) =>
					text && text !== primary.text && (!enhanced || !words),
			);
			if (translation) line.translation = translation.text;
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

// parseLRC sorts timestamps. Choose the last line at or before the playhead,
// including duplicate timestamps and seeks that move backwards.
export function lyricIndexAt(
	lines: readonly { time: number }[],
	time: number,
): number {
	return timelineIndexAt(lines.length, (i) => lines[i].time, time);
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
