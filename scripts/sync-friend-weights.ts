import { readFile } from "node:fs/promises";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Element, RootContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import {
	ErrorLevel,
	XMLToSitemapIndexStream,
	XMLToSitemapItemStream,
} from "sitemap";
import { friendsConfig } from "../src/config/friendsConfig";
import type {
	FriendLink,
	FriendWeightEntry,
	FriendWeightsSnapshot,
} from "../src/types/friendsConfig";
import { siteKey } from "../src/utils/site-key";
import {
	fetchPublicText,
	HttpStatusError,
	publishSnapshot,
	resolveR2Settings,
	webUrl,
} from "./lib/snapshot-io";

const REQUEST_TIMEOUT = 25_000;
const SITE_TIMEOUT = 180_000;
const CONCURRENCY = 2;

type RequestText = (url: URL) => ReturnType<typeof fetchPublicText>;
type ObservedWeight = Extract<
	FriendWeightEntry,
	{ source: "live" | "previous" }
>;

function isTransientNetworkError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	if (error instanceof HttpStatusError) return false;
	if (
		error.name === "TimeoutError" ||
		error.name === "AbortError" ||
		error.message === "aborted"
	)
		return true;
	const code = (error as NodeJS.ErrnoException).code;
	return (
		code === "ECONNRESET" ||
		code === "ETIMEDOUT" ||
		code === "EPIPE" ||
		code === "UND_ERR_SOCKET"
	);
}

function siteRequest(
	signal: AbortSignal,
	deadline: number,
	httpAgent: HttpAgent,
	httpsAgent: HttpsAgent,
): RequestText {
	return async (url) => {
		for (const retry of [false, true]) {
			signal.throwIfAborted();
			let response: Awaited<ReturnType<typeof fetchPublicText>>;
			try {
				response = await fetchPublicText(
					url,
					AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT)]),
					{ allowRateLimit: true, httpAgent, httpsAgent },
				);
			} catch (error) {
				if (
					!retry &&
					!signal.aborted &&
					isTransientNetworkError(error) &&
					deadline - performance.now() > 2_000
				) {
					await sleep(1_000, undefined, { signal });
					continue;
				}
				throw error;
			}
			if (response.status === 206) throw new Error("Partial HTTP response");
			if (response.status !== 429) return response;
			if (retry) break;
			const header = response.headers["retry-after"]?.trim();
			const delay = header
				? /^\d+$/.test(header)
					? Number(header) * 1_000
					: Math.max(0, Date.parse(header) - Date.now())
				: 1_000;
			if (!Number.isFinite(delay) || delay >= deadline - performance.now()) {
				throw new Error(
					"HTTP 429: Retry-After is invalid or exceeds the site budget",
				);
			}
			await sleep(delay, undefined, { signal });
		}
		throw new HttpStatusError(429);
	};
}

function detailPath(url: URL, site: URL, prefix: string): string | undefined {
	const path = url.pathname.replace(/\/+$/, "");
	if (url.origin === site.origin && path.startsWith(prefix)) return path;
}

async function sitemapCount(
	site: URL,
	prefix: string,
	request: RequestText,
	signal: AbortSignal,
): Promise<number> {
	const first = await request(new URL("/sitemap-index.xml", site)).catch(
		(error) => {
			if (
				!(error instanceof HttpStatusError) ||
				![404, 410].includes(error.status)
			)
				throw error;
			return request(new URL("/sitemap-0.xml", site));
		},
	);
	const seen = new Set([first.url.href]);
	const paths = new Set<string>();
	const options = { level: ErrorLevel.THROW, logger: false } as const;

	async function collect({
		text,
		url,
	}: Awaited<ReturnType<RequestText>>): Promise<void> {
		if (url.origin !== site.origin)
			throw new Error("Sitemap is not on the friend site");
		const root = text.trimStart().replace(/^<\?xml[^?]*\?>\s*/, "");
		if (/^<sitemapindex[\s>]/.test(root)) {
			const children: URL[] = [];
			await pipeline(
				[text],
				new XMLToSitemapIndexStream(options),
				async (items) => {
					for await (const { url: location } of items) {
						const child = webUrl(location);
						if (!child || child.origin !== site.origin)
							throw new Error("Invalid sitemap index entry");
						children.push(child);
					}
				},
				{ signal },
			);
			if (!children.length) throw new Error("Empty sitemap index");
			for (const child of children) {
				if (seen.has(child.href))
					throw new Error("Repeated sitemap index entry");
				seen.add(child.href);
				await collect(await request(child));
			}
		} else if (/^<urlset[\s>]/.test(root)) {
			await pipeline(
				[text],
				new XMLToSitemapItemStream(options),
				async (items) => {
					for await (const { url: location } of items) {
						const article = webUrl(location);
						if (!article) throw new Error("Invalid sitemap URL");
						const path = detailPath(article, site, prefix);
						if (path) paths.add(path);
					}
				},
				{ signal },
			);
		} else {
			throw new Error("Expected a sitemap index or URL set");
		}
	}

	await collect(first);
	return paths.size;
}

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Expected a JSON object");
	}
	return value as Record<string, unknown>;
}

function list(value: unknown, label: string): unknown[] {
	if (!Array.isArray(value)) throw new Error(`Expected ${label} array`);
	return value;
}

function endpoint(path: string, base: URL): URL {
	const url = webUrl(path, base);
	if (!url) throw new Error(`Invalid HTTP(S) endpoint: ${path}`);
	return url;
}

async function json(request: RequestText, url: URL): Promise<unknown> {
	return JSON.parse((await request(url)).text);
}

async function countPages(
	url: URL,
	request: RequestText,
	fields: { items: string; cursor: string; query: string },
	itemId: (value: unknown) => string | undefined,
): Promise<number> {
	const ids = new Set<string>();
	const cursors = new Set<string>();
	while (true) {
		const page = object(await json(request, url));
		for (const item of list(page[fields.items], fields.items)) {
			const id = itemId(item);
			if (id !== undefined) ids.add(id);
		}
		const cursor = page[fields.cursor];
		if (cursor === undefined || cursor === null || cursor === "")
			return ids.size;
		if (typeof cursor !== "string" || cursors.has(cursor))
			throw new Error("Invalid or repeated pagination cursor");
		cursors.add(cursor);
		url.searchParams.set(fields.query, cursor);
	}
}

function* elements(nodes: RootContent[]): Generator<Element> {
	for (const node of nodes) {
		if (node.type !== "element") continue;
		yield node;
		yield* elements(node.children);
	}
}

function visibleText(nodes: RootContent[]): string {
	return nodes
		.map((node) => {
			if (node.type === "text") return node.value;
			if (
				node.type === "element" &&
				!["script", "style", "template"].includes(node.tagName)
			)
				return visibleText(node.children);
			return "";
		})
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}

// Astro island props wrap scalars and objects in [0, value].
function astroValue(value: unknown): unknown {
	if (!Array.isArray(value) || value[0] !== 0)
		throw new Error("Unrecognized Astro memos property");
	return value[1];
}

function memosConfig(
	html: string,
): { apiUrl: string; parent?: string } | undefined {
	const root = fromHtml(html);
	for (const node of elements(root.children)) {
		if (
			node.tagName !== "astro-island" ||
			typeof node.properties.props !== "string"
		)
			continue;
		const props = object(JSON.parse(node.properties.props));
		if (!Object.hasOwn(props, "memos")) continue;
		const value = astroValue(props.memos);
		if (value == null) continue;
		const config = object(value);
		const enabled = astroValue(config.enable);
		if (enabled === false) continue;
		const apiUrl = astroValue(config.apiUrl);
		const parent =
			config.parent === undefined ? undefined : astroValue(config.parent);
		if (
			enabled !== true ||
			typeof apiUrl !== "string" ||
			!apiUrl ||
			(parent != null && typeof parent !== "string")
		) {
			throw new Error("Incomplete Memos configuration");
		}
		return { apiUrl, parent: parent ?? undefined };
	}
}

async function standardMoments(
	site: URL,
	request: RequestText,
): Promise<number> {
	const dynamic = await request(new URL("/dynamic/", site));
	if (dynamic.url.pathname.replace(/\/$/, "") !== "/dynamic")
		throw new Error("Unexpected dynamic page redirect");
	const memos = memosConfig(dynamic.text);
	if (!memos) {
		return list(
			await json(request, new URL("/api/dynamic.json", site)),
			"dynamic",
		).length;
	}
	const url = endpoint(memos.apiUrl, dynamic.url);
	url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/v1/memos`;
	url.searchParams.set("pageSize", "100");
	if (memos.parent) url.searchParams.set("parent", memos.parent);
	return countPages(
		url,
		request,
		{ items: "memos", cursor: "nextPageToken", query: "pageToken" },
		(item) => {
			const { name, creator, state } = object(item);
			if (
				typeof name !== "string" ||
				!name ||
				(state !== "NORMAL" && state !== "ARCHIVED") ||
				(memos.parent && typeof creator !== "string")
			) {
				throw new Error("Incomplete Memos entry");
			}
			if (state === "NORMAL" && (!memos.parent || creator === memos.parent))
				return name;
		},
	);
}

async function koharuMoments(
	site: URL,
	probe: Extract<FriendLink["weightProbe"], { type: "koharu" }>,
	request: RequestText,
): Promise<number> {
	const base = endpoint(probe.suiteApiUrl, site);
	const payload = await json(request, new URL("/api/v1/channels", base));
	const channels = list(object(payload).items, "items");
	if (!channels.some((channel) => object(channel).id === probe.channelId))
		throw new Error("Configured Suite channel was not found");
	const url = new URL("/api/v1/messages", base);
	url.searchParams.set("channel", probe.channelId);
	url.searchParams.set("limit", "100");
	return countPages(
		url,
		request,
		{ items: "items", cursor: "nextCursor", query: "cursor" },
		(item) => {
			const { id } = object(item);
			if (typeof id !== "string" || !id)
				throw new Error("Missing Suite message ID");
			return id;
		},
	);
}

async function nuxtArticles(
	site: URL,
	path: string,
	request: RequestText,
): Promise<number> {
	const { text, url } = await request(endpoint(path, site));
	const root = fromHtml(text);
	const totals = new Set(
		Array.from(
			visibleText(root.children).matchAll(/(\d+)\s*\u7bc7\u6587\u6863/g),
			([, count]) => Number(count),
		),
	);
	const articles = new Set<string>();
	for (const node of elements(root.children)) {
		if (node.tagName !== "a" || typeof node.properties.href !== "string")
			continue;
		const link = webUrl(node.properties.href, url);
		const detail = link && detailPath(link, site, "/blog/");
		if (detail) articles.add(detail);
	}
	if (totals.size !== 1 || !totals.has(articles.size))
		throw new Error("Archive total does not match distinct /blog/ links");
	return articles.size;
}

function sectionCounts(nodes: RootContent[], section: string): number[] {
	return nodes.flatMap((node) => {
		if (
			node.type !== "element" ||
			["script", "style", "template"].includes(node.tagName)
		)
			return [];
		const nested = sectionCounts(node.children, section);
		if (nested.length) return nested;
		const text = visibleText(node.children);
		if (!text.startsWith(section)) return [];
		const counts = [
			...text.slice(section.length).matchAll(/\u5171\s*(\d+)\s*\u7bc7/g),
		];
		return counts.length === 1 ? [Number(counts[0][1])] : [];
	});
}

async function nuxtMoments(
	site: URL,
	path: string,
	sections: string[],
	request: RequestText,
): Promise<number> {
	const { text } = await request(endpoint(path, site));
	const root = fromHtml(text);
	let total = 0;
	if (!sections.length) throw new Error("Expected configured moments sections");
	for (const section of sections) {
		const counts = sectionCounts(root.children, section);
		if (counts.length !== 1 || !isCount(counts[0]))
			throw new Error(`Missing or ambiguous moments count for ${section}`);
		total += counts[0];
	}
	return total;
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

async function readPrevious(
	path: string,
): Promise<Map<string, ObservedWeight>> {
	const previous = new Map<string, ObservedWeight>();
	let snapshot: unknown;
	try {
		snapshot = JSON.parse(await readFile(path, "utf8"));
	} catch (error) {
		if (
			error instanceof SyntaxError ||
			(error as NodeJS.ErrnoException).code === "ENOENT"
		)
			return previous;
		throw error;
	}
	if (!snapshot || typeof snapshot !== "object") return previous;
	const { version, generatedAt, friends } =
		snapshot as Partial<FriendWeightsSnapshot>;
	if (version !== 1 || !isTimestamp(generatedAt) || !Array.isArray(friends))
		return previous;
	for (const row of friends) {
		if (
			row &&
			typeof row.siteUrl === "string" &&
			(row.source === "live" || row.source === "previous") &&
			isCount(row.articles) &&
			isCount(row.moments) &&
			isCount(row.weight) &&
			row.weight === row.articles + row.moments &&
			isTimestamp(row.countedAt)
		) {
			const { siteUrl, weight, articles, moments, countedAt, source } = row;
			previous.set(siteKey(siteUrl), {
				siteUrl,
				weight,
				articles,
				moments,
				countedAt,
				source,
			});
		}
	}
	return previous;
}

async function countFriend(
	friend: FriendLink,
	previous: ObservedWeight | undefined,
	nowIso: string,
): Promise<FriendWeightEntry> {
	const signal = AbortSignal.timeout(SITE_TIMEOUT);
	const deadline = performance.now() + SITE_TIMEOUT;
	const httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 2 });
	const httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 2 });
	const request = siteRequest(signal, deadline, httpAgent, httpsAgent);
	const probe = friend.weightProbe;
	const siteUrl = friend.siteurl;
	let stage = "articles";
	try {
		const site = webUrl(siteUrl);
		if (!site) throw new Error("Invalid friend site URL");
		const articles =
			probe?.type === "nuxt-moments"
				? await nuxtArticles(site, probe.archivesPath, request)
				: await sitemapCount(
						site,
						probe?.type === "koharu" ? "/post/" : "/posts/",
						request,
						signal,
					);
		stage = "moments";
		const moments =
			probe?.type === "nuxt-moments"
				? await nuxtMoments(site, probe.momentsPath, probe.sections, request)
				: probe?.type === "koharu"
					? await koharuMoments(site, probe, request)
					: await standardMoments(site, request);
		const weight = articles + moments;
		signal.throwIfAborted();
		if (performance.now() >= deadline) throw new Error("Site budget exhausted");
		if (!isCount(weight)) throw new Error("Invalid combined count");
		return {
			siteUrl,
			weight,
			articles,
			moments,
			countedAt: nowIso,
			source: "live",
		};
	} catch (error) {
		const fallback: FriendWeightEntry = previous
			? { ...previous, siteUrl, source: "previous" }
			: {
					siteUrl,
					weight: friend.weight,
					articles: null,
					moments: null,
					countedAt: null,
					source: "baseline",
				};
		console.warn(
			"Friend weight:",
			friend.title,
			"-",
			stage,
			"-",
			error instanceof Error ? error.message : error,
			"- fallback:",
			fallback.source,
		);
		return fallback;
	} finally {
		httpAgent.destroy();
		httpsAgent.destroy();
	}
}

async function main(): Promise<void> {
	const started = performance.now();
	const { values } = parseArgs({
		options: {
			friends: { type: "string" },
			out: { type: "string", default: "src/data/external/friend-weights.json" },
			"tencent-out": { type: "string" },
			"upload-r2": { type: "boolean" },
		},
	});
	const r2 =
		values["upload-r2"] || process.env.FRIEND_WEIGHTS_R2_UPLOAD === "1"
			? resolveR2Settings("FRIEND_WEIGHTS", "friends/friend-weights.json")
			: undefined;
	const configured: FriendLink[] = values.friends
		? JSON.parse(await readFile(values.friends, "utf8"))
		: friendsConfig;
	if (!Array.isArray(configured))
		throw new Error("Expected a friends JSON array");
	const keys = new Set<string>();
	const enabled = configured.flatMap((friend) => {
		const key = siteKey(friend.siteurl);
		if (keys.has(key)) throw new Error(`Duplicate friend siteKey: ${key}`);
		keys.add(key);
		return friend.enabled === true ? [{ friend, key }] : [];
	});
	const previous = await readPrevious(values.out);
	const nowIso = new Date().toISOString();
	const friends: FriendWeightEntry[] = [];
	let cursor = 0;
	await Promise.all(
		Array.from({ length: Math.min(CONCURRENCY, enabled.length) }, async () => {
			while (cursor < enabled.length) {
				const index = cursor++;
				const { friend, key } = enabled[index];
				friends[index] = await countFriend(friend, previous.get(key), nowIso);
			}
		}),
	);
	const snapshot: FriendWeightsSnapshot = {
		version: 1,
		generatedAt: nowIso,
		friends,
	};
	const body = `${JSON.stringify(snapshot, null, "\t")}\n`;
	const totals = { live: 0, previous: 0, baseline: 0 };
	let oldestCountedAt: string | null = null;
	for (const { source, countedAt } of friends) {
		totals[source]++;
		if (
			countedAt !== null &&
			(oldestCountedAt === null ||
				Date.parse(countedAt) < Date.parse(oldestCountedAt))
		)
			oldestCountedAt = countedAt;
	}
	const published = await publishSnapshot({
		out: values.out,
		tencentOut: values["tencent-out"] || process.env.FRIEND_WEIGHTS_TENCENT_OUT,
		r2,
		body,
	});
	console.log(
		`Friend weights snapshot: live=${totals.live} previous=${totals.previous} baseline=${totals.baseline} oldestCountedAt=${oldestCountedAt} elapsedMs=${Math.round(performance.now() - started)} publish=${JSON.stringify(published)}`,
	);
}

await main();
