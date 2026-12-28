export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
	const min = Math.floor(seconds / 60);
	const sec = Math.floor(seconds % 60);
	return `${min}:${sec < 10 ? "0" : ""}${sec}`;
}

export interface LyricLine {
	time: number;
	text: string;
	translation?: string;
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

	const linesByTime = new Map<number, LyricLine>();
	for (const line of source.split("\n")) {
		const content = line.trimStart();
		const tagged = content.match(/^(?:\[\d+:[^\]]*\][ \t]*)+/);
		if (!tagged) continue;
		const text = content.slice(tagged[0].length).trim();
		if (text && /^[\uFFFD\s]+$/.test(text)) continue;

		for (const [, minutes, seconds, fraction = ""] of tagged[0].matchAll(
			/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g,
		)) {
			if (Number(seconds) >= 60) continue;
			const rawMs =
				Number(minutes) * 60_000 +
				Number(seconds) * 1_000 +
				Number(fraction.padEnd(3, "0"));
			const existing = linesByTime.get(rawMs);
			if (!existing) {
				linesByTime.set(rawMs, {
					time: Math.max(0, rawMs - offsetMs) / 1_000,
					text,
				});
			} else if (text) {
				if (!existing.text) existing.text = text;
				else if (!existing.translation && text !== existing.text)
					existing.translation = text;
			}
		}
	}

	const lines = [...linesByTime.entries()]
		.sort(([a], [b]) => a - b)
		.map(([, line]) => line);
	return lines.some(({ text }) => text) ? lines : [];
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
	let low = 0;
	let high = lines.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (lines[middle].time <= time) low = middle + 1;
		else high = middle;
	}
	return low - 1;
}
