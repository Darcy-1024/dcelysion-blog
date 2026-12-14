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
};

// An opaque sandbox cannot rely on SameSite=Strict for stylesheet/image
// subrequests. Bundle the candidate's local assets with the authenticated
// document instead of relaxing the sandbox, issuing bearer URLs or using CORS.
export async function inlinePreviewAssets(html: string, root: string) {
	const patches: Array<{ start: number; end: number; value: string }> = [];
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
			return style
				? data.toString("utf8")
				: "data:" + images[ext] + ";base64," + data.toString("base64");
		} catch {
			return;
		}
	}
	const tree = fromHtml(html);
	const nodes: Element[] = [];
	function walk(node: Root | Element) {
		for (const c of node.children) {
			if (c.type !== "element") continue;
			if (
				c.tagName === "link" ||
				c.tagName === "img" ||
				(c.tagName === "source" &&
					node.type === "element" &&
					node.tagName === "picture")
			)
				nodes.push(c);
			else walk(c);
		}
	}
	walk(tree);
	// Reserve the byte budget for layout before considering photos.
	for (const node of nodes.sort(
		(a, b) => Number(b.tagName === "link") - Number(a.tagName === "link"),
	)) {
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start === undefined || end === undefined) continue;
		const p = node.properties;
		const raw = html.slice(start, end);
		if (node.tagName === "link") {
			if (
				!String(p.rel).split(/[ ,]+/).includes("stylesheet") ||
				p.disabled ||
				(p.media && p.media !== "all")
			)
				continue;
			const css = await load(p.href, true);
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
					css.replace(/<\/style/gi, "\\3c /style") +
					"</style>",
			});
		} else if (node.tagName === "source") {
			// Let the <img> fallback choose the task-local original, not a public srcset.
			if (p.srcSet) patches.push({ start, end, value: "" });
		} else {
			const image = await load(p.src, false);
			if (!image) continue;
			const value = raw
				.replace(/\s+srcset\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
				.replace(
					/(\s+src\s*=\s*)(?:"[^"]*"|'[^']*')/i,
					(_m, key) => key + '"' + image + '"',
				);
			patches.push({ start, end, value });
		}
	}
	let last = 0;
	const parts: string[] = [];
	for (const patch of patches.sort((a, b) => a.start - b.start)) {
		if (patch.start < last) continue;
		parts.push(html.slice(last, patch.start), patch.value);
		last = patch.end;
	}
	return parts.join("") + html.slice(last);
}
