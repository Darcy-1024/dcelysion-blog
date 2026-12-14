// Only this loopback test entry point uses test doubles. No production environment is read.
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { createApi } from "../server/api.js";
import { safeFile } from "../server/executor.js";
import { AnalyticsService, analyticsSettings } from "../server/analytics.js";
import { configurationFixture } from "./configuration-fixture.js";
import { managementFixture } from "./management-fixture.js";
import { createDeskFixture } from "./memos-desk-fixture.js";
import { listenLocal } from "./local-listener.js";
import { adminCsp } from "../server/memos.js";
import { JobService } from "../server/jobs.js";
import { phaseThreeInsightsFixture } from "./phase3-insights-fixture.js";
import {
	PhaseThreeBuild,
	phaseThreePublicServer,
} from "./phase3-published-fixture.js";

const base = await configurationFixture();
const f = { ...base, ...(await managementFixture(base)) };
for (const person of f.users) person.avatar = "";
f.config.blogOrigin = "";
await f.db.exec(
	`ALTER TABLE wl_users ADD COLUMN IF NOT EXISTS "2fa" text DEFAULT 'isolated-test'`,
);
f.config.requireTotp = true;
const bridge = createDeskFixture((token) => f.auth.verify(token));
const thirdPhase = process.env.ADMIN_DESK_PHASE3 === "1";
const insights = thirdPhase ? await phaseThreeInsightsFixture() : undefined;
const insightsStartedAt = Date.now();
let jobs = f.jobs;
let front: Awaited<ReturnType<typeof phaseThreePublicServer>> | undefined;
if (thirdPhase) {
	await f.jobs.close();
	jobs = new JobService(
		f.publicationConfig,
		f.drafts,
		new PhaseThreeBuild(process.env.ADMIN_DESK_PHASE3_REUSE_BUILD_ROOT),
		new Map([[f.target.id, f.releases]]),
		"",
		f.adapter,
		f.media,
	);
	front = await phaseThreePublicServer(f.releases);
	await writeFile(
		join(f.root, "src/content/posts/public-facet.md"),
		"---\ntitle: 隔离检索分类\npublished: 2026-10-01\ntags: ['标签']\n---\n\n公开检索用于合成统计样例。\n",
	);
}
const statsConfig = insights
	? {
			...insights.config,
			warehouse: insights.warehouse,
			eventsFrom: insights.eventsFrom,
		}
	: analyticsSettings({});
const api = createApi(
	f.config,
	f.auth,
	f.drafts,
	jobs,
	f.media,
	f.management,
	new AnalyticsService(
		statsConfig,
		f.root,
		insights?.cloud,
		insights
			? () => insights.clock() + Date.now() - insightsStartedAt
			: undefined,
		undefined,
		!!insights,
	),
	undefined,
	bridge,
);
const dist = resolve("admin/dist");
const mime: Record<string, string> = {
	".js": "text/javascript",
	".html": "text/html; charset=utf-8",
	".css": "text/css",
	".woff2": "font/woff2",
	".png": "image/png",
	".webp": "image/webp",
};
const server = createServer(async (req, res) => {
	try {
		const origin = new URL(f.config.origin);
		if (req.headers.host !== origin.host) {
			res.writeHead(421);
			res.end();
			return;
		}
		const url = new URL(req.url || "/", origin);
		res.setHeader("cache-control", "no-store");
		res.setHeader("referrer-policy", "no-referrer");
		res.setHeader("x-content-type-options", "nosniff");
		// Do not allow the browser to contact external avatars, media or analytics in isolation.
		res.setHeader(
			"content-security-policy",
			adminCsp().replaceAll(" https:", ""),
		);
		if (url.pathname === "/api/status") {
			res.setHeader("content-type", "application/json");
			res.end(
				JSON.stringify({
					ok: true,
					data: {
						configured: true,
						requireTotp: true,
						blogOrigin: "",
						testEnvironment: thirdPhase
							? "本地隔离 · 测试账号和合成统计 · 非线上环境"
							: "本地隔离 · 测试账号与存储 · 非线上环境",
					},
				}),
			);
			return;
		}
		if (url.pathname.startsWith("/api/")) {
			await api(req, res, url);
			return;
		}
		const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
		const file = await safeFile(dist, name);
		const bytes = await readFile(file);
		res.writeHead(200, {
			"content-type": mime[extname(name)] || "application/octet-stream",
		});
		res.end(bytes);
	} catch {
		if (!res.headersSent) res.writeHead(404);
		res.end();
	}
});
const address = await listenLocal(server);
f.config.origin = "http://127.0.0.1:" + address.port;
console.log("Isolated admin: " + f.config.origin);
if (front) console.log("Isolated published site: " + front.origin);
const timer = setInterval(() => {
	f.media.kick();
	jobs.kick();
}, 3000);
async function stop() {
	clearInterval(timer);
	server.close();
	await bridge.close();
	await jobs.close();
	await f.media.close();
	front?.close();
	await insights?.close();
	await f.db.close();
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
