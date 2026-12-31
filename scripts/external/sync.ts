
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import sharp from "sharp";
import {
	type ExternalSnapshot,
	externalSnapshotSchema,
	parseExternalSnapshot,
} from "../../src/config/contracts/external-snapshot";
import {
	type BangumiCategory,
	bangumiSubjectTypes,
	type ExternalSource,
	externalAccount,
	externalSources,
} from "../../src/config/externalSources";
import type { UserSubjectCollection } from "../../src/types/bangumi";
import type { MalListResponse } from "../../src/types/mal";
import type { VndbUlistEntry, VndbUlistResponse } from "../../src/types/vndb";
import { filterNsfw, isBangumiNsfw, isMalNsfw, isVndbNsfw } from "../../src/utils/nsfw-utils";

type BangumiEntry = Omit<UserSubjectCollection, "subject"> & {
	private: boolean;
	subject: Omit<UserSubjectCollection["subject"], "images"> & { images: Record<string, string> };
};
type BilibiliEntry = {
	media_id: number;
	title: string;
	cover?: string;
	season_type?: number;
	rating?: { score?: number | string };
	evaluate?: string;
	brief?: string;
	season_id: number;
	new_ep?: { index_show?: string };
};
type MalKind = "anime" | "manga";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20000) });
	if (!response.ok) throw new Error("External API HTTP " + response.status);
	return await response.json() as T;
}

async function fetchBangumi(account: string, subjectType: number): Promise<BangumiEntry[]> {
	const endpoint = (process.env.BANGUMI_API_URL || "https://api.bgm.tv").replace(/\/$/, "");
	const items: BangumiEntry[] = [];
	const limit = 50;
	for (let offset = 0; ; offset += limit) {
		const query = new URLSearchParams({ subject_type: String(subjectType), limit: String(limit), offset: String(offset) });
		const page = await request<{ data: BangumiEntry[]; total: number }>(
			endpoint + "/v0/users/" + encodeURIComponent(account) + "/collections?" + query,
			{ headers: { "User-Agent": "DcElysion Blog", Accept: "application/json" } },
		);
		items.push(...page.data);
		if (!Number.isSafeInteger(page.total) || page.total < 0 || (!page.data.length && items.length < page.total))
			throw new Error("Incomplete Bangumi collection");
		if (items.length >= page.total)
			return items;
		await pause(50);
	}
}

const vndbFields = [
	"id", "vote", "notes", "started", "finished", "labels{label}",
	"vn{id,title,alttitle,released,languages,platforms,image{url,thumbnail,sexual,violence},rating,votecount,length,length_minutes,developers{name},tags{name}}",
].join(",");

export async function fetchVndbItems(account: string): Promise<VndbUlistEntry[]> {
	const endpoint = (process.env.VNDB_API_URL || "https://api.vndb.org/kana").replace(/\/$/, "");
	const token = process.env.VNDB_API_TOKEN;
	const items: VndbUlistEntry[] = [];
	const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
	if (token) headers.Authorization = "Token " + token;
	for (let page = 1; ; page++) {
		const result = await request<VndbUlistResponse>(endpoint + "/ulist", {
			method: "POST", headers,
			body: JSON.stringify({ user: account, fields: vndbFields, results: 100, page }),
		});
		if (typeof result.more !== "boolean" || (result.more && !result.results.length))
			throw new Error("Incomplete VNDB list");
		items.push(...result.results);
		if (!result.more) return items;
		await pause(100);
	}
}

async function fetchBilibili(account: string, type: number): Promise<BilibiliEntry[]> {
	const endpoint = process.env.BILIBILI_API_URL || "https://api.bilibili.com/x/space/bangumi/follow/list";
	const limit = 30;
	const items: BilibiliEntry[] = [];
	for (let page = 1; ; page++) {
		const url = new URL(endpoint);
		for (const [key, value] of Object.entries({ vmid: account, type, pn: page, ps: limit }))
			url.searchParams.set(key, String(value));
		const result = await request<{ code: number; data: { list: BilibiliEntry[] | null; total: number } }>(
			url.href, { headers: { Referer: "https://www.bilibili.com/" } },
		);
		if (result.code !== 0) throw new Error("Bilibili API error: " + result.code);
		const { list, total } = result.data;
		if (!Number.isSafeInteger(total) || total < 0 || (!list?.length && items.length < total))
			throw new Error("Incomplete Bilibili list");
		if (list) items.push(...list);
		if (items.length >= total) return items;
		await pause(100);
	}
}

const malFields = "id,title,main_picture,alternative_titles,mean,media_type,genres";
async function fetchMal(account: string, kind: MalKind): Promise<MalListResponse["data"]> {
	const endpoint = (process.env.MAL_API_URL || "https://api.myanimelist.net/v2").replace(/\/$/, "");
	const clientId = process.env.MAL_CLIENT_ID;
	if (!clientId) throw new Error("MAL_CLIENT_ID is required for sync");
	const fields = malFields + (kind === "anime"
		? ",num_episodes,start_season,list_status{status,score,num_episodes_watched}"
		: ",num_chapters,num_volumes,start_date,list_status{status,score,num_chapters_read,num_volumes_read}");
	const items: MalListResponse["data"] = [];
	const limit = 100;
	for (let offset = 0; ; offset += limit) {
		const query = new URLSearchParams({ fields, limit: String(limit), offset: String(offset) });
		const page = await request<MalListResponse>(
			endpoint + "/users/" + encodeURIComponent(account) + "/" + kind + "list?" + query,
			{ headers: { "X-MAL-CLIENT-ID": clientId, Accept: "application/json" } },
		);
		if (page.paging?.next && !page.data.length) throw new Error("Incomplete MAL " + kind + " list");
		items.push(...page.data);
		if (!page.paging?.next) return items;
		await pause(100);
	}
}

const allowedHosts: Record<ExternalSource, readonly string[]> = {
	bangumi: ["lain.bgm.tv", "lain.bgm-dev.tv"],
	vndb: ["t.vndb.org", "s.vndb.org"],
	bilibili: ["i0.hdslb.com", "i1.hdslb.com", "i2.hdslb.com"],
	mal: ["cdn.myanimelist.net", "myanimelist.net"],
};
const referers: Record<ExternalSource, string> = {
	bangumi: "https://bgm.tv/",
	vndb: "https://vndb.org/",
	bilibili: "https://www.bilibili.com/",
	mal: "https://myanimelist.net/",
};
const maxCoverBytes = 10 * 1024 * 1024;

async function downloadCover(source: ExternalSource, remote: string): Promise<Buffer> {
	const url = new URL(remote.replace(/^http:\/\//, "https://"));
	if (url.protocol !== "https:" || url.port || url.username || url.password || !allowedHosts[source].includes(url.hostname))
		throw new Error("Unapproved external image host");
	const response = await fetch(url, {
		redirect: "error", signal: AbortSignal.timeout(20000),
		headers: { Referer: referers[source] },
	});
	if (!response.ok || !response.body ||
		!response.headers.get("content-type")?.toLowerCase().startsWith("image/") ||
		Number(response.headers.get("content-length")) > maxCoverBytes) {
		await response.body?.cancel();
		throw new Error("Invalid external image response");
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > maxCoverBytes) throw new Error("External image exceeds size limit");
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
	return sharp(Buffer.concat(chunks, bytes), { limitInputPixels: 24_000_000 })
		.rotate().resize({ width: 400, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
}

async function existingSnapshot<S extends ExternalSource>(
	source: S,
	filename: string,
): Promise<ExternalSnapshot<S> | undefined> {
	let raw: string;
	try {
		raw = await readFile(filename, "utf8");
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw cause;
	}
	return parseExternalSnapshot(source, raw, filename);
}

async function atomicWrite(filename: string, data: string | Buffer): Promise<void> {
	const temporary = filename + "." + randomUUID() + ".tmp";
	try {
		await writeFile(temporary, data);
		await rename(temporary, filename);
	} finally {
		await rm(temporary, { force: true });
	}
}

function oldCovers(snapshot: ExternalSnapshot | undefined): Map<string, string> {
	const covers = new Map<string, string>();
	if (snapshot?.source === "bangumi") {
		for (const items of Object.values(snapshot.data))
			for (const item of items)
				if (item.subject.images.medium) covers.set(String(item.subject_id), item.subject.images.medium);
	} else if (snapshot?.source === "vndb") {
		for (const item of snapshot.data)
			if (item.vn.image?.url) covers.set(item.id, item.vn.image.url);
	} else if (snapshot?.source === "bilibili") {
		for (const item of snapshot.data)
			if (item.poster) covers.set(String(item.id), item.poster);
	} else if (snapshot?.source === "mal") {
		for (const kind of ["anime", "manga"] as const)
			for (const item of snapshot.data[kind])
				if (item.node.main_picture?.medium) covers.set(kind + ":" + item.node.id, item.node.main_picture.medium);
	}
	return covers;
}

export type ExternalSnapshotSummary = {
	source: ExternalSource;
	fetchedAt: string;
	itemCount: number;
};

export type ExternalSyncSummary = ExternalSnapshotSummary & {
	coverCount: number;
	added: number;
	changed: number;
	removed: number;
};

function snapshotEntries(snapshot: ExternalSnapshot): [string, unknown][] {
	switch (snapshot.source) {
		case "bangumi":
			return Object.entries(snapshot.data).flatMap(([category, items]) =>
				items.map<[string, unknown]>((item) => [
					`${category}:${item.subject_id}`,
					item,
				]),
			);
		case "vndb":
			return snapshot.data.map((item) => [item.id, item]);
		case "bilibili":
			return snapshot.data.map((item) => [String(item.id), item]);
		case "mal":
			return (["anime", "manga"] as const).flatMap((kind) =>
				snapshot.data[kind].map<[string, unknown]>((item) => [
					`${kind}:${item.node.id}`,
					item,
				]),
			);
	}
}

function snapshotFile(root: string, source: ExternalSource) {
	return join(root, "src", "data", "external", source + ".json");
}

async function snapshotForAccount(
	source: ExternalSource,
	root: string,
	account: string,
) {
	const snapshot = await existingSnapshot(source, snapshotFile(root, source));
	return snapshot?.account === account ? snapshot : undefined;
}

export async function readExternalSnapshotSummary(
	source: ExternalSource,
	root: string,
): Promise<ExternalSnapshotSummary | null> {
	const snapshot = await snapshotForAccount(
		source,
		root,
		externalAccount(source),
	);
	if (!snapshot) return null;
	return {
		source,
		fetchedAt: snapshot.fetchedAt,
		itemCount: snapshotEntries(snapshot).length,
	};
}

function compareSnapshots(
	previous: ExternalSnapshot | undefined,
	entries: [string, unknown][],
) {
	const before = new Map(previous ? snapshotEntries(previous) : []);
	const after = new Map(entries);
	let added = 0;
	let changed = 0;
	let removed = 0;
	for (const [id, item] of after) {
		if (!before.has(id)) added++;
		else if (!isDeepStrictEqual(before.get(id), item)) changed++;
	}
	for (const id of before.keys()) {
		if (!after.has(id)) removed++;
	}
	return { added, changed, removed };
}

export async function syncExternalSource(
	source: ExternalSource,
	options?: { rootDir?: string; baselineDir?: string },
): Promise<ExternalSyncSummary> {
	const root = resolve(options?.rootDir ?? process.cwd());
	const account = externalAccount(source);
	if (!account)
		throw new Error("External account is not configured: " + source);
	const snapshotDir = join(root, "src", "data", "external");
	const filename = snapshotFile(root, source);
	const previous = await snapshotForAccount(source, root, account);
	const baselineDir = options?.baselineDir;
	const baseline =
		previous ??
		(baselineDir && resolve(baselineDir) !== root
			? await snapshotForAccount(source, baselineDir, account).catch(
					() => undefined,
				)
			: undefined);
	const old = oldCovers(previous);
	const coverDir = join(root, "public", "images", "external", source);
	await mkdir(coverDir, { recursive: true });

	let coverCount = 0;
	async function localize(id: string, urls: (string | undefined)[]): Promise<string | undefined> {
		for (const url of new Set(urls)) {
			if (!url) continue;
			let bytes: Buffer;
			try {
				bytes = await downloadCover(source, url);
			} catch {
				continue;
			}
			const name = createHash("sha256").update(bytes).digest("hex") + ".webp";
			await atomicWrite(join(coverDir, name), bytes);
			coverCount++;
			return "/images/external/" + source + "/" + name;
		}
		const fallback = old.get(id);
		if (fallback && (await stat(join(root, "public", fallback), { throwIfNoEntry: false }))?.isFile()) {
			coverCount++;
			return fallback;
		}
	}

	let data: unknown;
	let itemCount = 0;
	switch (source) {
		case "bangumi": {
			const collections: ExternalSnapshot<"bangumi">["data"] = {};
			const { categories, nsfw } = externalSources.bangumi;
			for (const category of Object.keys(bangumiSubjectTypes) as BangumiCategory[]) {
				if (!categories[category]) continue;
				const raw = await fetchBangumi(account, bangumiSubjectTypes[category]);
				const items = filterNsfw(raw.filter((item) => !item.private), nsfw, isBangumiNsfw);
				collections[category] = [];
				for (const item of items) {
					const images = item.subject.images;
					const medium = await localize(String(item.subject_id), [images.medium, images.common, images.small, images.large]);
					collections[category].push({ ...item, subject: { ...item.subject, images: { medium } } });
				}
				itemCount += items.length;
			}
			data = collections;
			break;
		}
		case "vndb": {
			const items = filterNsfw(await fetchVndbItems(account), externalSources.vndb.nsfw, isVndbNsfw);
			for (const item of items) {
				item.vn.id ||= item.id;
				const { image, tags } = item.vn;
				const url = externalSources.vndb.downloadCovers
					? await localize(item.id, [image?.thumbnail, image?.url])
					: undefined;
				if (image || url)
					item.vn.image = { url, sexual: image?.sexual, violence: image?.violence };
				const publicTags = (tags ?? []).filter(({ name }) => Boolean(name));
				item.vn.tags = publicTags.slice(0, 3);
				item.vn.tagCount = publicTags.length;
			}
			data = items;
			itemCount = items.length;
			break;
		}
		case "bilibili": {
			const batches = await Promise.all([fetchBilibili(account, 1), fetchBilibili(account, 2)]);
			const items: ExternalSnapshot<"bilibili">["data"] = [];
			for (const item of batches.flat()) {
				items.push({
					id: item.media_id,
					title: item.title,
					originalTitle: item.title,
					poster: await localize(String(item.media_id), [item.cover]) ?? null,
					type: item.season_type === 2 ? "movie" : "tv",
					season_type: item.season_type || 1,
					rating: Number(item.rating?.score ?? 0),
					date: "",
					overview: item.evaluate || item.brief || "",
					link: "https://www.bilibili.com/bangumi/play/ss" + item.season_id,
					epStatus: item.new_ep?.index_show || "",
				});
			}
			data = items;
			itemCount = items.length;
			break;
		}
		case "mal": {
			const [anime, manga] = await Promise.all([fetchMal(account, "anime"), fetchMal(account, "manga")]);
			const lists = { anime: filterNsfw(anime, externalSources.mal.nsfw, isMalNsfw), manga: filterNsfw(manga, externalSources.mal.nsfw, isMalNsfw) };
			for (const kind of ["anime", "manga"] as const) {
				for (const { node } of lists[kind]) {
					const medium = await localize(kind + ":" + node.id, [node.main_picture?.large, node.main_picture?.medium]);
					node.main_picture = { medium };
				}
				itemCount += lists[kind].length;
			}
			data = lists;
			break;
		}
	}

	const fetchedAt = new Date().toISOString();
	const snapshot = externalSnapshotSchema.parse({ version: 1, source, account, fetchedAt, data });
	const difference = compareSnapshots(baseline, snapshotEntries(snapshot));
	await mkdir(snapshotDir, { recursive: true });
	await atomicWrite(filename, JSON.stringify(snapshot, null, 2) + "\n");
	return { source, fetchedAt, itemCount, coverCount, ...difference };
}
