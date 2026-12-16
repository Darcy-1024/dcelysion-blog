import { lstat, readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Element, Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { safeFile } from "./executor.js";

const images: Record<string, string> = {
	".avif": "image/avif",
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
};

// An opaque sandbox cannot rely on SameSite=Strict for stylesheet/image
// subrequests. Bundle the candidate's local assets with the authenticated
// document instead of relaxing the sandbox, issuing bearer URLs or using CORS.
export async function inlinePreviewAssets(
	html: string,
	root: string,
	rewritePaths: (text: string) => string = (text) => text,
) {
	const patches: Array<{ start: number; end: number; value: string; svg?: true }> = [];
	let remaining = 12 * 1024 * 1024;
	let lookups = 0;
	async function load(value: unknown, style: boolean) {
		if (
			typeof value !== "string" ||
			!/^\/(?!\/)/.test(value) ||
			lookups >= 128 ||
			remaining <= 0
		)
			return;
		try {
			const path = decodeURIComponent(value.slice(1).split(/[?#]/, 1)[0]);
			const ext = extname(path).toLowerCase();
			if (style ? ext !== ".css" : !Object.hasOwn(images, ext)) return;
			lookups++;
			const file = await safeFile(root, path);
			const { size } = await lstat(file);
			if (size > Math.min(remaining, 4 * 1024 * 1024)) return;
			remaining -= size;
			const data = await readFile(file);
			if (style) return data.toString("utf8");
			const fragment = value.indexOf("#");
			return (
				`data:${images[ext]};base64,${data.toString("base64")}` +
				(ext === ".svg" && fragment !== -1
					? "#" + encodeURIComponent(value.slice(fragment + 1))
					: "")
			);
		} catch {
			return;
		}
	}
	async function inlineCssImages(css: string) {
		// Skip comments and strings while reading quoted and unquoted url() values.
		const tokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?<![\w-])url\(\s*(?:"(\/(?!\/)[^"\\]*)"|'(\/(?!\/)[^'\\]*)'|(\/(?!\/)[^\s)"'\\]+))\s*\)/gi;
		const parts: string[] = [];
		let last = 0;
		for (const match of css.matchAll(tokens)) {
			if (lookups >= 128 || remaining <= 0) break;
			const path = match[1] ?? match[2] ?? match[3];
			if (!path) continue;
			const image = await load(path, false);
			if (!image) continue;
			parts.push(css.slice(last, match.index), `url("${image}")`);
			last = match.index + match[0].length;
		}
		return parts.join("") + css.slice(last);
	}
	const tree = fromHtml(html);
	const nodes: Element[] = [];
	function walk(node: Root | Element) {
		for (const c of node.children) {
			if (c.type !== "element") continue;
			if (
				c.tagName === "link" ||
				c.tagName === "img" ||
				c.tagName === "svg" ||
				(c.tagName === "source" &&
					node.type === "element" &&
					node.tagName === "picture")
			)
				nodes.push(c);
			else walk(c);
		}
	}
	walk(tree);
	// Reserve the byte budget for stylesheets before loading CSS backgrounds or photos.
	const stylesheets = new Map<Element, string>();
	for (const node of nodes) {
		const p = node.properties;
		if (
			node.tagName !== "link" ||
			!String(p.rel).split(/[ ,]+/).includes("stylesheet") ||
			p.disabled ||
			(p.media && p.media !== "all")
		) continue;
		const css = await load(p.href, true);
		if (css) stylesheets.set(node, css);
	}
	for (const node of nodes) {
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start === undefined || end === undefined) continue;
		const p = node.properties;
		const raw = html.slice(start, end);
		if (node.tagName === "link") {
			const css = stylesheets.get(node);
			if (!css) continue;
			const href = String(p.href)
				.replaceAll("&", "&amp;")
				.replaceAll('"', "&quot;")
				.replaceAll("<", "&lt;");
			patches.push({
				start,
				end,
				value:
					'<style data-preview-href="' +
					href +
					'">' +
					(await inlineCssImages(css)).replace(/<\/style/gi, "\\3c /style") +
					"</style>",
			});
		} else if (node.tagName === "svg") {
			patches.push({ start, end, value: raw, svg: true });
		} else if (node.tagName === "source") {
			// Let the <img> fallback choose the task-local original, not a public srcset.
			if (p.srcSet) patches.push({ start, end, value: "" });
		} else {
			const image = await load(p.src, false);
			if (!image) continue;
			const value = raw
				.replace(/\s+srcset\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
				.replace(
					/(\s+src\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
					(_m, key) => key + '"' + image + '"',
				);
			patches.push({ start, end, value });
		}
	}
	let last = 0;
	const parts: string[] = [];
	for (const patch of patches.sort((a, b) => a.start - b.start)) {
		if (patch.start < last) continue;
		parts.push(
			rewritePaths(html.slice(last, patch.start)),
			patch.svg ? patch.value : rewritePaths(patch.value),
		);
		last = patch.end;
	}
	return parts.join("") + rewritePaths(html.slice(last));
}
