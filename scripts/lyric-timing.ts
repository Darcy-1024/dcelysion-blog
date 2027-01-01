import { parseLRC, toAmllLyricLines } from "../src/utils/media-text";

export type Anchor = {
	line: number;
	word: number;
	at: number;
	reference: number;
};
type Shift = {
	head: number;
	intercept: number;
	slope: number;
	origin: number;
	first?: number;
	onlyAfterOrigin?: boolean;
	knots?: readonly { at: number; delay: number }[];
};
export type Plan = Map<number, Shift>;
export type Mode =
	| "global"
	| "body"
	| "words"
	| "drift"
	| "local"
	| "split"
	| "segment";
type RenderedLyrics = ReturnType<typeof toAmllLyricLines>;
type TimingMetrics = {
	n: number;
	lines: number;
	median: number;
	p50: number;
	p90: number;
	drift: number | null;
};
export class UnsafeLyricBoundary extends Error {
	constructor(readonly line: number) {
		super("new-line-overlap");
	}
}

const round = Math.round;
function quantile(values: number[], p: number) {
	if (!values.length) return Number.NaN;
	const sorted = values.slice().sort((a, b) => a - b);
	const index = (sorted.length - 1) * p;
	const lower = Math.floor(index);
	return (
		sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower)
	);
}
const median = (values: number[]) => quantile(values, 0.5);
const error = (a: Anchor) => a.at - a.reference;
const constant = (shift: number, head = shift): Shift => ({
	head,
	intercept: shift,
	slope: 0,
	origin: 0,
});
export function evaluate(shift: Shift, at: number): number {
	if (shift.knots?.length) {
		const knots = shift.knots;
		const next = knots.findIndex((knot) => knot.at >= at);
		if (next === 0) return round(at + knots[0].delay);
		if (next < 0) return round(at + knots[knots.length - 1].delay);
		const a = knots[next - 1];
		const b = knots[next];
		return round(
			at + a.delay + ((b.delay - a.delay) * (at - a.at)) / (b.at - a.at),
		);
	}
	return round(
		at -
			(shift.first !== undefined && at === shift.origin
				? shift.first
				: shift.intercept +
					shift.slope *
						(shift.onlyAfterOrigin
							? Math.max(0, at - shift.origin)
							: at - shift.origin)),
	);
}

function byLine(anchors: Anchor[]) {
	const groups = new Map<number, Anchor[]>();
	for (const anchor of anchors) {
		const row = groups.get(anchor.line) ?? [];
		row.push(anchor);
		groups.set(anchor.line, row);
	}
	return new Map([...groups].sort(([a], [b]) => a - b));
}

function centers(anchors: Anchor[]) {
	return [...byLine(anchors).values()]
		.filter((row) => row.length >= 2)
		.map((row) => ({
			at: median(row.map((a) => a.at)),
			value: median(row.map(error)),
		}));
}

export function propose(
	mode: Mode,
	anchors: Anchor[],
	lines: RenderedLyrics,
): { plan: Plan; testing: Anchor[] } {
	const local = mode === "local";
	const isTest = (a: Anchor) => (local ? a.word % 4 === 1 : a.line % 3 === 1);
	const training = anchors.filter((a) =>
		local ? a.word % 4 !== 1 && a.word % 4 !== 3 : !isTest(a),
	);
	const testing = anchors.filter(isTest);
	const plan: Plan = new Map();
	const interior = centers(training.filter((a) => a.word > 0));
	const offsets = interior.map((p) => p.value);
	const center = median(offsets);
	const iqr = quantile(offsets, 0.75) - quantile(offsets, 0.25);
	const sustained = offsets.filter(
		(x) => Math.sign(x) === Math.sign(center) && Math.abs(x) >= 130,
	);
	const timed = lines.flatMap((line, index) =>
		!line.isBG && line.words.length > 1 ? [index] : [],
	);
	const range = (at: number, initial: number, end: number) =>
		Math.max(
			0,
			Math.min(
				4,
				Math.floor((5 * (at - initial)) / Math.max(1, end - initial)),
			),
		);
	const first = interior[0]?.at ?? 0;
	const last = interior.at(-1)?.at ?? 0;

	if (local) {
		for (const [index, row] of byLine(training)) {
			const words = lines[index].words;
			if (row.length < 5 || words.length < 5) continue;
			const origin = words[0].startTime;
			const span = words.at(-1)!.startTime - origin;
			const values = row.map(error);
			const shift = median(values);
			const spread = quantile(values, 0.75) - quantile(values, 0.25);
			if (
				Math.abs(shift) >= 330 &&
				spread <= 250 &&
				values.filter((x) => Math.sign(x) === Math.sign(shift)).length >=
					row.length * 0.8
			) {
				plan.set(index, constant(shift));
				continue;
			}
			if (span < 600) continue;
			const slopes = row.flatMap((a, i) =>
				row
					.slice(i + 1)
					.filter((b) => b.at - a.at >= span * 0.45)
					.map((b) => (error(b) - error(a)) / (b.at - a.at)),
			);
			const slope = median(slopes);
			const intercept = median(
				row.map((a) => error(a) - slope * (a.at - origin)),
			);
			const residual = median(
				row.map((a) =>
					Math.abs(error(a) - intercept - slope * (a.at - origin)),
				),
			);
			if (
				slopes.length < 3 ||
				Math.abs(slope) > 0.72 ||
				Math.abs(slope * span) < 400 ||
				residual > 160
			)
				continue;
			if (
				row[0].at - origin > span * 0.25 ||
				words.at(-1)!.startTime - row.at(-1)!.at > span * 0.25
			)
				continue;
			plan.set(index, {
				head: Math.abs(intercept) < 130 ? 0 : intercept,
				intercept,
				slope,
				origin,
			});
		}
	} else if (mode === "split" && interior.length >= 6 && iqr <= 250) {
		const starts = training.filter((a) => a.word === 0).map(error);
		const firstShift = median(starts);
		if (starts.length >= 5 && Math.abs(firstShift - center) >= 140) {
			for (const index of timed) {
				const [first, second] = lines[index].words;
				if (
					first.startTime - firstShift < 0 ||
					second.startTime - first.startTime - center + firstShift < 50
				)
					continue;
				plan.set(index, {
					...constant(center, firstShift),
					first: firstShift,
					origin: first.startTime,
				});
			}
		}
	} else if (mode === "drift" && interior.length >= 15) {
		const stations = Array.from({ length: 5 }, (_, i) =>
			interior.filter((p) => range(p.at, first, last) === i),
		);
		if (stations.every((ps) => ps.length >= 3)) {
			const profile = stations.map((ps) => ({
				at: median(ps.map((p) => p.at)),
				value: median(ps.map((p) => p.value)),
			}));
			for (const index of timed) {
				const at = lines[index].startTime;
				const i = profile.findIndex((p) => p.at >= at);
				const left = profile[Math.max(0, i < 0 ? 4 : i - 1)];
				const right = profile[i < 0 ? 4 : i];
				const shift =
					left === right
						? left.value
						: left.value +
							((right.value - left.value) * (at - left.at)) /
								(right.at - left.at);
				plan.set(index, constant(shift));
			}
		}
	} else if (
		["global", "body", "words"].includes(mode) &&
		interior.length >= 6 &&
		Math.abs(center) >= 175 &&
		sustained.length >= offsets.length * 0.67 &&
		iqr <= 300
	) {
		const supported = new Set<number>();
		if (mode === "body") {
			for (let i = 0; i < 5; i++) {
				const block = interior
					.filter((p) => range(p.at, first, last) === i)
					.map((p) => p.value);
				if (
					block.length >= 2 &&
					Math.abs(median(block) - center) <= 145 &&
					block.every((x) => Math.abs(x - center) <= 360)
				)
					supported.add(i);
			}
		}
		for (const index of timed) {
			const onset = lines[index].startTime;
			if (
				mode === "body" &&
				(onset < first - 800 ||
					onset > last + 800 ||
					!supported.has(range(onset, first, last)))
			)
				continue;
			plan.set(index, constant(center, mode === "words" ? 0 : center));
		}
	}
	return { plan, testing };
}

export function proposeSegments(sofa: Anchor[]): Plan {
	const plan: Plan = new Map();
	for (const [line, row] of byLine(sofa.filter((a) => a.word > 0))) {
		const values = row.map(error);
		const shift = median(values);
		if (
			values.length >= 3 &&
			Math.abs(shift) >= 280 &&
			quantile(values, 0.75) - quantile(values, 0.25) <= 250
		) {
			plan.set(line, constant(shift));
		}
	}
	return plan;
}

const lrcTag = /\[(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?\]/g;
const wordTag = /<(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?>/g;
const ttmlTiming = /(\s(?:begin|end)\s*=\s*)(["'])([^"']+)\2/gi;
const lrcTime = (m: string, s: string, frac = "") =>
	Number(m) * 60_000 + Number(s) * 1000 + Number(frac.padEnd(3, "0"));

function lrcStamp(ms: number) {
	if (ms < 0 || ms >= 60_000_000) throw new Error("timestamp-range");
	return `${Math.floor(ms / 60_000)
		.toString()
		.padStart(2, "0")}:${((ms % 60_000) / 1000).toFixed(3).padStart(6, "0")}`;
}

function xmlTime(value: string) {
	if (/^\d+(?:\.\d+)?ms$/i.test(value)) return round(Number.parseFloat(value));
	if (/^\d+(?:\.\d+)?s?$/i.test(value))
		return round(Number.parseFloat(value) * 1000);
	if (!/^\d+(?::\d+){1,2}(?:\.\d+)?$/.test(value))
		throw new Error("unsupported-ttml-time");
	return round(
		value.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) * 1000,
	);
}

export function rewriteTiming(
	raw: string,
	duration: number,
	plan: Plan,
	options: { allowTtmlLeadOnly?: boolean } = {},
): { output: string; after: RenderedLyrics } {
	const original = parseLRC(raw);
	const nonempty = original.filter((l) => l.text.trim());
	const ttml = /<tt\b/i.test(raw);
	if (!ttml && /^\[\d+,\d+\]\(/m.test(raw))
		throw new Error("unsupported-format");
	const byHead = new Map<number, Shift>();
	for (const [index, shift] of plan) {
		const line = nonempty[index];
		if (
			!line?.words ||
			line.isBG ||
			(ttml && !options.allowTtmlLeadOnly && original.some((row) => row.isBG))
		)
			throw new Error("unverified-group");
		const head = round(line.time * 1000);
		if (
			byHead.has(head) ||
			original.filter((row) => round(row.time * 1000) === head).length !== 1
		) {
			throw new Error("ambiguous-head");
		}
		byHead.set(head, shift);
	}

	let output: string;
	if (ttml) {
		output = raw.replace(/<p\b([^>]*)>[\s\S]*?<\/p>/gi, (p, attrs: string) => {
			const begin = [...attrs.matchAll(ttmlTiming)].find((m) =>
				/begin/i.test(m[1]),
			);
			const shift = begin && byHead.get(xmlTime(begin[3]));
			if (
				!shift ||
				shift.slope !== 0 ||
				shift.knots ||
				shift.head !== shift.intercept
			)
				return p;
			if (/\b(?:ttm:)?role\s*=\s*["']x-bg["']/i.test(p))
				throw new Error("unverified-group");
			return p.replace(/<[^>]+>/g, (tag: string) =>
				tag.replace(ttmlTiming, (_all, key, quote, value) => {
					const ms = evaluate(shift, xmlTime(value));
					if (ms < 0) throw new Error("timestamp-range");
					return `${key}${quote}${ms}ms${quote}`;
				}),
			);
		});
	} else {
		const offsets = [...raw.matchAll(/^\s*\[offset:([+-]?\d+)\][ \t]*$/gim)];
		const offset = Number(offsets.at(-1)?.[1] ?? 0);
		if (!Number.isSafeInteger(offset)) throw new Error("unsupported-offset");
		output = raw.replace(/[^\n\r]+/g, (row) => {
			const prefix = /^(?:\s|\uFEFF)*(?:\[\d+:[^\]]*\][ \t]*)+/.exec(row)?.[0];
			if (!prefix) return row;
			const heads = [...prefix.matchAll(lrcTag)];
			const matched = heads.map((m) =>
				byHead.get(lrcTime(m[1], m[2], m[3]) - offset),
			);
			const shift = matched.find(Boolean);
			if (!shift) return row;
			if (matched.some((x) => x !== shift)) throw new Error("multi-head-group");
			const head = prefix.replace(lrcTag, (tag, m, s, f) =>
				shift.head === 0
					? tag
					: `[${lrcStamp(round(lrcTime(m, s, f) - shift.head))}]`,
			);
			const body = row
				.slice(prefix.length)
				.replace(
					wordTag,
					(_tag, m, s, f) =>
						`<${lrcStamp(evaluate(shift, lrcTime(m, s, f) - offset) + offset)}>`,
				);
			return head + body;
		});
	}
	if (output === raw) throw new Error("unchanged");
	const strip = (value: string) =>
		ttml
			? value.replace(/<[^>]+>/g, (tag) => tag.replace(ttmlTiming, "$1$2$2"))
			: value
					.replace(/^[ \t\uFEFF]*(?:\[\d+:[^\]]*\][ \t]*)+/gm, (prefix) =>
						prefix.replace(lrcTag, "[]"),
					)
					.replace(wordTag, "<>");
	const parsed = parseLRC(output);
	const content = (lines: typeof original) =>
		JSON.stringify(
			lines.map(({ time: _time, endTime: _end, words, ...line }) => ({
				...line,
				words: words?.map((w) => w.text),
			})),
		);
	if (strip(raw) !== strip(output) || content(original) !== content(parsed)) {
		throw new Error("content-or-group-change");
	}
	const after = toAmllLyricLines(parsed, duration);
	const afterText = parsed.filter((line) => line.text.trim());
	const before = toAmllLyricLines(original, duration);
	for (const [index, row] of after.entries()) {
		const shift = plan.get(index);
		if (
			shift &&
			(row.startTime < 0 ||
				row.endTime >
					Math.max(before[index].endTime, round(duration * 1000) + 20) ||
				row.words.some(
					(w, i) =>
						w.endTime < w.startTime ||
						w.startTime < (row.words[i - 1]?.startTime ?? 0),
				))
		) {
			throw new Error("invalid-rendered-timeline");
		}
		if (
			shift &&
			row.words.some(
				(w, i) =>
					w.startTime !== evaluate(shift, nonempty[index].words![i].startMs),
			)
		) {
			throw new Error("start-projection-mismatch");
		}
		if (
			shift &&
			row.words.some((w, i) => {
				const sourceEnd = nonempty[index].words?.[i].endMs;
				return (
					sourceEnd !== undefined && w.endTime !== evaluate(shift, sourceEnd)
				);
			})
		)
			throw new Error("end-projection-mismatch");
		if (
			shift &&
			round(afterText[index].time * 1000) !==
				round(round(nonempty[index].time * 1000) - shift.head)
		)
			throw new Error("head-projection-mismatch");
	}
	let previousLead = -1;
	for (const [index, row] of after.entries()) {
		if (row.isBG) continue;
		const prevIndex = options.allowTtmlLeadOnly ? previousLead : index - 1;
		previousLead = index;
		const prev = after[prevIndex];
		if (!prev || prev.isBG) continue;
		const newOverlap = prev.endTime - row.startTime;
		const oldOverlap = before[prevIndex].endTime - before[index].startTime;
		if (
			newOverlap > Math.max(120, oldOverlap + 80) ||
			row.startTime - prev.startTime <
				Math.min(0, before[index].startTime - before[prevIndex].startTime)
		) {
			throw new UnsafeLyricBoundary(plan.has(index) ? index : prevIndex);
		}
	}
	return { output, after };
}

export function comparison(
	anchors: Anchor[],
	before: RenderedLyrics,
	after: RenderedLyrics = before,
): { before: TimingMetrics; after: TimingMetrics; worsened: number } {
	const errors = (lines: typeof before) =>
		anchors.map((a) => ({ ...a, at: lines[a.line].words[a.word].startTime }));
	const metrics = (samples: Anchor[]) => {
		const rows = [...byLine(samples).values()].map((row) =>
			median(row.map(error)),
		);
		const width = Math.floor(rows.length / 3);
		return {
			n: samples.length,
			lines: rows.length,
			median: round(median(rows)),
			p50: round(median(samples.map((a) => Math.abs(error(a))))),
			p90: round(
				quantile(
					samples.map((a) => Math.abs(error(a))),
					0.9,
				),
			),
			drift: width
				? round(median(rows.slice(-width)) - median(rows.slice(0, width)))
				: null,
		};
	};
	const a = errors(before);
	const b = errors(after);
	const worsened = [...byLine(a)].filter(([index, row]) => {
		const late = byLine(b).get(index)!;
		return (
			median(late.map((x) => Math.abs(error(x)))) >
			median(row.map((x) => Math.abs(error(x)))) + 140
		);
	}).length;
	return { before: metrics(a), after: metrics(b), worsened };
}
