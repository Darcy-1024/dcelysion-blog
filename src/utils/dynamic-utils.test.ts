import type { CollectionEntry } from "astro:content";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	collectDynamicTopicStats,
	collectDynamicTopics,
	dynamicSearchText,
	extractDynamicTopicsFromMarkdown,
	filterDynamicEntries,
	normalizeDynamicTopic,
	parseDynamicSearchQuery,
} from "./dynamic-utils";

test("collects multilingual topics from visible Markdown text in reading order", () => {
	const markdown = [
		"#音乐、#ACG #Música #音楽",
		"",
		"> (#摄影) and **#Live_Set**",
		"",
		"- #手帐",
		"",
		"| A | B |",
		"|---|---|",
		"| #Game-dev | #한국어 |",
	].join("\n");
	assert.deepEqual(extractDynamicTopicsFromMarkdown(markdown), [
		"音乐",
		"ACG",
		"Música",
		"音楽",
		"摄影",
		"Live_Set",
		"手帐",
		"Game-dev",
		"한국어",
	]);
	assert.deepEqual(collectDynamicTopics("ordinary text"), []);
});

test("skips Markdown syntax and excluded HTML without losing adjacent topics", () => {
	const markdown = [
		"## Heading #heading",
		"",
		"Setext #setext",
		"==============",
		"",
		"```css",
		"#fenced",
		"```",
		"",
		"    #indented",
		"",
		"<div>",
		"#html-block",
		"</div>",
		"",
		'::bilibili{title="#directive **#strong** } #quoted" bvid="#video"} #outside',
		"",
		':spoiler[#label]{note="#attribute"} #visible',
		"",
		"`#inline-code` [#link](https://example.com/#destination) ![#image](image.png)",
		"[#ref][key] <https://example.com/#autolink> https://example.com/#url",
		"",
		'[key]: https://example.com/ "#definition"',
		"",
		"example.com/#anchor foo#bar C# \\#foo \\##escaped",
		"",
		"#fff #ffffff #a1b2c3 #ab12 #aabbccdd #1 #2026 #_42 #--",
		"",
		'x <a href="#attr">#inside-link **#nested**</a> <code>#inside-code</code>',
		"x <pre>#inside-pre</pre> <script>#inside-script</script> <style>#inside-style</style>",
		"x <svg><a>#inside-svg</a></svg> #after <svg/> #space",
		"x <span title='#hidden-attr'>#inline-text</span>",
	].join("\n");
	assert.deepEqual(extractDynamicTopicsFromMarkdown(markdown), [
		"outside",
		"visible",
		"after",
		"space",
		"inline-text",
	]);
});

test("merges and validates frontmatter topics, preserving the first spelling", () => {
	assert.deepEqual(
		collectDynamicTopics("#ACG #音乐", [
			" #acg ",
			"#Music",
			"music",
			"#音乐",
			"",
			"#fff",
			"2026",
			"two words",
		]),
		["ACG", "音乐", "Music"],
	);
	assert.equal(normalizeDynamicTopic("  #Live_Set  "), "Live_Set");
	const entry: Pick<CollectionEntry<"dynamic">, "body" | "data"> = {
		body: "Learning C#",
		data: {
			published: new Date(),
			draft: false,
			pinned: false,
			location: "",
			topics: ["#Programming"],
		},
	};
	assert.equal(dynamicSearchText(entry), "learning c# programming");
});

test("parses exact topic queries and ordinary full-text queries", () => {
	assert.deepEqual(parseDynamicSearchQuery(" #音乐 "), {
		topic: "音乐",
		search: "",
	});
	assert.deepEqual(parseDynamicSearchQuery("#ACG 吉他"), {
		topic: "acg",
		search: "吉他",
	});
	assert.deepEqual(parseDynamicSearchQuery("音乐"), {
		topic: "",
		search: "音乐",
	});
	assert.deepEqual(parseDynamicSearchQuery("C#"), { topic: "", search: "c#" });
});

test("combines year, selected topic and search, accepting legacy entries", () => {
	const entries = [
		{
			id: 1,
			published: Date.UTC(2026, 0),
			topics: ["音乐", "Live"],
			searchText: "音乐 吉他",
		},
		{
			id: 2,
			published: Date.UTC(2026, 0),
			topics: ["音乐会", "LIVE"],
			searchText: "音乐会 吉他 c#",
		},
		{
			id: 3,
			published: Date.UTC(2025, 0),
			topics: ["音乐", "live"],
			searchText: "音乐 吉他",
		},
		{ id: 4, published: Date.UTC(2026, 0), searchText: "音乐 吉他 c#" },
	];
	assert.deepEqual(
		filterDynamicEntries(entries, {
			year: "2026",
			topic: "live",
			search: "#音乐 吉他",
		}),
		[entries[0]],
	);
	assert.deepEqual(
		filterDynamicEntries(entries, { topic: "音乐", search: "#音乐会" }),
		[],
	);
	assert.deepEqual(filterDynamicEntries(entries, { search: "音乐" }), entries);
	assert.deepEqual(filterDynamicEntries(entries, { search: "C#" }), [
		entries[1],
		entries[3],
	]);
	assert.deepEqual(filterDynamicEntries(entries, { topic: "未知" }), []);
});

test("counts each normalized topic once per card and keeps first-seen order on ties", () => {
	assert.deepEqual(collectDynamicTopicStats([{}, { topics: [] }]), []);
	assert.deepEqual(
		collectDynamicTopicStats([
			{ topics: ["Live", "ACG", "live"] },
			{ topics: ["音乐", "acg"] },
			{},
		]),
		[
			{ topic: "ACG", count: 2 },
			{ topic: "Live", count: 1 },
			{ topic: "音乐", count: 1 },
		],
	);
});
