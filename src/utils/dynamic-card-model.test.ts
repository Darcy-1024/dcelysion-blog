import assert from "node:assert/strict";
import { test } from "node:test";
import type { DynamicEntry } from "../types/dynamic";
import {
	extractDynamicSummary,
	toDynamicCardModel,
} from "./dynamic-card-model";

test("extracts dynamic summaries from HTML and Markdown", () => {
	assert.equal(
		extractDynamicSummary(
			'<p> Hello &amp; &quot;world&quot;</p>\n<img src="image.png" alt="ignored"> <b>again</b>&nbsp;',
		),
		'Hello & "world" again',
	);
	assert.equal(
		extractDynamicSummary(
			"# Title\n\n**Text** [link](https://example.com) ![image](demo.png) ::bilibili{bvid='sample'}",
			{ format: "markdown" },
		),
		"Title Text link",
	);
	assert.equal(extractDynamicSummary(" <img src='demo.png'> \t\n "), "");
	assert.equal(
		extractDynamicSummary(`<p>${"text".repeat(600)}</p>`, { limit: 2000 }),
		"text".repeat(500),
	);
});

test("preserves sidebar and share text formatting and excludes embedded cards", () => {
	const html =
		'<p>A &copy;<img src="demo.png"></p><div data-bilibili-card>video title</div><p>B</p>';
	assert.equal(extractDynamicSummary(html, { format: "sidebar" }), "A ©B");
	assert.equal(
		extractDynamicSummary(
			`${html}<p><span data-tq-src="original">visible</span><span data-tq-copy-ignore>ignored</span><span data-tq-src="x" data-tq-hard-break>ignored</span></p>`,
			{ format: "share" },
		),
		"A ©\nB\noriginal",
	);
});

const origin = "https://example.com";
const entry: DynamicEntry = {
	id: "2024/entry",
	detailUrl: "/dynamic/2024/entry/",
	published: Date.parse("2024-12-31T23:30:45Z"),
	html: "<p>Content</p>",
	searchText: "content",
	pinned: true,
	location: "  Shanghai  ",
	topics: ["Astro", "前端"],
	images: [
		{
			src: "/original.png",
			alt: "Original",
			title: "Image",
			preview: {
				src: "/preview.webp",
				srcSet: "/preview.webp 640w",
				width: 640,
				height: 480,
			},
		},
		{ src: "/second.jpg", alt: "Second" },
	],
	relations: [
		{ kind: "post", id: "notes/first post", href: "/ignored/", title: "Post" },
		{
			kind: "gallery",
			id: "album",
			href: "/ignored/",
			title: "Album",
			cover: "/cover.webp",
		},
		{
			kind: "acg",
			source: "bangumi",
			id: "499",
			href: "/ignored/",
			title: "Subject",
			cover: `/images/external/bangumi/${"a".repeat(64)}.webp`,
			collectionHref: "/bangumi/#anime",
			badge: "Anime",
			statusText: "Watched",
			score: "9",
			nsfwBlur: true,
		},
	],
};

test("maps entry metadata, images, discussion paths and relation cards", () => {
	const card = toDynamicCardModel(entry, { origin, timezone: "Asia/Shanghai" });
	assert.equal(card.anchorId, "dynamic-2024%2Fentry");
	assert.equal(card.contentId, "dynamic-2024%2Fentry-content");
	assert.equal(card.detailUrl, entry.detailUrl);
	assert.equal(card.permalink, entry.detailUrl);
	assert.equal(card.year, "2024");
	assert.equal(card.datetime, "2024-12-31T23:30:45.000Z");
	assert.match(card.dateText, /12-31 23:30$/);
	assert.equal(card.dateTitle, "2024-12-31 23:30:45 UTC+8");
	assert.equal(card.pinned, true);
	assert.equal(card.location, "Shanghai");
	assert.deepEqual(card.topics, [
		{ topic: "Astro", label: "#Astro", href: "/dynamic/?topic=Astro" },
		{
			topic: "前端",
			label: "#前端",
			href: "/dynamic/?topic=%E5%89%8D%E7%AB%AF",
		},
	]);
	assert.equal(card.hasImage, true);
	assert.deepEqual(card.images[0], {
		src: "/preview.webp",
		previewSrc: "/preview.webp",
		originalSrc: "/original.png",
		srcset: "/preview.webp 640w",
		sizes: "(max-width: 48rem) calc((100vw - 6rem) / 2), 14rem",
		width: 640,
		height: 480,
		alt: "Original",
		title: "Image",
	});
	assert.equal(card.images[1].src, "/second.jpg");
	assert.equal(card.images[1].sizes, undefined);
	assert.equal(card.likePath, "/dynamic/2024/entry");
	assert.equal(
		card.commentSrc,
		"/dynamic/comments/?path=%2Fdynamic%2F2024%2Fentry%2F",
	);
	const [post, gallery, acg] = card.relations;
	assert.equal(post?.kind, "post");
	assert.equal(post.href, "/posts/notes/first%20post/");
	assert.equal(post.icon, "material-symbols:article-outline");
	assert.equal(gallery?.kind, "gallery");
	assert.equal(gallery.href, "/gallery/album/");
	assert.equal(gallery.cover, "/cover.webp");
	assert.equal(acg?.kind, "acg");
	assert.equal(acg.href, "https://bgm.tv/subject/499");
	assert.equal(acg.collectionHref, "/bangumi/#anime");
	assert.equal(acg.sourceLabel, "bangumiLabel");
	assert.equal(acg.badge, "Anime");
	assert.equal(acg.statusText, "Watched");
	assert.equal(acg.score, "9");
	assert.equal(acg.nsfwBlur, true);
});

test("keeps SSR and JSON feed cards equivalent with and without a detail route", () => {
	for (const detailUrl of [entry.detailUrl, undefined]) {
		const input = { ...entry, detailUrl };
		const ssr = toDynamicCardModel(input, { origin });
		const client = toDynamicCardModel(JSON.parse(JSON.stringify(input)), {
			origin,
			pageUrl: `${origin}/dynamic/?topic=Astro&page=2#old`,
		});
		assert.deepEqual(client, {
			...ssr,
			permalink: new URL(ssr.permalink, origin).href,
		});
	}
});

test("keeps detail and sidebar fallbacks and comment overrides", () => {
	const input = { id: "draft", published: entry.published, html: entry.html };
	const detail = toDynamicCardModel(input, {
		surface: "detail",
		commentPath: "/custom/path/",
	});
	assert.equal(detail.permalink, "#dynamic-draft");
	assert.equal(detail.likePath, "/custom/path");
	assert.equal(
		detail.commentSrc,
		"/dynamic/comments/?path=%2Fcustom%2Fpath%2F",
	);
	assert.equal(toDynamicCardModel(input, { surface: "detail" }).commentSrc, "");
	assert.equal(
		toDynamicCardModel(input, { showComments: false }).commentSrc,
		"",
	);
	const sidebar = toDynamicCardModel(input, { surface: "sidebar" });
	assert.equal(sidebar.permalink, "/dynamic/#dynamic-draft");
	assert.equal(sidebar.summary, "Content");
	assert.equal(sidebar.hasImage, false);
});

test("validates routes and covers for relation cards from API data", () => {
	const card = toDynamicCardModel(
		{
			...entry,
			relations: [
				{ kind: "post", id: "../escape", href: "/ignored/", title: "Invalid" },
				{
					kind: "gallery",
					id: "album",
					href: "/ignored/",
					title: "Album",
					cover: "http://external.example/cover",
				},
				{
					kind: "acg",
					source: "vndb",
					id: "v42",
					href: "/ignored/",
					title: "VN",
					collectionHref: "https://external.example/",
					cover: "https://external.example/cover",
					score: " ",
				},
			],
		},
		{ origin },
	);
	assert.equal(card.relations.length, 2);
	const [gallery, acg] = card.relations;
	assert.equal(gallery?.kind, "gallery");
	assert.equal(gallery.cover, undefined);
	assert.equal(acg?.kind, "acg");
	assert.equal(acg.href, "https://vndb.org/v42");
	assert.equal(acg.collectionHref, undefined);
	assert.equal(acg.cover, undefined);
	assert.equal(acg.score, undefined);
});
