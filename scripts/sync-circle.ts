import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList } from "node:net";
import { dirname } from "node:path";
import { aborted, parseArgs } from "node:util";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { friendsConfig } from "../src/config/friendsConfig";
import type { CircleArticle, CircleSnapshot } from "../src/types/circleConfig";
import type { FriendLink } from "../src/types/friendsConfig";

const CONCURRENCY = 6;
const FEED_TIMEOUT = 10_000;
const MAX_BODY = 2 * 1024 * 1024;
const PER_FRIEND = 10;
const TOTAL = 200;

const blocked = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const) {
	blocked.addSubnet(address, prefix, "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3ffe::", 16],
	["3fff::", 20],
] as const) {
	blocked.addSubnet(address, prefix, "ipv6");
}

function webUrl(value: string, base?: URL): URL | undefined {
	const url = value.trim() && URL.parse(value, base);
	if (url && (url.protocol === "http:" || url.protocol === "https:")) {
		return url;
	}
}

async function fetchFeed(
	url: URL,
	signal: AbortSignal,
	redirects = 0,
): Promise<{ xml: string; url: URL }> {
	signal.throwIfAborted();
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	if (/(^|\.)localhost\.?$/i.test(hostname) || url.username || url.password) {
		throw new Error("Forbidden feed host or URL credentials");
	}
	const addresses = await Promise.race([
		lookup(hostname, { all: true }),
		aborted(signal, signal).then(() => {
			throw signal.reason;
		}),
	]);
	if (
		!addresses.length ||
		addresses.some(({ address, family }) =>
			family === 4
				? blocked.check(address, "ipv4")
				: !globalV6.check(address, "ipv6") || blocked.check(address, "ipv6"),
		)
	) {
		throw new Error("Feed hostname resolves to a non-public address");
	}

	const request = url.protocol === "https:" ? httpsRequest : httpRequest;
	const response = await new Promise<import("node:http").IncomingMessage>(
		(resolve, reject) => {
			const req = request(
				url,
				{
					agent: false,
					signal,
					headers: { "Accept-Encoding": "identity" },
					// Connect only to validated addresses while retaining the HTTP host and TLS SNI.
					lookup: (_hostname, options, callback) => {
						const { address, family } = addresses[0];
						if (options.all) callback(null, addresses);
						else callback(null, address, family);
					},
				},
				resolve,
			);
			req.on("error", reject);
			req.end();
		},
	);
	const status = response.statusCode ?? 0;
	if ([301, 302, 303, 307, 308].includes(status)) {
		response.destroy();
		const next = webUrl(response.headers.location ?? "", url);
		if (!next || redirects >= 5)
			throw new Error("Invalid or excessive redirects");
		return fetchFeed(next, signal, redirects + 1);
	}
	if (
		status < 200 ||
		status >= 300 ||
		Number(response.headers["content-length"]) > MAX_BODY
	) {
		response.destroy();
		throw new Error(
			status < 200 || status >= 300 ? `HTTP ${status}` : "Feed exceeds 2 MB",
		);
	}

	const chunks: Buffer[] = [];
	let bytes = 0;
	for await (const chunk of response as AsyncIterable<Buffer>) {
		bytes += chunk.length;
		if (bytes > MAX_BODY) throw new Error("Feed exceeds 2 MB");
		chunks.push(chunk);
	}
	return { xml: Buffer.concat(chunks, bytes).toString("utf8"), url };
}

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
};

function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[\da-f]+|#\d+|[a-z]+);/gi,
		(entity, value: string) => {
			if (!value.startsWith("#"))
				return Object.hasOwn(entities, value) ? entities[value] : entity;
			const hex = value[1]?.toLowerCase() === "x";
			const code = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
			return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
				? String.fromCodePoint(code)
				: "\uFFFD";
		},
	);
}

function plainText(text: string): string {
	const tags = /<\/?[a-z][\w.:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi;
	return decodeEntities(
		text
			.replace(
				/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g,
				(_, cdata?: string) => cdata ?? "",
			)
			.replace(tags, " "),
	)
		.replace(tags, " ")
		.replace(/\s+/g, " ")
		.trim();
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
	for (const entry of channel.children) {
		if (!named(entry, atom ? "entry" : "item")) continue;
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
				baseUrl(linkElement, baseUrl(entry, feedBase)),
			);
		const title = field("title");
		const updated = date(field("updated"), now);
		const published =
			date(field(atom ? "published" : "pubDate"), now) ??
			date(field("date"), now) ??
			updated;
		if (!title || !link || !published) continue;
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
		});
	}
	return articles.sort(newestFirst).slice(0, PER_FRIEND);
}

async function writeAtomic(target: string, body: string): Promise<void> {
	await mkdir(dirname(target), { recursive: true });
	const temp = `${target}.tmp.${process.pid}`;
	await writeFile(temp, body, "utf8");
	await rename(temp, target);
}

function r2Settings() {
	const required = (key: string) => {
		const value = process.env[key]?.trim();
		if (!value) throw new Error(`R2 upload requires ${key}`);
		return value;
	};
	return {
		endpoint: required("CIRCLE_R2_ENDPOINT"),
		bucket: required("CIRCLE_R2_BUCKET"),
		key: process.env.CIRCLE_R2_KEY?.trim() || "circle/feed-v1.json",
		credentials: {
			accessKeyId: required("CIRCLE_R2_ACCESS_KEY_ID"),
			secretAccessKey: required("CIRCLE_R2_SECRET_ACCESS_KEY"),
		},
	};
}

async function main(): Promise<void> {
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
			? r2Settings()
			: undefined;
	const configured: FriendLink[] = values.friends
		? JSON.parse(await readFile(values.friends, "utf8"))
		: friendsConfig;
	if (!Array.isArray(configured))
		throw new Error("Expected a friends JSON array");
	const feeds = configured.flatMap((friend) => {
		const feed = friend.feed?.trim();
		return friend.enabled && feed ? [{ friend, feed }] : [];
	});
	const now = Date.now();
	const articles: CircleArticle[] = [];
	let active = 0;
	let cursor = 0;
	await Promise.all(
		Array.from({ length: Math.min(CONCURRENCY, feeds.length) }, async () => {
			while (cursor < feeds.length) {
				const { friend, feed } = feeds[cursor++];
				try {
					const url = webUrl(feed);
					if (!url) throw new Error("Expected an HTTP(S) feed URL");
					const result = await fetchFeed(
						url,
						AbortSignal.timeout(FEED_TIMEOUT),
					);
					articles.push(...readArticles(result.xml, result.url, friend, now));
					active++;
				} catch (error) {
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
	await writeAtomic(values.out, body);
	const tencent = values["tencent-out"] || process.env.CIRCLE_TENCENT_OUT;
	if (tencent) await writeAtomic(tencent, body);
	if (r2) {
		const client = new S3Client({
			region: "auto",
			endpoint: r2.endpoint,
			credentials: r2.credentials,
		});
		try {
			await client.send(
				new PutObjectCommand({
					Bucket: r2.bucket,
					Key: r2.key,
					Body: body,
					ContentType: "application/json; charset=utf-8",
					CacheControl: "public, max-age=300, stale-while-revalidate=600",
				}),
			);
		} finally {
			client.destroy();
		}
	}
	console.log(
		"Circle snapshot:",
		latest.length,
		"articles from",
		`${active}/${feeds.length}`,
		"feeds",
	);
}

await main();
