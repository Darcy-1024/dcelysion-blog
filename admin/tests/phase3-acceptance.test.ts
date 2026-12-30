import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import sharp from "sharp";
import { AnalyticsService } from "../server/analytics.js";
import { createApi } from "../server/api.js";
import type { AdminConfig } from "../server/config.js";
import { command } from "../server/executor.js";
import {
	configurationPaths,
	parseConfiguration,
	serializeConfiguration,
} from "../shared/configuration.js";
import { configurationFixture } from "./configuration-fixture.js";
import { fixture } from "./fixture.js";
import { listenLocal } from "./local-listener.js";
import { phaseThreeInsightsFixture } from "./phase3-insights-fixture.js";
import { publication } from "./publish-fixture.js";

async function localApi(
	config: AdminConfig,
	api: ReturnType<typeof createApi>,
) {
	const server = createServer((req, res) => {
		void api(req, res, new URL(req.url || "/", config.origin));
	});
	const address = await listenLocal(server);
	config.origin = "http://127.0.0.1:" + address.port;
	let cookie = "";
	const request = (path: string, body?: object, authenticated = true) =>
		fetch(config.origin + path, {
			method: body ? "POST" : "GET",
			headers: {
				...(body
					? { origin: config.origin, "content-type": "application/json" }
					: {}),
				...(cookie && authenticated ? { cookie } : {}),
			},
			body: body && JSON.stringify(body),
		});
	return {
		request,
		async login() {
			const reply = await request("/api/login", {
				identity: "preview",
				password: "preview",
			});
			assert.equal(reply.status, 200, await reply.text());
			cookie = reply.headers.get("set-cookie")?.split(";")[0] ?? "";
			assert.ok(cookie);
		},
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

test("actual Umami aggregation preserves Shanghai cutoffs, visitor semantics and privacy", async () => {
	const f = await fixture();
	const settings = join(f.root, configurationPaths.settings);
	await mkdir(dirname(settings), { recursive: true });
	await writeFile(
		settings,
		JSON.stringify({
			version: 1,
			title: "隔离站点",
			subtitle: "fixture",
			navbarTitle: "隔离站点",
			description: "本地验证",
			keywords: ["fixture"],
		}),
	);
	const sample = await phaseThreeInsightsFixture(
		Date.parse("2026-12-13T12:34:00+08:00"),
	);
	const config = {
		...sample.config,
		warehouse: sample.warehouse,
		eventsFrom: sample.eventsFrom,
	};
	const analytics = new AnalyticsService(
		config,
		f.root,
		sample.cloud,
		sample.clock,
		undefined,
		true,
	);
	const api = await localApi(
		f.config,
		createApi(f.config, f.auth, f.drafts, null, null, undefined, analytics),
	);
	try {
		await writeFile(
			join(f.root, "src/content/posts/example.mdx"),
			publication.replace("draft: false", "draft: false\ntags: ['标签']"),
		);
		assert.equal((await api.request("/api/insights?range=7d")).status, 401);
		await api.login();
		const get = async (query: string) => {
			const reply = await api.request("/api/insights?" + query);
			const payload = await reply.json();
			assert.equal(reply.status, 200, JSON.stringify(payload));
			return payload.data as Awaited<ReturnType<AnalyticsService["insights"]>>;
		};
		const report = await get("range=7d");
		assert.deepEqual(report.report.stats.data, {
			pageviews: 6,
			visitors: 3,
			visits: 4,
		});
		assert.equal(report.report.range.startAt, sample.midnight - 6 * 86_400_000);
		assert.equal(report.eventsFrom, sample.eventsFrom);
		assert.ok(report.detail.data, JSON.stringify(report.detail));
		assert.ok(report.detail.data.series.visits.length > 0);
		assert.ok(report.detail.data.heat.flat().some((value) => value > 0));
		assert.deepEqual(
			Object.fromEntries(report.detail.data.os.map(({ x, y }) => [x, y])),
			{ Windows: 1, iOS: 1, Linux: 1 },
		);
		const article = report.detail.data.articles.find(
			(item) => item.id === "example",
		);
		assert.ok(article);
		assert.equal(article.pv, 4);
		assert.equal(article.reads, 2);
		assert.equal(article.completed, 1);
		assert.equal(article.seconds, 90);
		const friend = report.detail.data.friends.find(
			(item) => item.host === "blog.lernuo.tech",
		);
		assert.ok(friend);
		assert.equal(friend.incoming, 2);
		assert.equal(friend.outgoing, 2);
		assert.ok(friend.inTrend.length > 0 && friend.outTrend.length > 0);
		assert.deepEqual(report.detail.data.terms, [{ x: "标签", y: 2 }]);
		assert.deepEqual(report.detail.data.songs, [
			{ x: "fixture-track-1", y: 1 },
		]);
		assert.equal(report.detail.data.events?.["dc-rss"], 1);
		assert.equal(report.detail.data.events?.["dc-wallpaper-view"], 1);
		assert.equal(report.detail.data.events?.["dc-wallpaper-download"], 1);
		assert.doesNotMatch(JSON.stringify(report), /never-show@example\.invalid/u);
		const yesterday = await get("range=yesterday");
		assert.deepEqual(yesterday.report.stats.data, {
			pageviews: 1,
			visitors: 1,
			visits: 1,
		});
		assert.equal(yesterday.report.range.endAt, sample.midnight - 1);
		const empty = await get("range=custom&start=2026-11-23&end=2026-11-23");
		assert.deepEqual(empty.report.stats.data, {
			pageviews: 0,
			visitors: 0,
			visits: 0,
		});
		assert.equal(empty.report.stats.state, "success");
		assert.equal(
			(
				await api.request(
					"/api/insights?range=custom&start=2026-11-31&end=2026-12-01",
				)
			).status,
			400,
		);
		await api.request("/api/logout", {});
		assert.equal((await api.request("/api/insights?range=7d")).status, 401);
	} finally {
		await api.close();
		await sample.close();
		await f.db.close();
	}
});

test("settings history restore and failed publication preserve owner-only drafts and installed release", async () => {
	const f = await configurationFixture();
	const api = await localApi(f.config, f.api);
	try {
		await api.login();
		const owner = 7;
		const initial = (
			await f.drafts.create(owner, {
				kind: "settings",
				path: "settings.json",
				fromSource: true,
				requestId: randomUUID(),
			})
		).draft;
		const desired = {
			...parseConfiguration("settings", initial.source),
			title: "第三阶段隔离标题",
			desk: {
				pages: { guestbook: false },
				comments: false,
				now: {
					date: "2026-12-30",
					intro: "隔离近况",
					photo: null,
					notes: [{ title: "在读", text: "测试手记" }],
				},
			},
		};
		const changed = (
			await f.drafts.save(owner, initial.id, {
				requestId: randomUUID(),
				revision: initial.revision,
				source: serializeConfiguration(desired),
			})
		).draft;
		const file = configurationPaths.settings;
		assert.equal(
			parseConfiguration("settings", await readFile(join(f.root, file), "utf8"))
				.title,
			"隔离站点",
		);
		const diff = await f.jobs.diff(owner, {
			targetId: f.target.id,
			draftId: changed.id,
			revision: changed.revision,
		});
		const baseRelease = await f.releases.current();
		f.releases.fail = true;
		const publish = await f.jobs.create(owner, {
			requestId: randomUUID(),
			kind: "publish",
			targetId: f.target.id,
			draftId: changed.id,
			revision: changed.revision,
			base: diff.base,
			confirm: f.target.fingerprint,
			mediaConfirm: diff.mediaConfirm,
		});
		await f.jobs.idle();
		const failed = await f.jobs.get(owner, publish.id);
		assert.equal(failed.status, "failed");
		assert.equal(failed.effects.pushed, true);
		assert.equal(await f.releases.current(), baseRelease);
		assert.equal(
			(await f.drafts.get(changed.id, owner)).source,
			changed.source,
		);
		const committed = await command(
			"git",
			["--git-dir", f.target.remote, "show", "master:" + file],
			f.root,
		);
		assert.equal(
			parseConfiguration("settings", committed).title,
			desired.title,
		);

		const historyPath = "/api/drafts/" + initial.id + "/history";
		assert.deepEqual(
			parseConfiguration("settings", committed).desk?.now,
			desired.desk.now,
		);
		assert.equal(
			(await api.request(historyPath, undefined, false)).status,
			401,
		);
		const reply = await api.request(historyPath);
		const history = await reply.json();
		assert.equal(reply.status, 200, JSON.stringify(history));
		const old = (history.data as { revision: number; source: string }[]).find(
			({ revision }) => revision === initial.revision,
		);
		assert.ok(old);
		const restored = (
			await f.drafts.save(owner, initial.id, {
				requestId: randomUUID(),
				revision: changed.revision,
				source: old.source,
			})
		).draft;
		assert.equal(
			parseConfiguration("settings", restored.source).title,
			"隔离站点",
		);
		assert.equal(
			parseConfiguration("settings", restored.source).desk?.now,
			undefined,
		);
		assert.equal(await f.releases.current(), baseRelease);
		assert.equal(
			await command(
				"git",
				["--git-dir", f.target.remote, "show", "master:" + file],
				f.root,
			),
			committed,
		);

		const fileBytes = await sharp({
			create: { width: 4, height: 4, channels: 3, background: "#659ad4" },
		})
			.png()
			.toBuffer();
		const image = await f.media.upload(
			owner,
			randomUUID(),
			"private.png",
			fileBytes.length,
			Readable.from(fileBytes),
			"article",
		);
		await f.media.idle();
		const preview = "/api/library/" + image.id + "/file/preview";
		assert.equal((await api.request(preview, undefined, false)).status, 401);
		await api.request("/api/logout", {});
		assert.equal((await api.request(historyPath)).status, 401);
	} finally {
		await api.close();
		await f.jobs.close();
		await f.media.close();
		await f.db.close();
	}
});
