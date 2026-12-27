import assert from "node:assert/strict";
import test from "node:test";
import { isRouteEnabled, pageRegistry } from "@/config/pageRegistry";
import {
	buildFootprintSummary,
	countReadableChars,
} from "@/utils/footprint-utils";

test("countReadableChars strips markdown syntax, code blocks, and directives", () => {
	const body = [
		"---",
		"title: Demo",
		"---",
		"# 标题一",
		"你好世界 [链接](https://example.com) ![图](a.png)",
		"::bilibili{bvid='BV1xx'}",
		"```ts",
		"const secret = 123456;",
		"```",
	].join("\n");
	assert.equal(
		countReadableChars(body),
		Array.from("标题一你好世界链接").length,
	);
});

test("buildFootprintSummary strictly excludes drafts and encrypted posts", () => {
	const summary = buildFootprintSummary({
		posts: [
			{
				id: "public-1",
				title: "公开文章 A",
				published: new Date("2026-07-14T08:00:00+08:00"),
				draft: false,
				encrypted: false,
				description: "公开摘要",
				category: "随笔",
				tags: ["AI", "思考"],
				body: "这是公开正文内容。",
				href: "/posts/public-1/",
			},
			{
				id: "draft-1",
				title: "草稿文章",
				published: new Date("2026-08-01T08:00:00+08:00"),
				draft: true,
				body: "绝不能出现在足迹里",
				href: "/posts/draft-1/",
			},
			{
				id: "enc-flag",
				title: "加密文章一",
				published: new Date("2026-09-01T08:00:00+08:00"),
				encrypted: true,
				body: "机密正文",
				href: "/posts/enc-flag/",
			},
			{
				id: "enc-pass",
				title: "加密文章二",
				published: new Date("2026-09-02T08:00:00+08:00"),
				password: "secret-password",
				body: "另一段机密正文",
				href: "/posts/enc-pass/",
			},
		],
		dynamics: [
			{
				id: "dyn-1",
				published: new Date("2026-07-20T12:00:00+08:00"),
				draft: false,
				summary: "今天拆了一张黑胶唱片",
				topics: ["音乐", "日常"],
				href: "/dynamic/dyn-1/",
			},
			{
				id: "dyn-draft",
				published: new Date("2026-07-21T12:00:00+08:00"),
				draft: true,
				summary: "草稿动态不可见",
				topics: ["私密"],
				href: "/dynamic/dyn-draft/",
			},
		],
		bangumi: {
			fetchedAt: "2026-12-02T15:11:48.095Z",
			data: {
				anime: [
					{ type: 2, subject: { date: "2024-07-13" } },
					{ type: 1, subject: { date: "2011-04-06" } },
					{ type: 2, subject: { date: "1995-10-04" } },
				],
				book: [{ type: 2 }],
				music: [{ type: 2 }],
				game: [],
			},
		},
		vndb: {
			fetchedAt: "2026-12-02T15:12:13.533Z",
			data: [
				{ vote: 90, labels: [{ label: "Finished" }, { label: "Voted" }] },
				{ vote: null, labels: [{ label: "Playing" }] },
				{ vote: null, labels: [{ label: "Wishlist" }] },
			],
		},
		circle: {
			generatedAt: "2026-12-11T12:19:43.192Z",
			stats: { friends: 6, active: 5, articles: 52 },
		},
		musicTrackCount: 9,
		galleryAlbumCount: 1,
		siteStartDate: "2026-07-09",
		now: new Date("2026-12-25T00:00:00+08:00"),
	});

	assert.deepEqual(summary.years, [2026]);
	assert.equal(summary.defaultYear, 2026);
	const y2026 = summary.byYear[2026];
	assert.equal(y2026.postCount, 1);
	assert.equal(y2026.longestPost?.id, "public-1");
	assert.equal(y2026.dynamicCount, 1);
	assert.equal(y2026.activeMonths, 1);
	assert.deepEqual(y2026.peakMonth, { month: 7, total: 2 });
	assert.equal(y2026.timeline.length, 2);
	assert.equal(
		y2026.timeline.some(
			(it) => it.id.startsWith("draft") || it.id.startsWith("enc"),
		),
		false,
	);
	assert.equal(summary.bangumi?.animeTotal, 3);
	assert.equal(summary.bangumi?.animeWatched, 2);
	assert.equal(summary.bangumi?.animeWish, 1);
	assert.equal(summary.vndb?.finished, 1);
	assert.equal(summary.vndb?.playing, 1);
	assert.equal(summary.vndb?.wishlist, 1);
	assert.equal(summary.circle?.articles, 52);
	assert.equal(summary.musicTrackCount, 9);
	assert.equal(summary.galleryAlbumCount, 1);
	assert.ok(summary.runningDays > 150);
});

test("pageRegistry enables projects, music, and footprint by default", () => {
	assert.equal(pageRegistry.projects.defaultEnabled, true);
	assert.equal(pageRegistry.music.path, "/music/");
	assert.equal(pageRegistry.music.defaultEnabled, true);
	assert.equal(pageRegistry.footprint.path, "/footprint/");
	assert.equal(pageRegistry.footprint.defaultEnabled, true);

	const flags = Object.fromEntries(
		Object.entries(pageRegistry).map(([k, v]) => [k, v.defaultEnabled]),
	) as Record<keyof typeof pageRegistry, boolean>;

	assert.equal(isRouteEnabled("/projects/seal-dongfang-weixi/", flags), true);
	assert.equal(isRouteEnabled("/music/", flags), true);
	assert.equal(isRouteEnabled("/footprint/", flags), true);
	assert.equal(isRouteEnabled("/music/", { ...flags, music: false }), false);
	assert.equal(
		isRouteEnabled("/footprint/", { ...flags, footprint: false }),
		false,
	);
});

test("年度最长文章按公开正文字数分年计算，纯动态年份不展示", () => {
	const summary = buildFootprintSummary({
		posts: ["短", "最长的文章", "更短"].map((body, index) => ({
			id: String(index),
			title: String(index),
			published: new Date(2025, index, 15),
			body,
			href: `/posts/${index}/`,
		})),
		dynamics: [
			{
				id: "d",
				published: new Date(2026, 3, 12),
				summary: "动态",
				href: "/dynamic/d/",
			},
		],
	});
	assert.equal(summary.byYear[2025].longestPost?.id, "1");
	assert.equal(summary.byYear[2026].longestPost, null);
	assert.equal(summary.allYears.longestPost?.id, "1");
});

test("足迹按站点所在时区的日历日计数，与跨年时间线一致", () => {
	const at = (
		iso: string,
		timeZone = "Asia/Shanghai",
		siteStartDate = "2026-12-31",
	) =>
		buildFootprintSummary({
			posts: [],
			dynamics: [
				{
					id: "d",
					published: new Date(iso),
					summary: "动态",
					href: "/dynamic/d/",
				},
			],
			timeZone,
			siteStartDate,
			now: new Date(iso),
		});
	const before = at("2026-12-31T15:59:59Z");
	assert.equal(before.runningDays, 1);
	assert.equal(before.defaultYear, 2026);
	const after = at("2026-12-31T16:00:00Z");
	assert.equal(after.runningDays, 2);
	assert.equal(after.defaultYear, 2027);
	assert.equal(after.allYears.timeline[0].dateStr, "2027-01-01");
	assert.equal(at("2026-12-30T04:00:00Z").runningDays, 0);
	// A short day at the start of daylight-saving time is still a full calendar day.
	assert.equal(
		at("2026-03-09T00:01:00-04:00", "America/New_York", "2026-03-08")
			.runningDays,
		2,
	);
});
