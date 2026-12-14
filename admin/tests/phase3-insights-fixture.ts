// Synthetic Umami rows for the loopback preview and SQL integration checks.
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import type { AnalyticsConfig } from "../server/analytics.js";

const day = 86_400_000;
const hour = 3_600_000;
const path = "/posts/example/";
const websiteId = "fe3644b2-74b1-4310-88df-8932cd503c7c";
const friend = "blog.lernuo.tech";
const endpoint = "https://umami-fixture.invalid/api";

export async function phaseThreeInsightsFixture(now = Date.now()) {
	const midnight = Math.floor((now + 8 * hour) / day) * day - 8 * hour;
	const fixedNow = midnight + 12 * hour + 34 * 60_000;
	const db = new PGlite();
	await db.exec(
		[
			"CREATE TABLE website_event(event_id uuid PRIMARY KEY,website_id uuid,created_at timestamptz,url_path text,session_id uuid,visit_id uuid,event_type int,event_name text,referrer_domain text,hostname text)",
			"CREATE TABLE session(session_id uuid PRIMARY KEY,website_id uuid,os text,device text,browser text,country text,region text)",
			"CREATE TABLE event_data(website_id uuid,website_event_id uuid,data_key text,string_value text,number_value numeric)",
		].join("; "),
	);
	await db.exec("SET TIME ZONE 'UTC'");
	const session = [randomUUID(), randomUUID(), randomUUID()];
	const visit = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
	await db.query(
		"INSERT INTO session VALUES ($1,$4,'Windows','desktop','Chrome','CN','CN-GD'),($2,$4,'iOS','mobile','Safari','CN','CN-SH'),($3,$4,'Linux','desktop','Firefox','JP','JP-13')",
		[...session, websiteId],
	);
	async function event(
		when: number,
		urlPath: string,
		person: number,
		visitIndex: number,
		referrer: string | null,
		name: string | null = null,
		data: Record<string, string | number> = {},
	) {
		const id = randomUUID();
		await db.query(
			"INSERT INTO website_event VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'blog.fixture.invalid')",
			[
				id,
				websiteId,
				new Date(when).toISOString(),
				urlPath,
				session[person],
				visit[visitIndex],
				name ? 2 : 1,
				name,
				referrer,
			],
		);
		for (const [key, value] of Object.entries(data)) {
			await db.query("INSERT INTO event_data VALUES($1,$2,$3,$4,$5)", [
				websiteId,
				id,
				key,
				typeof value === "string" ? value : null,
				typeof value === "number" ? value : null,
			]);
		}
	}
	// Current 7 days: 6 PV, 3 visitors, 4 visits. Yesterday: 1 PV, 1 visitor, 1 visit.
	await event(midnight, path, 0, 0, friend);
	await event(midnight + hour, path, 0, 0, null);
	await event(midnight + 2 * hour, "/", 0, 1, null);
	await event(midnight - 1, path, 1, 2, "furinafans.com");
	await event(midnight - 2 * day + 3 * hour, "/", 0, 1, "example.invalid");
	await event(midnight - 6 * day, path, 2, 3, friend);
	await event(midnight - 6 * day - 1, "/", 2, 3, null);
	await event(midnight + 3 * hour, path, 0, 0, null, "dc-read", {
		seconds: 60,
		complete: 1,
	});
	await event(midnight - 2 * day + hour, path, 1, 2, null, "dc-read", {
		seconds: 30,
		complete: 0,
	});
	await event(midnight + 4 * hour, "/friends/", 0, 1, null, "dc-friend", {
		host: friend,
	});
	await event(midnight + 5 * hour, "/friends/", 1, 2, null, "dc-friend", {
		host: friend,
	});
	await event(midnight + 6 * hour, "/", 0, 1, null, "dc-search", {
		term: "标签",
		empty: 0,
	});
	await event(midnight + 6 * hour + 1000, "/", 1, 2, null, "dc-search", {
		term: "标签",
		empty: 0,
	});
	await event(midnight + 7 * hour, "/", 0, 1, null, "dc-search", {
		term: "never-show@example.invalid",
		empty: 1,
	});
	await event(midnight + 8 * hour, "/", 0, 1, null, "dc-music", {
		song: "fixture-track-1",
	});
	await event(midnight + 9 * hour, "/", 0, 1, null, "dc-wallpaper-view");
	await event(midnight + 10 * hour, "/", 0, 1, null, "dc-wallpaper-download");
	await event(midnight + 11 * hour, "/", 0, 1, null, "dc-rss");

	const config: AnalyticsConfig = {
		key: "isolated-fixture",
		websiteId,
		region: "",
		source: "self-hosted",
		endpoint,
	};
	const pv =
		"e.website_id=$1 AND e.created_at BETWEEN $2 AND $3 AND e.event_type=1";
	const fetcher: typeof fetch = async (input) => {
		const url = new URL(String(input));
		if (url.origin !== new URL(endpoint).origin)
			throw new Error("Unexpected external URL in phase-three fixture");
		const args = [
			websiteId,
			...["startAt", "endAt"].map((key) =>
				new Date(Number(url.searchParams.get(key))).toISOString(),
			),
		];
		if (url.pathname.endsWith("/stats")) {
			const result = await db.query(
				"SELECT count(*)::int pageviews,count(DISTINCT session_id)::int visitors,count(DISTINCT visit_id)::int visits FROM website_event e WHERE " +
					pv,
				args,
			);
			return Response.json(result.rows[0]);
		}
		if (url.pathname.endsWith("/pageviews")) {
			const unit = url.searchParams.get("unit") === "hour" ? "hour" : "day";
			const result = await db.query<{ x: string; pv: number; uv: number }>(
				"SELECT to_char(date_trunc($4,e.created_at AT TIME ZONE 'Asia/Shanghai'),'YYYY-MM-DD HH24:MI:SS') x,count(*)::int pv,count(DISTINCT e.session_id)::int uv FROM website_event e WHERE " +
					pv +
					" GROUP BY 1 ORDER BY 1",
				[...args, unit],
			);
			return Response.json({
				pageviews: result.rows.map(({ x, pv }) => ({ x, y: pv })),
				sessions: result.rows.map(({ x, uv }) => ({ x, y: uv })),
			});
		}
		const dimensions = new Map([
			["path", "e.url_path"],
			["referrer", "e.referrer_domain"],
			["device", "s.device"],
			["country", "s.country"],
			["region", "s.region"],
			["browser", "s.browser"],
		]);
		const field = dimensions.get(url.searchParams.get("type") ?? "");
		if (!url.pathname.endsWith("/metrics") || !field)
			return new Response("Unsupported fixture endpoint", { status: 404 });
		const result = await db.query(
			"SELECT " +
				field +
				" x,count(*)::int y FROM website_event e JOIN session s USING(session_id,website_id) WHERE " +
				pv +
				" GROUP BY 1 ORDER BY 2 DESC,1 LIMIT 10",
			args,
		);
		return Response.json(result.rows);
	};
	return {
		config,
		cloud: fetcher,
		clock: () => fixedNow,
		midnight,
		eventsFrom: midnight - 40 * day,
		warehouse: {
			query: (sql: string, args: unknown[]) =>
				db.query<Record<string, unknown>>(sql, args),
		},
		close: () => db.close(),
	};
}
