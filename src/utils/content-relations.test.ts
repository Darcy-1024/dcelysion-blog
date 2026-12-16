import assert from "node:assert/strict";
import { test } from "node:test";
import type { UserSubjectCollection } from "../types/bangumi";
import type { DynamicAcgRelation } from "../types/dynamic";
import type { VndbUlistEntry } from "../types/vndb";
import {
	acgOfficialHref,
	buildContentRelations,
	compactStandaloneAcgLinks,
	extractRelationLinks,
	isAcgCollectionHref,
	isAcgCover,
	parseAcgTarget,
	parseRelationTarget,
	relationOrigins,
	selectBangumiAcgItems,
	selectVndbAcgItems,
} from "./content-relations";

const origins = relationOrigins("https://blog.dcelysion.cn/");

test("parses exact official and configured ACG work links", () => {
	const options = {
		subjectBaseUrl: "https://bgm.example/subject/",
		vnBaseUrl: "https://vn.example/",
	};
	for (const href of [
		"https://bgm.tv/subject/499",
		"http://bangumi.tv/subject/499/",
		"https://CHII.IN/subject/499?from=note#details",
		"https://bgm.example/subject/499",
	])
		assert.deepEqual(parseAcgTarget(href, options), {
			source: "bangumi",
			id: "499",
		});
	for (const href of [
		"https://vndb.org/v4",
		"https://VNDB.org/V4/?from=note#details",
		"https://vn.example/V4",
	]) {
		assert.deepEqual(parseAcgTarget(href, options), {
			source: "vndb",
			id: "v4",
		});
	}
	for (const href of [
		"https://bgm.tv/subject/499/ep",
		"https://bgm.tv/subject/499///",
		"https://bgm.tv/subject/499/../499",
		"https://bgm.tv/%2e/subject/499",
		"https://bgm.tv/subject/4%39%39",
		"https://vndb.org/v4/chars",
		"https://vndb.org/vndb/v4",
		"https://bgm.tv.example.org/subject/499",
		"https://vn.example/subject/499",
		"https://bgm.tv\\@example.org/subject/499",
		"https://bgm.tv@other.example/subject/499",
		"https://person:secret@bgm.tv/subject/499",
		"https://@vndb.org/v4",
		"https://vndb.org:8443/v4",
		"https://vn\tdb.org/v4",
		"//vndb.org/v4",
		"ftp://vndb.org/v4",
		"javascript:https://vndb.org/v4",
	])
		assert.equal(parseAcgTarget(href, options), null, href);
});

test("matches only allowed origins and exact local route shapes", () => {
	for (const id of [
		"博客100天纪念",
		"AI会让人更聪明还是更愚蠢？",
		"welcome",
		"guide/firefly-layout-system",
	]) {
		const encoded = id.split("/").map(encodeURIComponent).join("/");
		for (const href of [
			`/posts/${id}/`,
			`https://blog.dcelysion.cn/posts/${encoded}.md/?from=dynamic#heading`,
			`https://blog.elysion.moe/posts/${encoded}.mdx`,
		]) {
			assert.deepEqual(parseRelationTarget(href, origins), {
				kind: "post",
				id,
			});
		}
	}
	assert.deepEqual(parseRelationTarget("/gallery/夏天/", origins), {
		kind: "gallery",
		id: "夏天",
	});
	for (const href of [
		"https://example.com/posts/welcome/",
		"https://example.com/gallery/夏天/",
		"https://blog.dcelysion.cn.example.org/posts/welcome/",
		"https://blog.dcelysion.cn@example.org/posts/welcome/",
		"https://user@blog.dcelysion.cn/posts/welcome/",
		"//blog.dcelysion.cn/posts/welcome/",
		"ftp://blog.dcelysion.cn/posts/welcome/",
		"http://blog.dcelysion.cn/posts/welcome/",
		"/posts/welcome%ZZ/",
		"/posts/%E4%BD/",
		"/posts/%2E%2E/welcome/",
		"/posts//welcome/",
		"/posts/welcome//",
		"/posts/welcome%5c/",
		"posts/welcome/",
		"/gallery/nested/album/",
		"/archive/posts/welcome/",
	])
		assert.equal(parseRelationTarget(href, origins), null, href);
	assert.equal(
		parseRelationTarget(
			"https://blog.elysion.moe/posts/welcome/",
			relationOrigins("https://example.org"),
		),
		null,
	);
});

test("visits real Markdown links in order and excludes opaque tokens", () => {
	const markdown = [
		"# [heading](/posts/a/)",
		"",
		"> **[quote](/posts/b/)**",
		"",
		"- [list](/gallery/c/)",
		"- [reference][id]",
		"",
		"[id]: /posts/d/",
		"[unused]: /posts/unused/",
		"",
		"<https://blog.dcelysion.cn/posts/e/> https://blog.elysion.moe/posts/f/",
		"",
		"| [table](/posts/g/) |",
		"| --- |",
		"| [cell](/posts/h/) |",
		"",
		"`[inline code](/posts/ignored/)` ![image](/posts/ignored/) \\[escaped](/posts/ignored/)",
		"",
		"```md",
		"[code](/posts/ignored/)",
		"```",
		"",
		'::card{url="https://blog.dcelysion.cn/posts/ignored/"}',
		":::note",
		"[hidden in directive](/posts/directive/)",
		":::",
		"",
		"inline <span>[hidden in HTML](/posts/html/)</span>",
		"",
		...["a", "code", "pre", "script", "style", "svg"].map(
			(tag) =>
				`inline <${tag}>[hidden](/posts/ignored/) https://blog.dcelysion.cn/posts/ignored/</${tag}>`,
		),
		"",
		'<div><a href="/posts/ignored/">HTML</a> [inside](/posts/ignored/)</div>',
		"",
		"[after HTML](/posts/i/)",
	].join("\n");
	assert.deepEqual(extractRelationLinks(markdown), [
		"/posts/a/",
		"/posts/b/",
		"/gallery/c/",
		"/posts/d/",
		"https://blog.dcelysion.cn/posts/e/",
		"https://blog.elysion.moe/posts/f/",
		"/posts/g/",
		"/posts/h/",
		"/posts/i/",
	]);
});

const post = (id: string) => ({ id, title: id, href: `/posts/${id}/` });
const album = (id: string) => ({ id, title: id, href: `/gallery/${id}/` });
const dynamic = (id: string, published: number) => ({
	id,
	published,
	href: `/dynamic/${id}/`,
	summary: id,
	body: "[mention](/posts/public/) [album](/gallery/public/)",
});

const bangumi: DynamicAcgRelation = {
	kind: "acg",
	source: "bangumi",
	id: "499",
	href: "https://bgm.tv/subject/499",
	title: "Localized & titled",
	originalTitle: "Original title",
};
const vndb: DynamicAcgRelation = {
	kind: "acg",
	source: "vndb",
	id: "v4",
	href: "https://vndb.org/v4",
	title: "Visual novel",
};

test("matches offline targets with internal links in reading order and omits unavailable sources", () => {
	const entry = {
		...dynamic("entry", 1),
		body: "[post](/posts/public/) <https://chii.in/subject/499> [album](/gallery/public/) `https://vndb.org/v9`",
		refs: [
			"https://bangumi.tv/subject/499/?from=refs",
			"https://vndb.org/V4",
			"https://vndb.org/v999",
		],
	};
	const input = {
		origins,
		posts: [post("public")],
		albums: [album("public")],
		dynamics: [entry],
	};
	const relations = (
		options: Partial<Parameters<typeof buildContentRelations>[0]> = {},
	) =>
		buildContentRelations({ ...input, ...options })
			.dynamicRelations.get(entry.id)
			?.map(({ kind, id }) => [kind, id]);
	assert.deepEqual(relations({ acgItems: [bangumi, vndb] }), [
		["post", "public"],
		["acg", "499"],
		["gallery", "public"],
		["acg", "v4"],
	]);
	assert.deepEqual(relations(), [
		["post", "public"],
		["gallery", "public"],
	]);
	assert.deepEqual(
		relations({ acgItems: [bangumi, vndb], bangumiEnabled: false }),
		[
			["post", "public"],
			["gallery", "public"],
			["acg", "v4"],
		],
	);
	assert.deepEqual(
		relations({ acgItems: [bangumi, vndb], vndbEnabled: false }),
		[
			["post", "public"],
			["acg", "499"],
			["gallery", "public"],
		],
	);
});

test("filters disabled categories and applies hide, blur and off to both offline snapshots", () => {
	const subject: UserSubjectCollection = {
		subject_id: 499,
		type: 2,
		tags: [],
		subject: {
			id: 499,
			type: 1,
			name: "A book",
			name_cn: "",
			images: {},
			score: 8,
			tags: [],
		},
	};
	const marked = {
		...subject,
		subject_id: 500,
		subject: { ...subject.subject, id: 500, nsfw: true },
	};
	const tagged = { ...subject, subject_id: 501, tags: ["R18"] };
	const categories = {
		book: true,
		anime: false,
		music: false,
		game: false,
		real: false,
	};
	const bangumiData = {
		book: [subject, marked, tagged],
		anime: [{ ...subject, subject: { ...subject.subject, type: 2 as const } }],
	};
	assert.deepEqual(
		selectBangumiAcgItems(bangumiData, { categories, nsfw: "hide" }),
		[{ category: "book", item: subject, nsfwBlur: false }],
	);
	assert.deepEqual(
		selectBangumiAcgItems(bangumiData, { categories, nsfw: "blur" }).map(
			({ nsfwBlur }) => nsfwBlur,
		),
		[false, true, true],
	);
	assert.deepEqual(
		selectBangumiAcgItems(bangumiData, { categories, nsfw: "off" }).map(
			({ nsfwBlur }) => nsfwBlur,
		),
		[false, false, false],
	);
	assert.deepEqual(
		selectBangumiAcgItems(bangumiData, {
			categories: { ...categories, book: false },
			nsfw: "off",
		}),
		[],
	);
	const novel: VndbUlistEntry = {
		id: "v4",
		vote: null,
		started: null,
		finished: null,
		notes: null,
		labels: [],
		vn: { id: "v4", title: "A visual novel" },
	};
	const sexual = {
		...novel,
		vn: { ...novel.vn, id: "v5", image: { sexual: 2 } },
	};
	const violent = {
		...novel,
		vn: { ...novel.vn, id: "v6", image: { violence: 2 } },
	};
	const taggedVn = {
		...novel,
		vn: { ...novel.vn, id: "v7", tags: [{ name: "R-18" }] },
	};
	const vndbData = [novel, sexual, violent, taggedVn];
	assert.deepEqual(selectVndbAcgItems(vndbData, "hide"), [
		{ item: novel, nsfwBlur: false },
	]);
	assert.deepEqual(
		selectVndbAcgItems(vndbData, "blur").map(({ nsfwBlur }) => nsfwBlur),
		[false, true, true, true],
	);
	assert.deepEqual(
		selectVndbAcgItems(vndbData, "off").map(({ nsfwBlur }) => nsfwBlur),
		[false, false, false, false],
	);
});

test("accepts only canonical ACG IDs, same-source local covers and list routes", () => {
	assert.equal(acgOfficialHref("bangumi", "499"), bangumi.href);
	assert.equal(acgOfficialHref("vndb", "v4"), vndb.href);
	assert.equal(acgOfficialHref("vndb", "v4/chars"), undefined);
	assert.equal(acgOfficialHref("other", "499"), undefined);
	const hash = "a".repeat(64);
	assert.equal(
		isAcgCover("bangumi", `/images/external/bangumi/${hash}.webp`),
		true,
	);
	for (const cover of [
		`/images/external/vndb/${hash}.webp`,
		`//images/external/bangumi/${hash}.webp`,
		`/images/external/bangumi/${hash}.webp?x=1`,
		`https://bgm.tv/${hash}.webp`,
		"/images/external/bangumi/a.webp",
	]) {
		assert.equal(isAcgCover("bangumi", cover), false, cover);
	}
	assert.equal(isAcgCollectionHref("bangumi", "/bangumi/#book"), true);
	assert.equal(isAcgCollectionHref("vndb", "/vndb/"), true);
	for (const href of [
		"/vndb/",
		"//example.org/bangumi/",
		"/bangumi/?subject=499",
		"/bangumi/#%2Fbook",
		"/bangumi/other/",
	]) {
		assert.equal(isAcgCollectionHref("bangumi", href), false, href);
	}
});

test("compacts only top-level standalone links labelled with the URL or title", () => {
	const duplicate = [
		'<p> <a href="https://chii.in/subject/499/?src=x&amp;y=2">https://chii.in/subject/499/?src=x&amp;y=2</a> </p>',
		`<p><a href="${bangumi.href}"><strong>Localized &amp; titled</strong></a></p>`,
		`<p><a href="${bangumi.href}">Original title</a></p>`,
		'<p><a href="https://vndb.org/V4/">Visual novel</a></p>',
	];
	const preserved = [
		`<p>I recommend <a href="${bangumi.href}">${bangumi.title}</a>.</p>`,
		`<p><a href="${bangumi.href}">My personal review</a></p>`,
		'<p><a href="https://bgm.tv/subject/999">https://bgm.tv/subject/999</a></p>',
		`<blockquote>${duplicate[0]}</blockquote>`,
		`<p><a href="${bangumi.href}">Original title<img src="cover.png"></a></p>`,
		`<p><!-- preserve --><a href="${bangumi.href}">Original title</a></p>`,
		`<pre data-raw='keep'>&lt;p&gt;</pre>`,
	];
	const html =
		preserved[0] + duplicate.join("") + preserved.slice(1).join("\n");
	assert.equal(
		compactStandaloneAcgLinks(html, [bangumi, vndb]),
		preserved[0] + preserved.slice(1).join("\n"),
	);
	assert.equal(compactStandaloneAcgLinks(html, []), html);
});

test("preserves source and forward order, deduplicates and sorts mentions", () => {
	const { dynamicRelations, postRelatedDynamics } = buildContentRelations({
		origins,
		posts: [
			{
				...post("public"),
				sourceDynamics: ["old-source", "new-source", "old-source"],
			},
			post("guide/other"),
		],
		albums: [album("public")],
		dynamics: [
			dynamic("old-mention", 1),
			dynamic("new-source", 3),
			dynamic("new-mention", 4),
			{
				...dynamic("old-source", 2),
				refs: [
					"/posts/public.md",
					"/gallery/public/",
					"/posts/guide/other/",
					"/posts/guide/",
				],
			},
		],
	});
	assert.deepEqual(
		postRelatedDynamics
			.get("public")
			?.map(({ id, relation }) => [id, relation]),
		[
			["old-source", "source"],
			["new-source", "source"],
			["new-mention", "mention"],
			["old-mention", "mention"],
		],
	);
	assert.deepEqual(
		dynamicRelations.get("old-source")?.map(({ kind, id }) => [kind, id]),
		[
			["post", "public"],
			["gallery", "public"],
			["post", "guide/other"],
		],
	);
	assert.equal(postRelatedDynamics.get("guide/other")?.[0].relation, "mention");
});

test("fails closed for private or withdrawn entries and disabled routes", () => {
	const input = {
		origins,
		posts: [
			{
				...post("public"),
				sourceDynamics: ["draft-dynamic", "withdrawn", "short"],
			},
			{ ...post("draft"), draft: true, sourceDynamics: ["complete-short-id"] },
			{
				...post("encrypted"),
				encrypted: true,
				sourceDynamics: ["complete-short-id"],
			},
			{
				...post("password"),
				password: " secret ",
				sourceDynamics: ["complete-short-id"],
			},
		],
		albums: [album("public"), { ...album("password"), password: " secret " }],
		dynamics: [
			{
				...dynamic("complete-short-id", 1),
				refs: [
					"/posts/draft/",
					"/posts/encrypted/",
					"/posts/password/",
					"/gallery/password/",
				],
			},
			{ ...dynamic("draft-dynamic", 2), draft: true },
		],
	};
	const enabled = buildContentRelations(input);
	assert.deepEqual(
		enabled.dynamicRelations
			.get("complete-short-id")
			?.map(({ id, kind }) => [kind, id]),
		[
			["post", "public"],
			["gallery", "public"],
		],
	);
	assert.deepEqual([...enabled.dynamicRelations.keys()], ["complete-short-id"]);
	assert.deepEqual([...enabled.postRelatedDynamics.keys()], ["public"]);
	assert.deepEqual(
		enabled.postRelatedDynamics.get("public")?.map(({ relation }) => relation),
		["mention"],
	);
	const noGallery = buildContentRelations({ ...input, galleryEnabled: false });
	assert.deepEqual(
		noGallery.dynamicRelations
			.get("complete-short-id")
			?.map(({ kind }) => kind),
		["post"],
	);
	const noDynamics = buildContentRelations({ ...input, dynamicEnabled: false });
	assert.equal(noDynamics.dynamicRelations.size, 0);
	assert.equal(noDynamics.postRelatedDynamics.size, 0);
});
