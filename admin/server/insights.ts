import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { projectFriends } from "../../src/config/friendsConfig.js";
import { publicSearchTerms } from "../../src/utils/desk-events-contract.js";
import type { AnalyticsRange, Point, Rank } from "../shared/analytics.js";
import type { LiveIndex } from "../shared/articles.js";
import {
	configurationPaths,
	parseConfiguration,
} from "../shared/configuration.js";
import {
	type ArticleInsight,
	actions,
	type Breakdown,
	dayMs,
	type FriendInsight,
	type Series,
} from "../shared/insights.js";
import { contentInventory } from "./content.js";
import { safeFile } from "./executor.js";
export type Warehouse = {
	query: (
		sql: string,
		args: unknown[],
	) => Promise<{ rows: Record<string, unknown>[] }>;
};
export function readWarehouse(connectionString: string): Warehouse {
	const pool = new Pool({
		connectionString,
		max: 2,
		connectionTimeoutMillis: 3500,
		idleTimeoutMillis: 15000,
		statement_timeout: 8000,
		options: "-c default_transaction_read_only=on",
		allowExitOnIdle: true,
	});
	pool.on("error", () => {
		/* The next read reports unavailable; never log a DSN. */
	});
	return { query: (sql, args) => pool.query(sql, args) };
}
function pathId(raw: string) {
	try {
		return decodeURIComponent(raw.split(/[?#]/)[0])
			.replace(/\/+$/, "")
			.replace(/^\/posts\//, "");
	} catch {
		return "";
	}
}
function add(rows: Rank[], x: string, y: number) {
	const row = rows.find((r) => r.x === x);
	if (row) row.y += y;
	else rows.push({ x, y });
}
function ordered(rows: Rank[]) {
	return rows.sort((a, b) => b.y - a.y);
}
function tick(list: Point[], x: string, y: number) {
	const found = list.find((p) => p.x === x);
	if (found) found.y += y;
	else list.push({ x, y });
}
type RecordBook = Record<
	string,
	{ firstPublishedAt: string; paths?: string[] }
>;
export async function breakdown(
	db: Warehouse,
	websiteId: string,
	range: AnalyticsRange,
	root: string,
	live: LiveIndex | null,
	eventsFrom?: number,
	bookPath?: string,
): Promise<Breakdown> {
	const { startAt, endAt, previousStart, previousEnd } = range;
	const query = async (sql: string, ...args: unknown[]) => {
		const { rows } = await db.query(sql, [websiteId, ...args]);
		if (rows.length > 50000) throw Error("report too large");
		return rows;
	};
	const iso = (t: number) => new Date(t).toISOString();
	const inventory = await contentInventory(root, "posts");
	const book: RecordBook = bookPath
		? JSON.parse(await readFile(bookPath, "utf8"))
		: {};
	const available = (
		await query(
			"select min(created_at) as first from website_event where website_id=$1 and event_type=1",
		)
	)[0]?.first;
	const from = available ? new Date(String(available)).getTime() : null;
	const events =
		eventsFrom !== undefined && eventsFrom <= startAt
			? Object.fromEntries(actions.map((k) => [k, 0]))
			: null;
	const articles = new Map<string, ArticleInsight>();
	const aliases = new Map<string, string>();
	const termsAllowed = new Set<string>();
	for (const item of inventory) {
		const id = pathId(item.url);
		if (item.draft || item.protected || !id || (live && !live.posts.has(id)))
			continue;
		const record = Object.hasOwn(book, id) ? book[id] : null;
		const stamp = record?.firstPublishedAt ?? "";
		const date = /(?:Z|[+-]\d{2}:\d{2})$/i.test(stamp)
			? Date.parse(stamp)
			: Number.NaN;
		const published = Number.isFinite(date) && date <= endAt ? iso(date) : null;
		const covered = !!published && from !== null && from <= date;
		articles.set(id, {
			id,
			title: item.title,
			category: item.category,
			tags: item.tags,
			published,
			pv: 0,
			trend: [],
			sources: [],
			reads: events ? 0 : null,
			completed: events ? 0 : null,
			seconds: events ? 0 : null,
			firstDay: covered ? 0 : null,
			firstWeek: covered ? 0 : null,
			weekOpen: !!published && date + 7 * dayMs > endAt,
		});
		for (const value of [item.category, ...item.tags])
			if (value) termsAllowed.add(value);
		for (const path of [item.url, ...(record?.paths ?? [])]) {
			if (!path.startsWith("/posts/")) continue;
			const key = pathId(path);
			if (aliases.has(key) && aliases.get(key) !== id)
				throw Error("ambiguous historical address");
			aliases.set(key, id);
		}
	}
	const allowedLabels = new Set(publicSearchTerms([...termsAllowed]).values());
	const settings = parseConfiguration(
		"settings",
		await readFile(await safeFile(root, configurationPaths.settings), "utf8"),
	);
	const friends = new Map<string, FriendInsight>();
	for (const f of projectFriends(settings.desk?.friends ?? null).filter(
		(f) => f.enabled,
	)) {
		const host = new URL(f.siteurl).hostname;
		if (!friends.has(host))
			friends.set(host, {
				host,
				title: f.title,
				incoming: 0,
				outgoing: events ? 0 : null,
				inTrend: [],
				outTrend: [],
			});
	}
	const series: Series = { pageviews: [], visitors: [], visits: [] };
	const prior: Series = { pageviews: [], visitors: [], visits: [] };
	const heat = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
	const result: Breakdown = {
		ledger: !!bookPath,
		series,
		prior,
		articles: [],
		friends: [],
		sources: [],
		priorSources: [],
		heat,
		os: [],
		events,
		terms: [],
		emptyTerms: [],
		songs: [],
		from,
	};
	const span = [iso(previousStart), iso(previousEnd), iso(startAt), iso(endAt)];
	const during =
		"e.website_id=$1 and ((e.created_at between $2 and $3) or (e.created_at between $4 and $5)) and e.event_type=1";
	const trends = await query(
		"select e.created_at<$4 as prior,date_trunc($6,e.created_at at time zone 'Asia/Shanghai')::text as x,count(*)::int as pv,count(distinct e.session_id)::int as uv,count(distinct e.visit_id)::int as visits from website_event e where " +
			during +
			" group by 1,2 order by 2 limit 50001",
		...span,
		range.unit,
	);
	for (const row of trends) {
		const s = row.prior ? prior : series;
		const x = String(row.x).slice(0, range.unit === "hour" ? 13 : 10);
		s.pageviews.push({ x, y: Number(row.pv) });
		s.visitors.push({ x, y: Number(row.uv) });
		s.visits.push({ x, y: Number(row.visits) });
	}
	const systems = await query(
		"select s.os,count(distinct e.session_id)::int as uv from website_event e left join session s using(website_id,session_id) where e.website_id=$1 and e.event_type=1 and e.created_at between $2 and $3 group by 1 order by 2 desc limit 10",
		iso(startAt),
		iso(endAt),
	);
	for (const row of systems)
		add(result.os, String(row.os || "未知"), Number(row.uv));
	const views = await query(
		"select e.created_at<$4 as prior,date_trunc('hour',e.created_at at time zone 'Asia/Shanghai')::text as x,e.url_path as path,lower(nullif(e.referrer_domain,e.hostname)) as host,count(*)::int as n from website_event e where " +
			during +
			" group by 1,2,3,4 order by 2 limit 50001",
		...span,
	);
	for (const row of views) {
		const n = Number(row.n);
		const host = String(row.host || "");
		const friend = friends.get(host);
		const x = String(row.x).slice(0, range.unit === "hour" ? 13 : 10);
		const channel = friend
			? "友情链接"
			: !host
				? "直接或站内"
				: /(^|\.)(baidu|bing|google|sogou|duckduckgo|yahoo)\./.test(host)
					? "搜索引擎"
					: /(^|\.)(weibo|t|bilibili|zhihu|facebook|x|reddit|twitter)\.(com|cn|co)$/.test(
								host,
							)
						? "社交平台"
						: "其他网站";
		add(row.prior ? result.priorSources : result.sources, channel, n);
		if (row.prior) continue;
		const local = new Date(String(row.x).replace(" ", "T") + "Z");
		heat[(local.getUTCDay() + 6) % 7][local.getUTCHours()] += n;
		if (friend) {
			friend.incoming += n;
			tick(friend.inTrend, x, n);
		}
		const path = String(row.path);
		if (!path.startsWith("/posts/")) continue;
		const a = articles.get(aliases.get(pathId(path)) || "");
		if (a) {
			a.pv += n;
			tick(a.trend, x, n);
			add(a.sources, channel, n);
		}
	}
	// Use a trusted publication ledger, never a draft date or the first pageview.
	const windows = Array.from(aliases).flatMap(([key, id]) => {
		const first = articles.get(id)?.published;
		if (!first) return [];
		return [
			...new Set([key, key.split("/").map(encodeURIComponent).join("/")]),
		].map((value) => ({ path: "/posts/" + value, first }));
	});
	if (windows.length) {
		const first = await query(
			"with windows as (select * from jsonb_to_recordset($2::jsonb) as w(path text,first timestamptz)) select w.path,count(*) filter(where created_at<w.first+interval '24 hours')::int as day,count(*)::int as week from windows w join website_event e on rtrim(e.url_path,'/')=w.path and e.created_at>=w.first and e.created_at<w.first+interval '168 hours' where e.website_id=$1 and event_type=1 and e.created_at<=$3 group by 1",
			JSON.stringify(windows),
			iso(endAt),
		);
		for (const row of first) {
			const a = articles.get(aliases.get(pathId(String(row.path))) || "");
			if (a && a.firstDay !== null && a.firstWeek !== null) {
				a.firstDay += Number(row.day);
				a.firstWeek += Number(row.week);
			}
		}
	}
	if (events) {
		const custom = await query(
			"select date_trunc($4,e.created_at at time zone 'Asia/Shanghai')::text as x,e.url_path as path,e.event_name as name,d.label,d.flag,count(*)::int as n,sum(d.seconds)::float as seconds from website_event e left join lateral (select max(string_value) filter(where data_key in ('term','host','song')) as label,max(number_value) filter(where data_key in ('empty','complete')) as flag,max(number_value) filter(where data_key='seconds') as seconds from event_data where website_event_id=e.event_id and website_id=$1) d on true where e.website_id=$1 and e.created_at between $2 and $3 and e.event_type=2 and e.event_name=any($5::text[]) group by 1,2,3,4,5 order by 1 limit 50001",
			iso(startAt),
			iso(endAt),
			range.unit,
			actions,
		);
		for (const row of custom) {
			const key = String(row.name);
			const n = Number(row.n);
			const label = String(row.label || "");
			const flag = Number(row.flag);
			const x = String(row.x).slice(0, range.unit === "hour" ? 13 : 10);
			events[key] += n;
			if (key === "dc-friend") {
				const f = friends.get(label);
				if (f) {
					f.outgoing = (f.outgoing ?? 0) + n;
					tick(f.outTrend, x, n);
				}
			}
			if (
				key === "dc-read" &&
				String(row.path).startsWith("/posts/") &&
				row.seconds !== null &&
				row.flag !== null &&
				(flag === 1 || flag === 0) &&
				Number(row.seconds) >= 0
			) {
				const a = articles.get(aliases.get(pathId(String(row.path))) || "");
				if (a) {
					a.reads = (a.reads ?? 0) + n;
					a.completed = (a.completed ?? 0) + flag * n;
					a.seconds = (a.seconds ?? 0) + Number(row.seconds);
				}
			}
			if (key === "dc-search" && allowedLabels.has(label)) {
				add(result.terms, label, n);
				if (flag === 1) add(result.emptyTerms, label, n);
			}
			if (key === "dc-music" && label && label.length <= 160)
				add(result.songs, label, n);
		}
	}
	for (const list of [result.terms, result.emptyTerms]) {
		ordered(list);
		list.splice(0, list.length, ...list.filter((r) => r.y >= 2).slice(0, 10));
	}
	for (const list of [
		result.os,
		result.sources,
		result.priorSources,
		result.songs,
	])
		ordered(list);
	result.articles = [...articles.values()]
		.filter((a) => live || a.pv > 0 || a.reads || a.published)
		.sort((a, b) => b.pv - a.pv);
	result.friends = [...friends.values()];
	return result;
}
