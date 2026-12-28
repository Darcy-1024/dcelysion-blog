import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { friendsConfig } from "../src/config/friendsConfig";
import type { CircleArticle, CircleSnapshot } from "../src/types/circleConfig";
import type { FriendLink } from "../src/types/friendsConfig";
import { siteKey } from "../src/utils/site-key";
import {
	fetchPublicText,
	publishSnapshot,
	resolveR2Settings,
	webUrl,
} from "./lib/snapshot-io";

const CONCURRENCY = 6;
const FEED_TIMEOUT = 25_000;
const MAX_BODY = 5 * 1024 * 1024;
const PER_FRIEND = 10;
const TOTAL = 200;

type Element = {
	name: string;
	tag: string;
	start: number;
	end: number;
	children: Element[];
};

// Tokenize without resolving DTDs or external entities, and keep only element structure.
function parseXml(xml: string): Element {
	const root: Element = {
		name: "",
		tag: "",
		start: 0,
		end: xml.length,
		children: [],
	};
	const stack = [root];
	const tokens =
		/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w.:-]+)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>|[^<]+/gy;
	let end = 0;
	for (const match of xml.matchAll(tokens)) {
		const [tag, close, name] = match;
		end = match.index + tag.length;
		if (!name) continue;
		const parent = stack[stack.length - 1];
		if (close) {
			if (parent.name !== name) throw new Error("Mismatched XML element");
			parent.end = match.index;
			stack.pop();
		} else {
			const element = { name, tag, start: end, end, children: [] };
			parent.children.push(element);
			if (!tag.endsWith("/>")) stack.push(element);
		}
	}
	if (end !== xml.length || stack.length !== 1 || root.children.length !== 1) {
		throw new Error("Invalid feed XML or unsupported declaration");
	}
	return root.children[0];
}

const entities: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ldquo: "\u201C",
	rdquo: "\u201D",
	lsquo: "\u2018",
	rsquo: "\u2019",
	mdash: "\u2014",
	ndash: "\u2013",
	hellip: "\u2026",
};

function decodeEntities(text: string): string {
	let current = text;
	for (let pass = 0; pass < 3; pass++) {
		const decoded = current.replace(
			/&(#x[\da-f]+|#\d+|[a-z]+);/gi,
			(entity, value: string) => {
				if (!value.startsWith("#")) {
					const key = value.toLowerCase();
					return Object.hasOwn(entities, key) ? entities[key] : entity;
				}
				const hex = value[1]?.toLowerCase() === "x";
				const code = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
				return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
					? String.fromCodePoint(code)
					: "\uFFFD";
			},
		);
		if (decoded === current) break;
		current = decoded;
	}
	return current;
}

const htmlTags = /<\/?[a-z][\w.:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi;

function plainText(text: string): string {
	let value = text.replace(
		/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g,
		(_, cdata?: string) => cdata ?? "",
	);
	for (let pass = 0; pass < 3; pass++) {
		const next = decodeEntities(value)
			.replace(htmlTags, " ")
			.replace(/\s+/g, " ");
		if (next === value) break;
		value = next;
	}
	return value.trim();
}

function attr(element: Element, name: string): string {
	for (const [, key, quoted] of element.tag.matchAll(
		/(?<=\s)([\w.:-]+)\s*=\s*("[^"]*"|'[^']*')/g,
	)) {
		if (key === name) return decodeEntities(quoted.slice(1, -1));
	}
	return "";
}

function named(element: Element, name: string): boolean {
	return element.name === name || element.name.endsWith(`:${name}`);
}

function baseUrl(element: Element, base: URL): URL {
	return webUrl(attr(element, "xml:base"), base) ?? base;
}

function imageUrl(src: string, width: string, height: string, base: URL) {
	const pixel = /^1(?:\.0+)?(?:px)?$/i;
	if (!pixel.test(width.trim()) && !pixel.test(height.trim())) {
		return webUrl(src, base);
	}
}

function mediaCover(elements: Element[], base: URL): URL | undefined {
	for (const element of elements) {
		let cover: URL | undefined;
		if (element.name === "media:group") {
			cover = mediaCover(element.children, baseUrl(element, base));
		} else if (
			element.name === "media:thumbnail" ||
			(element.name === "media:content" &&
				(attr(element, "medium").toLowerCase() === "image" ||
					/^image\//i.test(attr(element, "type"))))
		) {
			cover = imageUrl(
				attr(element, "url"),
				attr(element, "width"),
				attr(element, "height"),
				baseUrl(element, base),
			);
		}
		if (cover) return cover;
	}
}

function htmlCover(html: string, base: URL): URL | undefined {
	const unwrapped = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
	const markup = /<[a-z!/]/i.test(unwrapped)
		? unwrapped
		: decodeEntities(unwrapped);
	for (const [tag] of markup.matchAll(
		/<!--[\s\S]*?-->|<img(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi,
	)) {
		if (tag.startsWith("<!--")) continue;
		const attrs = new Map<string, string>();
		for (const [, name, double, single, bare] of tag.matchAll(
			/\s([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g,
		)) {
			attrs.set(name.toLowerCase(), decodeEntities(double ?? single ?? bare));
		}
		const src = attrs.get("src")?.trim() ?? "";
		const cover = imageUrl(
			!src || /^data:/i.test(src) ? (attrs.get("data-src") ?? "") : src,
			attrs.get("width") ?? "",
			attrs.get("height") ?? "",
			base,
		);
		if (cover) return cover;
	}
}

function date(value: string, now: number): string | undefined {
	const timestamp = Date.parse(value);
	if (Number.isFinite(timestamp)) {
		return new Date(Math.min(timestamp, now)).toISOString();
	}
}

function newestFirst(a: CircleArticle, b: CircleArticle): number {
	return Date.parse(b.published) - Date.parse(a.published);
}

function readArticles(
	xml: string,
	url: URL,
	friend: FriendLink,
	now: number,
): CircleArticle[] {
	const root = parseXml(xml);
	const atom = named(root, "feed");
	const channel = atom
		? root
		: root.children.find((child) => named(child, "channel"));
	if (!channel || (!atom && !named(root, "rss")))
		throw new Error("Expected RSS or Atom");
	const rootBase = baseUrl(root, url);
	const feedBase = atom ? rootBase : baseUrl(channel, rootBase);
	const articles: CircleArticle[] = [];
	const entries = channel.children.filter((entry) =>
		named(entry, atom ? "entry" : "item"),
	);
	for (const entry of entries) {
		const entryBase = baseUrl(entry, feedBase);
		const children = (name: string) =>
			entry.children.filter((child) => named(child, name));
		const content = (element: Element) => xml.slice(element.start, element.end);
		const field = (name: string) => {
			const [element] = children(name);
			return element ? plainText(content(element)) : "";
		};
		const linkElement = children("link").find(
			(link) => !atom || ["", "alternate"].includes(attr(link, "rel")),
		);
		const link =
			linkElement &&
			webUrl(
				atom ? attr(linkElement, "href") : plainText(content(linkElement)),
				baseUrl(linkElement, entryBase),
			);
		const title = field("title");
		const updated = date(field("updated"), now);
		const published =
			date(field(atom ? "published" : "pubDate"), now) ??
			date(field("date"), now) ??
			updated;
		if (!title || !link || !published) continue;
		// Without an xml:base, relative images are relative to the article.
		const coverBase = entryBase === url ? link : entryBase;
		let cover = mediaCover(entry.children, coverBase);
		for (const element of children("enclosure")) {
			if (cover) break;
			if (/^image\//i.test(attr(element, "type"))) {
				cover = imageUrl(
					attr(element, "url"),
					attr(element, "width"),
					attr(element, "height"),
					baseUrl(element, coverBase),
				);
			}
		}
		for (const name of atom
			? ["content", "summary"]
			: ["encoded", "description"]) {
			if (cover) break;
			const [element] = children(name);
			if (element)
				cover = htmlCover(content(element), baseUrl(element, coverBase));
		}
		articles.push({
			id: createHash("sha256").update(link.href).digest("hex").slice(0, 16),
			title: Array.from(title).slice(0, 160).join(""),
			summary: Array.from(
				atom
					? field("summary") || field("content")
					: field("description") || field("encoded"),
			)
				.slice(0, 180)
				.join(""),
			link: link.href,
			published,
			updated: updated ?? published,
			author: friend.title,
			siteUrl: friend.siteurl,
			avatar: friend.imgurl,
			...(cover ? { cover: cover.href } : {}),
		});
	}
	if (entries.length && !articles.length)
		throw new Error(
			"Feed entries are missing a title, link, or publication date",
		);
	return articles.sort(newestFirst).slice(0, PER_FRIEND);
}

async function fetchFeed(url: URL) {
	const signal = AbortSignal.timeout(FEED_TIMEOUT);
	const options = { maxBytes: MAX_BODY };
	try {
		return await fetchPublicText(url, signal, options);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (
			signal.aborted ||
			code === undefined ||
			!["EAI_AGAIN", "ECONNRESET", "ETIMEDOUT", "EPIPE"].includes(code)
		)
			throw error;
		await sleep(250, undefined, { signal });
		return fetchPublicText(url, signal, options);
	}
}

async function readPrevious(
	path: string,
): Promise<Map<string, CircleArticle[]>> {
	const previous = new Map<string, CircleArticle[]>();
	const body = await readFile(path, "utf8").catch((error) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	});
	if (body === undefined) return previous;
	const snapshot: CircleSnapshot = JSON.parse(body);
	for (const article of snapshot.articles) {
		if (typeof article.cover !== "string" || !webUrl(article.cover)) {
			delete article.cover;
		}
		const key = siteKey(article.siteUrl);
		const group = previous.get(key);
		if (group) group.push(article);
		else previous.set(key, [article]);
	}
	return previous;
}

async function main(): Promise<void> {
	const started = performance.now();
	const { values } = parseArgs({
		options: {
			friends: { type: "string" },
			out: { type: "string", default: "src/data/external/circle.json" },
			"tencent-out": { type: "string" },
			"upload-r2": { type: "boolean" },
		},
	});
	const r2 =
		values["upload-r2"] || process.env.CIRCLE_R2_UPLOAD === "1"
			? resolveR2Settings("CIRCLE", "circle/feed-v1.json")
			: undefined;
	const configured: FriendLink[] = values.friends
		? JSON.parse(await readFile(values.friends, "utf8"))
		: friendsConfig;
	if (!Array.isArray(configured))
		throw new Error("Expected a friends JSON array");
	const keys = new Set<string>();
	const feeds = configured.flatMap((friend, index) => {
		if (
			!friend ||
			typeof friend.siteurl !== "string" ||
			!webUrl(friend.siteurl) ||
			typeof friend.title !== "string" ||
			!friend.title.trim() ||
			typeof friend.imgurl !== "string" ||
			(friend.feed !== undefined && typeof friend.feed !== "string")
		)
			throw new Error(`Invalid friend configuration at index ${index}`);
		const key = siteKey(friend.siteurl);
		if (keys.has(key)) throw new Error(`Duplicate friend siteKey: ${key}`);
		keys.add(key);
		const feed = friend.feed?.trim();
		return friend.enabled === true && feed ? [{ friend, feed, key }] : [];
	});
	const now = Date.now();
	const articles: CircleArticle[] = [];
	const failedKeys: string[] = [];
	let active = 0;
	let cursor = 0;
	await Promise.all(
		Array.from({ length: Math.min(CONCURRENCY, feeds.length) }, async () => {
			while (cursor < feeds.length) {
				const { friend, feed, key } = feeds[cursor++];
				try {
					const url = webUrl(feed);
					if (!url) throw new Error("Expected an HTTP(S) feed URL");
					const result = await fetchFeed(url);
					articles.push(...readArticles(result.text, result.url, friend, now));
					active++;
				} catch (error) {
					failedKeys.push(key);
					console.warn(
						"Skipped feed for",
						friend.title,
						"-",
						error instanceof Error ? error.message : error,
					);
				}
			}
		}),
	);
	if (feeds.length && !active) {
		throw new Error(
			`All ${feeds.length} configured feeds failed; snapshot unchanged`,
		);
	}
	let fallback = 0;
	if (failedKeys.length) {
		const previous = await readPrevious(values.out);
		for (const key of failedKeys) {
			const group = previous.get(key);
			if (!group) continue;
			articles.push(...group.sort(newestFirst).slice(0, PER_FRIEND));
			fallback++;
		}
	}
	const ids = new Set<string>();
	const latest = articles
		.sort(newestFirst)
		.filter(({ id }) => {
			if (ids.has(id)) return false;
			ids.add(id);
			return true;
		})
		.slice(0, TOTAL);
	const snapshot: CircleSnapshot = {
		version: 1,
		generatedAt: new Date(now).toISOString(),
		stats: { friends: feeds.length, active, articles: latest.length },
		articles: latest,
	};
	const body = `${JSON.stringify(snapshot, null, "\t")}\n`;
	const published = await publishSnapshot({
		out: values.out,
		tencentOut: values["tencent-out"] || process.env.CIRCLE_TENCENT_OUT,
		r2,
		body,
	});
	console.log(
		`Circle snapshot: live=${active} fallback=${fallback} failed=${failedKeys.length - fallback} articles=${latest.length} elapsedMs=${Math.round(performance.now() - started)} publish=${JSON.stringify(published)}`,
	);
}

await main();
