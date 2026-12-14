import { frontmatter, images } from "../shared/editor.js";
import { textareaChange } from "./editor-session.js";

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
export function chunks(source: string, raw: boolean) {
	if (raw) return [{ start: 0, end: source.length, text: source, url: "" }];
	const parts: { start: number; end: number; text: string; url: string }[] = [];
	const info = images(source);
	let at = frontmatter(source)?.bodyStart ?? 0;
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
