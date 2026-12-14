import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { analyticsRange } from "../server/analytics.js";
import { breakdown } from "../server/insights.js";
import { configurationPaths } from "../shared/configuration.js";
import { dayMs } from "../shared/insights.js";
import { phaseThreeInsightsFixture } from "./phase3-insights-fixture.js";
import { publication } from "./publish-fixture.js";

test("trusted publication ledger counts exact first-day and first-week windows for encoded historical paths", async () => {
	const root = await mkdtemp(join(tmpdir(), "dc-admin-phase3-ledger-"));
	const settings = join(root, configurationPaths.settings);
	const post = join(root, "src/content/posts/example.mdx");
	await mkdir(dirname(settings), { recursive: true });
	await mkdir(dirname(post), { recursive: true });
	await writeFile(
		settings,
		JSON.stringify({
			version: 1,
			title: "隔离站点",
			subtitle: "fixture",
			description: "本地账本验证",
			keywords: ["fixture"],
			navbarTitle: "隔离站点",
		}),
	);
	await writeFile(post, publication);
	const ledger = join(root, "publications.json");
	const path = "/posts/曾用地址/";
	const encoded = "/posts/" + encodeURIComponent("曾用地址") + "/";
	const stamp = "2026-12-11T02:00:00+08:00";
	const first = Date.parse(stamp);
	const sample = await phaseThreeInsightsFixture(
		Date.parse("2026-12-13T12:34:00+08:00"),
	);
	const { websiteId } = sample.config;
	const save = (firstPublishedAt: string) =>
		writeFile(
			ledger,
			JSON.stringify({ example: { firstPublishedAt, paths: [path] } }),
		);
	const stats = async (now: number) => {
		const range = analyticsRange(new URLSearchParams("range=30d"), now);
		const detail = await breakdown(
			sample.warehouse,
			websiteId,
			range,
			root,
			null,
			sample.eventsFrom,
			ledger,
		);
		const article = detail.articles.find(({ id }) => id === "example");
		assert.ok(article);
		return article;
	};
	try {
		await save(stamp);
		for (const [at, address] of [
			[first - 1, path],
			[first, encoded],
			[first + dayMs - 1, path],
			[first + dayMs, encoded],
			[first + 7 * dayMs - 1, encoded],
			[first + 7 * dayMs, path],
		] as const) {
			await sample.warehouse.query(
				"INSERT INTO website_event SELECT $1,website_id,$2,$3,session_id,visit_id,1,NULL,NULL,hostname FROM website_event WHERE website_id=$4 AND url_path='/posts/example/' AND event_type=1 LIMIT 1",
				[randomUUID(), new Date(at).toISOString(), address, websiteId],
			);
		}
		const open = await stats(sample.clock());
		assert.equal(open.published, "2026-12-10T18:00:00.000Z");
		assert.equal(open.pv, 8);
		assert.equal(open.firstDay, 2);
		assert.equal(open.firstWeek, 6);
		assert.equal(open.weekOpen, true);

		const closed = await stats(first + 8 * dayMs);
		assert.equal(closed.pv, 10);
		assert.equal(closed.firstDay, 2);
		assert.equal(closed.firstWeek, 7);
		assert.equal(closed.weekOpen, false);

		await save("2026-12-11T02:00:00");
		const localTimeOnly = await stats(sample.clock());
		assert.equal(localTimeOnly.pv, 8);
		assert.equal(localTimeOnly.published, null);
		assert.equal(localTimeOnly.firstDay, null);
		assert.equal(localTimeOnly.firstWeek, null);
		assert.equal(localTimeOnly.weekOpen, false);
	} finally {
		await sample.close();
	}
});
