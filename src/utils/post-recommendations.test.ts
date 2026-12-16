import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { slug } from "github-slugger";
import matter from "gray-matter";
import {
	getChronologicalPostNeighbors,
	planPostRecommendations,
	type RecommendationPost,
} from "./post-recommendations";

type TestPost = RecommendationPost & {
	data: RecommendationPost["data"] & { pinned?: boolean };
};

function post(id: string, data: Partial<TestPost["data"]> = {}): TestPost {
	return {
		id,
		data: { title: id, published: new Date("2024-01-01"), ...data },
	};
}

function unrelated(count: number): TestPost[] {
	return Array.from({ length: count }, (_, index) =>
		post(`candidate-${index}`),
	);
}

test("adapts the item limit to the filtered and deduplicated candidate count", () => {
	const current = post("current");
	for (const [count, expected] of [
		[0, 0],
		[1, 1],
		[2, 2],
		[4, 2],
		[5, 3],
		[7, 3],
		[8, 4],
		[12, 4],
	]) {
		const candidates = [
			...unrelated(count),
			post("/current.mdx/"),
			post("excluded"),
			post("draft", { draft: true }),
			post("encrypted", { encrypted: true }),
			post("opted-out", { recommend: false }),
			post("welcome", { category: " 公告 " }),
			...(count > 0 ? [post("/candidate-0.md/")] : []),
		];
		const { items } = planPostRecommendations(
			current,
			candidates,
			new Set(["/excluded.md/"]),
		);
		assert.equal(items.length, expected, `${count} available candidates`);
		assert.equal(new Set(items.map(({ post }) => post.id)).size, expected);
	}
});

test("omits announcements and opt-outs from automatic picks unless the announcement opts in", () => {
	const current = post("current", { tags: ["astro"] });
	const { items } = planPostRecommendations(current, [
		post("welcome", { category: " 公告 ", tags: ["astro"] }),
		post("opted-in", { category: "公告", recommend: true, tags: ["astro"] }),
		post("opted-out", { recommend: false, tags: ["astro"] }),
		post("private", { recommend: true, encrypted: true }),
		post("reader"),
	]);
	assert.deepEqual(
		items.map(({ post }) => post.id),
		["opted-in", "reader"],
	);
});

test("preserves manual order across ID spellings and filters private and neighboring posts", () => {
	const current = post("current", {
		related: [
			"/nested/second.md/",
			"nested/second.mdx",
			"/draft",
			"encrypted.mdx",
			"current.md",
			"/first/",
			"previous",
			"missing",
		],
	});
	const { items, headingKind } = planPostRecommendations(
		current,
		[
			current,
			post("first", { recommend: false }),
			post("nested/second", { category: "公告" }),
			post("draft", { draft: true }),
			post("encrypted", { encrypted: true }),
			post("previous.md"),
		],
		new Set(["/previous.mdx/"]),
	);
	assert.deepEqual(
		items.map(({ post, tier }) => [post.id, tier]),
		[
			["nested/second", "manual"],
			["first", "manual"],
		],
	);
	assert.equal(headingKind, "furtherReading");
});

test("prefers adjacent series entries, then series order, ahead of newer tag matches", () => {
	const current = post("current", {
		series: "专题",
		seriesOrder: 30,
		tags: ["astro"],
	});
	const candidates = [
		post("unit-zero", { series: "专题", seriesOrder: 0 }),
		post("unit-one", { series: "专题", seriesOrder: 10 }),
		post("unit-two", { series: "专题", seriesOrder: 20 }),
		post("unit-four", { series: "专题", seriesOrder: 40 }),
		post("unit-five", { series: "专题" }),
		post("new", { tags: ["astro"], published: new Date("2026-11-01") }),
	];
	const plan = planPostRecommendations(current, candidates);
	assert.deepEqual(
		plan.items.map(({ post }) => post.id),
		["unit-two", "unit-four", "unit-one"],
	);
	assert.ok(plan.items.every(({ tier }) => tier === "related"));
	const withoutNeighbors = planPostRecommendations(
		current,
		candidates,
		new Set(["unit-two", "unit-four"]),
	);
	assert.deepEqual(
		withoutNeighbors.items.map(({ post }) => post.id),
		["unit-one", "unit-five"],
	);
});

test("ranks tag count, tag Jaccard similarity, then category ahead of title and exploration", () => {
	const current = post("current", {
		tags: ["astro", "svelte"],
		category: "开发",
		title: "阅读排版与中文字体 Typography",
	});
	const candidates = [
		post("tag-many", { tags: [" Astro ", "SVELTE", "CSS", "JS", "TS", "Web"] }),
		post("tag-focused", { tags: ["ASTRO"] }),
		post("tag-broad", { tags: ["astro", "tailwind"] }),
		post("same-category", { category: " 开发 " }),
		post("title", { title: "Typography 的中文字体设计" }),
		...unrelated(3),
	];
	const plan = planPostRecommendations(current, candidates);
	assert.deepEqual(
		plan.items.map(({ post }) => post.id),
		["tag-many", "tag-focused", "tag-broad", "same-category"],
	);
	assert.equal(plan.headingKind, "furtherReading");
	const next = planPostRecommendations(current, candidates.slice(4));
	assert.equal(next.items[0]?.post.id, "title");
	assert.equal(next.items[0]?.tier, "related");
	assert.equal(next.headingKind, "continueReading");
});

test("title stop words and single characters do not create a related match", () => {
	const current = post("current", { title: "这是为中文排版的 The Handbook" });
	const { items, headingKind } = planPostRecommendations(current, [
		post("unrelated", { title: "这是为咖啡冲煮的 The Recipe" }),
		post("also-unrelated", { title: "它是为数码相机的 The Review" }),
	]);
	assert.deepEqual(
		items.map(({ tier }) => tier),
		["explore", "explore"],
	);
	assert.equal(headingKind, "browseMore");
});

test("exploration is seeded by both IDs and independent of input order and wall time", () => {
	const candidates = unrelated(24);
	const first = planPostRecommendations(post("one"), candidates);
	const reversed = planPostRecommendations(
		post("one"),
		candidates.toReversed(),
	);
	const second = planPostRecommendations(post("another"), candidates);
	assert.deepEqual(first, reversed);
	assert.notDeepEqual(first.items, second.items);
	assert.equal(first.headingKind, "browseMore");
	const mixed = planPostRecommendations(
		post("one", { related: ["candidate-0"] }),
		candidates,
	);
	assert.equal(mixed.headingKind, "continueReading");
	assert.deepEqual(
		mixed.items.map(({ tier }) => tier),
		["manual", "explore", "explore", "explore"],
	);
});

test("builds a chronological chain with ID tie breaks, ignoring pinning and announcements", () => {
	const posts = [
		post("welcome", {
			category: " 公告 ",
			pinned: true,
			published: new Date("2025-03-01"),
		}),
		post("old", { pinned: true }),
		post("tie-b", { published: new Date("2025-01-01") }),
		post("tie-a", { published: new Date("2025-01-01") }),
		post("new", { published: new Date("2025-02-01") }),
	];
	const neighbors = getChronologicalPostNeighbors(posts);
	assert.deepEqual([...neighbors.keys()], ["new", "tie-a", "tie-b", "old"]);
	assert.deepEqual(neighbors.get("tie-a"), {
		nextSlug: "new",
		nextTitle: "new",
		prevSlug: "tie-b",
		prevTitle: "tie-b",
	});
	assert.equal(neighbors.get("new")?.nextSlug, undefined);
	assert.equal(neighbors.get("old")?.prevSlug, undefined);
	assert.deepEqual(
		posts.map(({ id }) => id),
		["welcome", "old", "tie-b", "tie-a", "new"],
	);
});

test("the five public blog posts keep welcome out of navigation and expose honest recommendations", () => {
	const posts = [
		"AI会让人更聪明还是更愚蠢？",
		"从不喊欧尼酱的她为何成为妹系经典",
		"入站必看",
		"博客100天纪念",
		"当知识不再为我们而压缩",
	].map((name) => {
		const file = new URL(
			`../content/posts/${encodeURIComponent(name)}.md`,
			import.meta.url,
		);
		const { data } = matter(readFileSync(file, "utf8"));
		assert.ok(!data.draft && !data.encrypted && !data.password, name);
		return post(data.slug ?? slug(name), {
			...data,
			published: new Date(data.published),
		});
	});
	const [ai, anime, welcome, anniversary, knowledge] = posts;
	const neighbors = getChronologicalPostNeighbors(posts);
	assert.deepEqual(
		[...neighbors.keys()],
		[knowledge.id, anime.id, anniversary.id, ai.id],
	);

	const expected = [
		[ai, 2, "continueReading"],
		[anime, 1, "browseMore"],
		[welcome, 2, "browseMore"],
		[anniversary, 1, "browseMore"],
		[knowledge, 2, "continueReading"],
	] as const;
	for (const [current, count, heading] of expected) {
		const { nextSlug, prevSlug } = neighbors.get(current.id) ?? {};
		const excluded = new Set(
			[nextSlug, prevSlug].filter((id) => id !== undefined),
		);
		const { items, headingKind } = planPostRecommendations(
			current,
			posts,
			excluded,
		);
		assert.equal(items.length, count, current.id);
		assert.equal(headingKind, heading, current.id);
		assert.ok(
			items.every(
				({ post }) => post.id !== welcome.id && !excluded.has(post.id),
			),
		);
		if (current === ai) assert.equal(items[0]?.post.id, knowledge.id);
		if (current === knowledge) assert.equal(items[0]?.post.id, ai.id);
	}
});
