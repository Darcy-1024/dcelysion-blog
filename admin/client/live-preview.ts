import { fromHtml } from "hast-util-from-html";
import type { Element, RootContent } from "hast";
import katex from "katex";
import { Marked, type Token, type Tokens } from "marked";
import { frontmatter, inspect, needsPrivateMedia } from "../shared/editor.js";
import { resolveWalineEmoji } from "../../src/utils/waline-emoji.js";
import { offset } from "./compose.js";
import { privateImage } from "./request.js";

export type LivePreviewBlock = {
	index: number;
	start: number;
	end: number;
	kind: "heading" | "paragraph" | "list" | "blockquote" | "callout" | "code" | "table" | "math" | "figure" | "grid" | "extension" | "hr" | "html";
	html: string;
	label?: string;
	needsFullPreview?: boolean;
};

export type LivePreviewResult = {
	title: string;
	missingFrontmatter: boolean;
	isPrivateOrEncrypted: boolean;
	wordCount: number;
	blocks: LivePreviewBlock[];
};

const fullPreview = "需完整预览核验";
const unsupportedHtml = "原始 HTML / MDX 片段（即时预览不执行脚本与组件，需完整预览核验）";
const allowed = new Set(("p br hr h1 h2 h3 h4 h5 h6 blockquote pre code ul ol li dl dt dd table thead tbody tr th td " +
	"strong b em i del s u sub sup kbd mark abbr details summary a img figure figcaption span div input").split(" "));
const voidTags = new Set(["br", "hr"]);
const rawDanger = /<\/?(?:script|style|iframe|frame|object|embed|form|textarea|select|button|link|meta|base|svg|math|template|noscript)\b/i;
const jsxTag = /<\/?[A-Z][\w.$:-]*(?=[\s/>])/;
const callout = /^\[!([a-z][\w-]*)\][ \t]*([^\n]*)(?:\n|$)/i;
const extensionStart = /^(?: {0,3})(?:\$\$|\[grid\][ \t]*$|:{3,}[ \t]*(?:code-group|note|tip|info|warning|caution|danger|important|success|error|abstract|summary|quote|example)\b|::(?:bilibili|github|music|video)\{|\[\^[^\]\n]+\]:|(?:import|export)[ \t]|<(?:[A-Z][\w.$:-]*|[\w]+-[\w-]+)(?=[\s/>])|<>)/m;
const inlineStart = /\$|\[\[|\[\^|:spoiler\[|:(?:weibo|bb|bmoji)_|\{/;

function escapeHtml(value: string) {
	return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

function card(label: string, detail = "") {
	return `<div class="lp-card"><strong>${escapeHtml(label)}</strong>${detail ? `<pre>${escapeHtml(detail.trim().slice(0, 320))}</pre>` : ""}</div>`;
}

function inlineNotice(label: string) {
	return `<span class="lp-inline-note">${escapeHtml(label)}</span>`;
}

function renderMath(expr: string, displayMode: boolean) {
	try {
		const rendered = katex.renderToString(expr, {
			displayMode, output: "mathml", throwOnError: false, strict: "ignore", trust: false, maxExpand: 1000,
		});
		return displayMode ? `<span class="katex-display">${rendered}</span>` : rendered;
	} catch {
		return inlineNotice(`公式 · ${fullPreview}`);
	}
}

function safeLink(href: string) {
	return !/[\x00-\x20\x7f\\]/.test(href) && /^(?:https?:\/\/|mailto:|#|\/(?!\/))/i.test(href);
}

function imageSource(src: string) {
	const mapped = privateImage(src);
	if (!mapped || /[\x00-\x20\x7f\\]/.test(mapped)) return "";
	if (mapped.startsWith("/api/library/")) return mapped;
	try {
		const url = new URL(mapped);
		return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
	} catch {
		return "";
	}
}

function imageWidth(value: string) {
	const ratio = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(value);
	const length = /^(\d+(?:\.\d+)?)(%|px|rem|em|vw|ch)$/.exec(value);
	if (ratio && Number(ratio[2]) <= 0) return "";
	const amount = ratio ? Number(ratio[1]) / Number(ratio[2]) * 100 : Number(length?.[1]);
	if (!Number.isFinite(amount) || amount <= 0) return "";
	const unit = length?.[2] ?? "%";
	return unit === "%" ? `${Math.min(100, Math.max(5, amount))}%` : `clamp(5%, ${amount}${unit}, 100%)`;
}

function stringProperty(node: Element, prop: string) {
	const value = node.properties[prop];
	return typeof value === "string" ? value : "";
}

function previewImage(node: Element, figure: boolean, markFull: () => void) {
	const original = stringProperty(node, "src");
	const src = imageSource(original);
	const alt = stringProperty(node, "alt");
	const directive = /(?:^|[ \t])w-([^\s]+)(?=\s|$)/.exec(alt);
	const width = directive ? imageWidth(directive[1]) : "";
	const caption = stringProperty(node, "title");
	const description = directive ? alt.replace(directive[0], " ").trim() : alt;
	if (!src) {
		markFull();
		const label = /^(?:[\w+.-]+:|\/\/|\\)/.test(original.trim())
			? `已拦截不安全地址 · ${fullPreview}`
			: "图片路径暂不可在即时预览加载，需完整预览核验";
		return figure ? card(label, description) : inlineNotice(label);
	}
	const img = `<img src="${escapeHtml(src)}" alt="${escapeHtml(description)}" referrerpolicy="no-referrer" loading="lazy">`;
	if (!figure) return img;
	return `<figure${width ? ` style="width:${width}"` : ""}>${img}${caption || description ? `<figcaption>${escapeHtml(caption || description)}</figcaption>` : ""}</figure>`;
}

type Extension = Tokens.Generic & {
	kind: LivePreviewBlock["kind"];
	label?: string;
	text?: string;
	variant?: "math" | "container" | "grid" | "spoiler" | "emoji";
	title?: string;
	emojiUrl?: string;
};

// Closing directives inside a fenced example belong to the example.
function enclosed(src: string, opening: string, closer: RegExp) {
	let consumed = opening.length;
	let fence = "";
	for (const match of src.slice(consumed).matchAll(/[^\n]*(?:\n|$)/g)) {
		const line = match[0].trim();
		const marker = /^(`{3,}|~{3,})/.exec(line)?.[0];
		if (!fence && closer.test(line))
			return { raw: src.slice(0, consumed + match[0].length), text: src.slice(opening.length, consumed) };
		if (!fence && marker) fence = marker;
		else if (marker && marker[0] === fence[0] && marker.length >= fence.length && marker === line) fence = "";
		consumed += match[0].length;
	}
}

function blockExtension(src: string): Extension | undefined {
	const math = /^ {0,3}\$\$/.test(src)
		? /^ {0,3}\$\$(?:[ \t]*\n([\s\S]*?)^ {0,3}\$\$|([^\n]+?)\$\$)[ \t]*(?:\n|$)/m.exec(src)
		: null;
	if (math?.index === 0)
		return { type: "lpBlock", kind: "math", raw: math[0], text: (math[1] ?? math[2]).trim(), variant: "math" };
	const grid = /^ {0,3}\[grid\][ \t]*\n/i.exec(src);
	const container = /^ {0,3}(:{3,})[ \t]*(code-group|note|tip|info|warning|caution|danger|important|success|error|abstract|summary|quote|example)\b(?:\[([^\]\n]*)\])?[^\n]*(?:\n|$)/i.exec(src);
	if (grid || container) {
		const section = grid ? enclosed(src, grid[0], /^\[\/grid\]$/i) : enclosed(src, container![0], new RegExp(`^:{${container![1].length}}$`));
		if (!section) return;
		if (grid) return { type: "lpBlock", kind: "grid", ...section, variant: "grid", label: "图片网格 · 最终裁切以完整预览为准" };
		const codeGroup = container![2].toLowerCase() === "code-group";
		return {
			type: "lpBlock", kind: "extension", ...section,
			label: `${codeGroup ? "多标签代码组" : container![3] || container![2]} · ${fullPreview}`,
			variant: codeGroup ? undefined : "container",
		};
	}
	const media = /^ {0,3}::(bilibili|github|music|video)\{([^\n]*)\}[ \t]*(?:\n|$)/i.exec(src);
	if (media) {
		const names = { bilibili: "Bilibili", github: "GitHub", music: "音频", video: "视频" };
		const attrs = Array.from(media[2].matchAll(/([\w-]+)=(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"']+))/g),
			([, key, double, single, plain]) => `${key}=${double ?? single ?? plain}`).join(" · ");
		return { type: "lpBlock", kind: "extension", raw: media[0], label: `${names[media[1].toLowerCase() as keyof typeof names]} · ${fullPreview}`, text: attrs };
	}
	const footnote = /^ {0,3}\[\^([^\]\n]+)\]:[^\n]*(?:\n[ \t]+[^\n]+)*(?:\n|$)/.exec(src);
	if (footnote)
		return { type: "lpBlock", kind: "extension", raw: footnote[0], label: `脚注 ${footnote[1]} · ${fullPreview}` };
	const mdx = /^ {0,3}(?:import[ \t]+(?:["'{*]|[\w$]+[ \t]*(?:,|from\b))|export[ \t]+(?:default\b|const\b|let\b|var\b|function\b|class\b|\{|\*))[^\n]*(?:\n|$)/.exec(src);
	if (mdx) return { type: "lpBlock", kind: "html", raw: mdx[0], label: unsupportedHtml };
}

function inlineExtension(src: string): Extension | undefined {
	const math = /^\$(?![\s$])((?:\\[^\n]|[^\\$`\n])+?)\$(?![\d$])/.exec(src);
	if (math && !/\s$/.test(math[1]) && !/^\d+(?:[.,]\d+)?[,;:]?\s+\p{L}{2,}/u.test(math[1]))
		return { type: "lpInline", kind: "math", raw: math[0], text: math[1], variant: "math" };
	const wiki = /^\[\[([^|\]\n]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
	if (wiki) return { type: "lpInline", kind: "extension", raw: wiki[0], label: `${wiki[2] ?? wiki[1]} · ${fullPreview}` };
	const footnote = /^\[\^([^\]\n]+)\]/.exec(src);
	if (footnote) return { type: "lpInline", kind: "extension", raw: footnote[0], label: `脚注 ${footnote[1]} · ${fullPreview}` };
	const spoiler = /^:spoiler\[([^\]\n]*)\](?:\{title=(?:"([^"\n]*)"|'([^'\n]*)')\})?/.exec(src);
	if (spoiler) return { type: "lpInline", kind: "extension", raw: spoiler[0], text: spoiler[1], title: spoiler[2] ?? spoiler[3], variant: "spoiler" };
	const emojiMatch = /^:((?:weibo|bb|bmoji)_[a-z0-9_]+):/.exec(src);
	if (emojiMatch) {
		const emoji = resolveWalineEmoji(emojiMatch[1]);
		if (emoji) {
			return {
				type: "lpInline",
				kind: "paragraph",
				raw: emojiMatch[0],
				text: emoji.label,
				title: emoji.label,
				emojiUrl: emoji.url,
				variant: "emoji",
			};
		}
	}
	if (src.startsWith("{")) {
		let depth = 0;
		let quote = "";
		for (let i = 0; i < src.length; i++) {
			const char = src[i];
			if (quote) {
				if (char === "\\") i++;
				else if (char === quote) quote = "";
			} else if (char === '"' || char === "'" || char === "`") quote = char;
			else if (char === "{") depth++;
			else if (char === "}" && --depth === 0)
				return { type: "lpInline", kind: "html", raw: src.slice(0, i + 1), label: unsupportedHtml };
		}
	}
}

function tokenKind(token: Token): LivePreviewBlock["kind"] {
	if (token.type === "lpBlock") return (token as Extension).kind;
	if (token.type === "blockquote") return callout.test(token.text) ? "callout" : "blockquote";
	if (token.type === "code" && /^(?:mermaid|plantuml)(?:\s|$)/i.test(token.lang ?? "")) return "extension";
	if (token.type === "paragraph") {
		if (token.tokens?.length === 1 && token.tokens[0].type === "image") return "figure";
		if (token.tokens?.length === 1 && token.tokens[0].type === "lpInline" && /^\[\[/.test(token.raw.trim())) return "extension";
		if (token.tokens?.length === 1 && token.tokens[0].type === "lpInline" && (token.tokens[0] as Extension).kind === "html") return "html";
	}
	switch (token.type) {
		case "heading": case "list": case "code": case "table": case "hr": case "html": return token.type;
		default: return "paragraph";
	}
}

function renderBlocks(bodyText: string) {
	const body = bodyText.replace(/\r\n?/g, "\n");
	const blocks: LivePreviewBlock[] = [];
	let needsFullPreview = false;
	let prefix = "lp-slot-";
	while (body.includes(prefix)) prefix += "-";
	const slots = new Map<string, { opening: string; html: string }>();
	const markFull = () => { needsFullPreview = true; };
	function slot(html: string, block = false) {
		const tag = block ? "div" : "span";
		const key = prefix + slots.size;
		const opening = `<${tag} data-lp-slot="${key}">`;
		slots.set(key, { opening, html });
		return `${opening}</${tag}>`;
	}
	function sanitize(html: string, imagesOnly = false) {
		function serialize(node: RootContent, depth = 0): string {
			if (depth > 80) { markFull(); return ""; }
			if (node.type === "text") return escapeHtml(node.value);
			if (node.type !== "element") return "";
			const { tagName: tag, properties, children } = node;
			const trusted = slots.get(stringProperty(node, "dataLpSlot"));
			// Validate the literal opening tag as well as its decoded HAST property.
			// The generated prefix never appears in the Markdown source.
			if (trusted && node.position && html.startsWith(trusted.opening, node.position.start.offset)) return trusted.html;
			if (!allowed.has(tag)) { markFull(); return inlineNotice(unsupportedHtml); }
			if (voidTags.has(tag)) return `<${tag}>`;
			if (tag === "input") return properties.type === "checkbox" && properties.disabled === true
				? `<input type="checkbox" disabled${properties.checked === true ? " checked" : ""}>` : "";
			if (tag === "img") return previewImage(node, depth === 0, markFull);
			if (tag === "p") {
				const significant = children.filter((child) => child.type !== "text" || child.value.trim());
				if (significant.length === 1 && significant[0].type === "element" && significant[0].tagName === "img")
					return previewImage(significant[0], true, markFull);
			}
			const content = children.map((child) => serialize(child, depth + 1)).join("");
			if (tag === "a") {
				const href = stringProperty(node, "href");
				if (!safeLink(href)) { if (href) markFull(); return content; }
				return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${content}</a>`;
			}
			if (tag === "ol" && typeof properties.start === "number" && Number.isSafeInteger(properties.start))
				return `<ol start="${properties.start}">${content}</ol>`;
			return `<${tag}>${content}</${tag}>`;
		}
		const root = fromHtml(html, { fragment: true });
		if (imagesOnly) {
			const stack = root.children.map((node) => ({ node, depth: 0 })).reverse();
			const images = [];
			while (stack.length) {
				const { node, depth } = stack.pop()!;
				if (depth > 80) { markFull(); continue; }
				if (node.type !== "element" || !allowed.has(node.tagName)) continue;
				if (node.tagName === "img") images.push(previewImage(node, true, markFull));
				else for (let i = node.children.length - 1; i >= 0; i--)
					stack.push({ node: node.children[i], depth: depth + 1 });
			}
			return images.join("");
		}
		return root.children.map((node) => serialize(node)).join("");
	}
	const markdown = new Marked({
		gfm: true, breaks: false,
		extensions: [
			{
				name: "lpBlock", level: "block",
				start: (src) => { const index = src.search(extensionStart); return index < 0 ? undefined : index; },
				tokenizer: blockExtension,
				renderer(value) {
					const token = value as Extension;
					if (token.variant === "math") return slot(renderMath(token.text ?? "", true), true);
					markFull();
					if (token.variant === "container" || token.variant === "grid") {
						const grid = token.variant === "grid";
						const inner = sanitize(this.parser.parse(markdown.lexer(token.text ?? "")), grid);
						return slot(`<div class="${grid ? "lp-grid" : "lp-callout"}"><strong>${escapeHtml(token.label ?? "")}</strong><div>${inner}</div></div>`, true);
					}
					return slot(card(token.label ?? fullPreview, token.text), true);
				},
			},
			{
				name: "lpInline", level: "inline",
				start: (src) => { const index = src.search(inlineStart); return index < 0 ? undefined : index; },
				tokenizer: inlineExtension,
				renderer(value) {
					const token = value as Extension;
					if (token.variant === "math") return slot(renderMath(token.text ?? "", false));
					if (token.variant === "emoji" && token.emojiUrl) {
						const alt = escapeHtml(token.text ?? "表情");
						return slot(`<img class="lp-emoji" src="${escapeHtml(token.emojiUrl)}" alt="${alt}" title="${alt}" referrerpolicy="no-referrer" loading="lazy">`);
					}
					markFull();
					if (token.variant === "spoiler")
						return slot(`<details class="lp-spoiler"><summary>${escapeHtml(token.title || "显示剧透")}</summary><span>${escapeHtml(token.text ?? "")}</span></details>`);
					return slot(inlineNotice(token.label ?? fullPreview));
				},
			},
		],
		renderer: {
			html(token) {
				if (token.block && (rawDanger.test(token.raw) || jsxTag.test(token.raw) || /<\/?[\w]+-[\w-]+\b|<>|<\/>/.test(token.raw))) {
					markFull();
					return slot(card(unsupportedHtml), true);
				}
				return false;
			},
			blockquote(token) {
				const alert = callout.exec(token.text);
				if (!alert) return false;
				const body = this.parser.parse(markdown.lexer(token.text.slice(alert[0].length)));
				return slot(`<div class="lp-callout"><strong>${escapeHtml(alert[2] || alert[1].toUpperCase())}</strong>${sanitize(body)}</div>`, true);
			},
			code(token) {
				const diagram = /^(mermaid|plantuml)(?:\s|$)/i.exec(token.lang ?? "");
				if (!diagram) return false;
				markFull();
				return slot(card(`${diagram[1].toLowerCase() === "mermaid" ? "Mermaid" : "PlantUML"} 图表 · ${fullPreview}`, token.text), true);
			},
		},
	});
	const tokens = markdown.lexer(body);
	let lfStart = 0;
	let start = 0;
	for (const token of tokens) {
		if (!body.startsWith(token.raw, lfStart)) throw new Error("Preview block offsets unavailable");
		const lfEnd = lfStart + token.raw.length;
		// Translate successive spans instead of rescanning the preceding article per block.
		const end = start + offset(bodyText.slice(start, start + token.raw.length * 2), lfEnd - lfStart);
		if (token.type !== "space" && token.type !== "def") {
			needsFullPreview = false;
			slots.clear();
			const html = sanitize(markdown.parser([token]));
			const kind = tokenKind(token);
			blocks.push({ index: blocks.length, start, end, kind, html, needsFullPreview: needsFullPreview || undefined });
		}
		lfStart = lfEnd;
		start = end;
	}
	if (lfStart !== body.length) throw new Error("Preview block offsets incomplete");
	return blocks;
}

export function renderLivePreview(source: string): LivePreviewResult {
	const fm = frontmatter(source);
	const { values } = inspect(source, "posts");
	let isPrivateOrEncrypted = values.draft === true;
	// inspect intentionally omits passwords. Reuse the shared fail-closed privacy check.
	if (fm && !isPrivateOrEncrypted) {
		try { isPrivateOrEncrypted = needsPrivateMedia(source); }
		catch { isPrivateOrEncrypted = true; }
	}
	const bodyStart = fm?.bodyStart ?? 0;
	const body = source.slice(bodyStart);
	let blocks: LivePreviewBlock[];
	try {
		blocks = renderBlocks(body).map((block) => ({ ...block, start: bodyStart + block.start, end: bodyStart + block.end }));
	} catch {
		blocks = [{ index: 0, start: bodyStart, end: source.length, kind: "extension", html: card(`正文暂无法即时渲染 · ${fullPreview}`), needsFullPreview: true }];
	}
	return {
		title: typeof values.title === "string" ? values.title : "",
		missingFrontmatter: !fm,
		isPrivateOrEncrypted,
		wordCount: body.replace(/!\[[^\]]*\]\([^)]*\)|\s/g, "").length,
		blocks,
	};
}

/** Whitespace between blocks belongs to the preceding block. Clamp at the document edges. */
export function findBlockIndexForOffset(blocks: LivePreviewBlock[], caret: number): number {
	if (!blocks.length) return -1;
	let low = 0;
	let high = blocks.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (blocks[mid].start <= caret) low = mid + 1;
		else high = mid;
	}
	return blocks[Math.max(0, low - 1)].index;
}
