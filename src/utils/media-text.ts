export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
	const min = Math.floor(seconds / 60);
	const sec = Math.floor(seconds % 60);
	return `${min}:${sec < 10 ? "0" : ""}${sec}`;
}

export function parseLRC(lrc: string): { time: number; text: string }[] {
	const result: { time: number; text: string }[] = [];
	const timeReg = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/g;
	for (const line of lrc.split("\n")) {
		const text = line.replace(timeReg, "").trim();
		if (!text) continue;
		for (const match of line.matchAll(timeReg)) {
			const m = Number.parseInt(match[1], 10);
			const s = Number.parseInt(match[2], 10);
			const ms = Number.parseInt(match[3], 10);
			const time = m * 60 + s + ms / (match[3].length === 3 ? 1000 : 100);
			result.push({ time, text });
		}
	}
	return result.sort((a, b) => a.time - b.time);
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
