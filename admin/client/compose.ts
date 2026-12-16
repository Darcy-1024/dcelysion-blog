import { frontmatter, images, inspect } from "../shared/editor.js";
import { textareaChange } from "./editor-session.js";

export type EditorView = "blocks" | "body" | "source";
export type WritingLayout = "focus" | "split" | "preview";

export function suggestedName(title: string, id: string) {
	const base = title
		.normalize("NFC")
		.trim()
		.replace(/[^\p{L}\p{N}_-]+/gu, "-")
		.replace(/^-+|-+$/g, "");
	return (
		(Array.from(base).slice(0, 72).join("") || "post-" + id.slice(0, 12)) +
		".md"
	);
}
export function canUseBodyView(source: string) {
	return !!frontmatter(source) && inspect(source, "posts").editable.includes("title");
}

export function resolveEditorView(source: string, requested: EditorView): EditorView {
	return requested === "source" || canUseBodyView(source) ? requested : "source";
}

export function chunks(source: string, viewOrRaw: EditorView | boolean = "blocks") {
	const fm = viewOrRaw === true || viewOrRaw === "source" ? null : frontmatter(source);
	if (!fm) return [{ start: 0, end: source.length, text: source, url: "" }];
	if (viewOrRaw === "body")
		return [{ start: fm.bodyStart, end: source.length, text: source.slice(fm.bodyStart), url: "" }];

	const parts: { start: number; end: number; text: string; url: string }[] = [];
	const info = images(source);
	let at = fm.bodyStart;
	for (const ref of info.sortable ? info.items : []) {
		parts.push({
			start: at,
			end: ref.start,
			text: source.slice(at, ref.start),
			url: "",
		});
		parts.push({ start: ref.start, end: ref.end, text: ref.raw, url: ref.url });
		at =
			ref.end +
			(source.startsWith("\r\n", ref.end)
				? 2
				: source[ref.end] === "\n"
					? 1
					: 0);
	}
	return [
		...parts,
		{ start: at, end: source.length, text: source.slice(at), url: "" },
	];
}

export function clampCaretToParts(parts: ReturnType<typeof chunks>, position: number, until = position) {
	let closest: { start: number; end: number; partIndex: number } | null = null;
	let distance = Infinity;
	for (const [partIndex, part] of parts.entries()) {
		if (part.url) continue;
		const start = Math.max(part.start, Math.min(position, part.end));
		const gap = Math.abs(start - position);
		if (gap === 0)
			return { start, end: Math.max(start, Math.min(until, part.end)), partIndex };
		if (gap < distance) {
			closest = { start, end: start, partIndex };
			distance = gap;
		}
	}
	return closest;
}

export function insertSnippet(
	source: string,
	snippet: string,
	start: number,
	end = start,
	options?: { block?: boolean; cursorOffset?: number; bodyStart?: number },
) {
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const normalize = (text: string) => text.replace(/\r\n?|\n/g, eol);
	const text = normalize(snippet);
	const before = source.slice(0, start);
	const after = source.slice(end);
	let prefix = "";
	let suffix = "";
	if (options?.block && text) {
		const bodyStart = options.bodyStart ?? 0;
		const line = before.slice(bodyStart).split(/\r\n?|\n/).at(-1);
		if (line?.trim()) {
			const leadingBreaks = text.match(/^(?:\r?\n){0,2}/)?.[0].length ?? 0;
			prefix = eol.repeat(2 - leadingBreaks / eol.length);
		} else if (start === bodyStart && before && !/[\r\n]$/.test(before) && !/^\r?\n/.test(text)) {
			prefix = eol;
		}
		if (after && !/^[ \t]*(?:\r\n?|\n|$)/.test(after) && !/\n$/.test(text)) suffix = eol;
	}
	const cursorOffset = options?.cursorOffset;
	const inside =
		cursorOffset !== undefined &&
		Number.isInteger(cursorOffset) &&
		cursorOffset >= 0 &&
		cursorOffset <= snippet.length
			? Math.min(text.length, normalize(snippet.slice(0, cursorOffset)).length)
			: text.length;
	return {
		source: before + prefix + text + suffix + after,
		caret: start + prefix.length + inside,
	};
}
export function offset(text: string, pos: number) {
	let index = 0;
	for (let n = 0; n < pos && index < text.length; n++)
		index += text.startsWith("\r\n", index) ? 2 : 1;
	return index;
}
export function changePart(
	source: string,
	part: { start: number; end: number; text: string },
	value: string,
) {
	return (
		source.slice(0, part.start) +
		textareaChange(part.text, value) +
		source.slice(part.end)
	);
}
export function shiftAnchor(before: string, after: string, at: number) {
	let prefix = 0,
		tail = 0;
	while (
		prefix < Math.min(before.length, after.length) &&
		before[prefix] === after[prefix]
	)
		prefix++;
	while (
		tail < Math.min(before.length, after.length) - prefix &&
		before[before.length - 1 - tail] === after[after.length - 1 - tail]
	)
		tail++;
	if (at <= prefix) return at;
	return at >= before.length - tail
		? at + after.length - before.length
		: after.length - tail;
}
