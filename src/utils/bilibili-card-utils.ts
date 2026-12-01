import type { Element, Root, RootContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import { h } from "hastscript";
import { visit } from "unist-util-visit";

const BVID_PATTERN = /^(BV[0-9A-Za-z]{10}|av\d+)$/i;

export interface BilibiliCardProperties {
	bvid?: string;
	url?: string;
	title?: string;
	author?: string;
	cover?: string;
	duration?: string;
	badge?: string;
	desc?: string;
	views?: string;
	danmaku?: string;
}

export function extractBilibiliVideoId(
	properties?: Record<string, unknown>,
): string {
	const rawId =
		typeof properties?.bvid === "string" ? properties.bvid.trim() : "";
	if (BVID_PATTERN.test(rawId)) {
		return rawId.startsWith("bv") ? `BV${rawId.slice(2)}` : rawId;
	}
	const rawUrl =
		typeof properties?.url === "string" ? properties.url.trim() : "";
	const match = /bilibili\.com\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i.exec(rawUrl);
	if (match) {
		const id = match[1];
		return id.startsWith("bv") ? `BV${id.slice(2)}` : id;
	}
	return "";
}

function normalizeHttpsUrl(raw: unknown): string {
	if (typeof raw !== "string") return "";
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("//")) return `https:${trimmed}`;
	if (trimmed.startsWith("http://")) return `https://${trimmed.slice(7)}`;
	if (trimmed.startsWith("https://")) return trimmed;
	return "";
}

export function BilibiliCardComponent(
	properties: Record<string, unknown>,
	children?: RootContent[],
): Element {
	if (Array.isArray(children) && children.length !== 0) {
		return h("div", { class: "hidden" }, [
			'Invalid directive. ("bilibili" directive must be leaf type "::bilibili{bvid=\\"BV...\\" title=\\"...\\"}")',
		]);
	}

	const videoId = extractBilibiliVideoId(properties);
	const title =
		typeof properties?.title === "string" ? properties.title.trim() : "";
	if (!videoId || !title) {
		return h("div", { class: "hidden" }, [
			'Invalid bilibili card. ("bvid" and "title" attributes are required)',
		]);
	}

	const href = `https://www.bilibili.com/video/${videoId}/`;
	const cover = normalizeHttpsUrl(properties?.cover);
	const author =
		typeof properties?.author === "string" ? properties.author.trim() : "";
	const duration =
		typeof properties?.duration === "string" ? properties.duration.trim() : "";
	const badge =
		typeof properties?.badge === "string" ? properties.badge.trim() : "";
	const desc =
		typeof properties?.desc === "string" ? properties.desc.trim() : "";
	const views =
		typeof properties?.views === "string" ? properties.views.trim() : "";
	const danmaku =
		typeof properties?.danmaku === "string" ? properties.danmaku.trim() : "";

	const coverNode = cover
		? h("div", { class: "bc-cover" }, [
				h("img", {
					src: cover,
					alt: title,
					loading: "lazy",
					decoding: "async",
					referrerpolicy: "no-referrer",
					"data-no-gallery": "true",
				}),
				...(badge ? [h("span", { class: "bc-badge" }, badge)] : []),
				h("span", { class: "bc-play", "aria-hidden": "true" }),
				...(duration ? [h("span", { class: "bc-duration" }, duration)] : []),
			])
		: null;

	const metaItems = [
		...(author
			? [
					h("span", { class: "bc-author" }, [
						h("span", { class: "bc-up-badge" }, "UP"),
						h("span", { class: "bc-author-name" }, author),
					]),
				]
			: []),
		...(views ? [h("span", { class: "bc-stat bc-views" }, views)] : []),
		...(danmaku ? [h("span", { class: "bc-stat bc-danmaku" }, danmaku)] : []),
		h("span", { class: "bc-brand", "aria-hidden": "true" }),
	];

	const infoNode = h("div", { class: "bc-info" }, [
		h("div", { class: "bc-title" }, title),
		...(desc ? [h("div", { class: "bc-desc" }, desc)] : []),
		h("div", { class: "bc-meta" }, metaItems),
	]);

	return h(
		"a",
		{
			class: "card-bilibili no-styling",
			href,
			target: "_blank",
			rel: "noopener noreferrer",
			"data-bilibili-card": "true",
			"data-bvid": videoId,
			"data-video-title": title,
		},
		coverNode ? [coverNode, infoNode] : [infoNode],
	);
}

const escapeHtmlAttr = (value: string): string =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");

export function dynamicBilibiliDetailHtml(html: string): string {
	if (!html.includes("data-bilibili-card")) return html;
	return html.replace(
		/<a\b[^>]*\bdata-bilibili-card(?:=["'][^"']*["'])?[^>]*>[\s\S]*?<\/a>/gi,
		(cardHtml) => {
			const openTag = /^<a\b[^>]*>/i.exec(cardHtml)?.[0];
			if (!openTag) return cardHtml;
			const tree = fromHtml(cardHtml, { fragment: true });
			const node = tree.children[0];
			if (node?.type !== "element" || node.tagName !== "a") return cardHtml;
			const videoId = extractBilibiliVideoId({
				bvid:
					typeof node.properties?.dataBvid === "string"
						? node.properties.dataBvid
						: undefined,
				url:
					typeof node.properties?.href === "string"
						? node.properties.href
						: undefined,
			});
			if (!videoId) return cardHtml;
			let fallbackTitle = "";
			visit(tree, "element", (child) => {
				const cls = child.properties?.className;
				if (
					Array.isArray(cls) &&
					cls.includes("bc-title") &&
					child.children[0]?.type === "text"
				) {
					fallbackTitle = child.children[0].value.trim();
				}
			});
			const title =
				typeof node.properties?.dataVideoTitle === "string" &&
				node.properties.dataVideoTitle
					? node.properties.dataVideoTitle
					: fallbackTitle || "Bilibili video player";
			const paramKey = /^av\d+$/i.test(videoId) ? "aid" : "bvid";
			const paramVal =
				paramKey === "aid" ? videoId.replace(/^av/i, "") : videoId;
			const playerSrc = `https://player.bilibili.com/player.html?isOutside=true&${paramKey}=${encodeURIComponent(paramVal)}&p=1&autoplay=0`;
			return `<div class="bilibili-detail-player" data-bilibili-card="true"><iframe src="${escapeHtmlAttr(playerSrc)}" title="${escapeHtmlAttr(title)}" scrolling="no" frameborder="0" allowfullscreen="true" loading="lazy"></iframe></div>`;
		},
	);
}

interface DirectiveAstNode {
	type: string;
	name?: string;
	attributes?: Record<string, string>;
	children?: unknown[];
	data?: {
		hName?: string;
		hProperties?: Record<string, unknown>;
	};
}

export function remarkLeafBilibiliDirective(): (tree: unknown) => void {
	return (tree: unknown): void => {
		visit(tree as Parameters<typeof visit>[0], (rawNode) => {
			const node = rawNode as unknown as DirectiveAstNode;
			if (
				node.type === "leafDirective" &&
				node.name?.toLowerCase() === "bilibili"
			) {
				node.data ??= {};
				const hast = h("bilibili", node.attributes || {});
				node.data.hName = hast.tagName;
				node.data.hProperties = hast.properties as Record<string, unknown>;
			}
		});
	};
}

export function rehypeBilibiliCard(): (tree: Root) => void {
	return (tree: Root): void => {
		visit(tree, "element", (node, index, parent) => {
			if (node.tagName === "bilibili" && parent && typeof index === "number") {
				parent.children[index] = BilibiliCardComponent(
					(node.properties || {}) as Record<string, unknown>,
					node.children,
				);
			}
		});
	};
}
