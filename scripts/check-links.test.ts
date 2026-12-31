import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commentConfig } from "../src/config/commentConfig";
import { dynamicConfig } from "../src/config/dynamicConfig";
import { desk } from "../src/config/manifest-adapters";
import { resolvePageFlags } from "../src/config/pageRegistry";
import type { FriendLink } from "../src/types/friendsConfig";
import {
	extractLinksFromMarkdown,
	formatMarkdownReport,
	inspectInternalLinks,
	isSafePublicUrl,
	type ProbeFetcher,
	probeSingleUrl,
	runHealthCheck,
} from "./check-links";

test("extractLinksFromMarkdown 跳过代码块与行内代码并准确保留行号", () => {
	const md = [
		"普通段落 [站内](/archive/) 和 [[target-post|别名]]",
		"```md",
		"[代码块中的假链接](/does-not-exist/) [[fake-wiki]]",
		"```",
		"行内代码 `[[ignored]]` 后接 ![图片](./images/pic.avif)",
		'<a href="https://example.test/doc">外链</a>',
	].join("\n");

	const links = extractLinksFromMarkdown(md, 10);
	assert.deepEqual(
		links.map((l) => [l.kind, l.target, l.line]),
		[
			["wiki", "target-post", 10],
			["markdown", "/archive/", 10],
			["image", "./images/pic.avif", 14],
			["html", "https://example.test/doc", 15],
		],
	);
});

test("isSafePublicUrl 拦截本地回环、私网 IP 与占位域名", async () => {
	assert.equal((await isSafePublicUrl("http://127.0.0.1/test")).safe, false);
	assert.equal((await isSafePublicUrl("http://192.168.1.1/admin")).safe, false);
	assert.equal((await isSafePublicUrl("https://localhost:4321/")).safe, false);
	assert.equal(
		(await isSafePublicUrl("https://example.invalid/a")).safe,
		false,
	);
	assert.equal(
		(
			await isSafePublicUrl("https://public.site/ok", async () => [
				"93.184.216.34",
			])
		).safe,
		true,
	);
	assert.equal(
		(await isSafePublicUrl("https://rebind.site/ok", async () => ["10.0.0.5"]))
			.safe,
		false,
	);
});

test("runHealthCheck 严格跳过草稿与加密文章，检查站内 Wiki/相对路径、外链与友链且不改变友链顺序", async () => {
	const root = await mkdtemp(join(tmpdir(), "dc-links-test-"));
	try {
		await mkdir(join(root, "src/content/posts/images"), { recursive: true });
		await mkdir(join(root, "src/content/dynamic/images"), { recursive: true });
		await mkdir(join(root, "public/assets"), { recursive: true });

		await writeFile(join(root, "src/content/posts/images/ok.avif"), "avif");
		await writeFile(join(root, "public/assets/logo.png"), "png");

		// Public target post with explicit slug
		await writeFile(
			join(root, "src/content/posts/target.md"),
			[
				"---",
				'title: "目标文章"',
				"slug: custom-target",
				"published: 2026-10-01",
				"draft: false",
				"---",
				"正文",
			].join("\n"),
		);

		// Draft post — MUST be skipped from scanning AND flagged if linked from public post
		await writeFile(
			join(root, "src/content/posts/secret-draft.md"),
			[
				"---",
				'title: "私密草稿"',
				"published: 2026-10-02",
				"draft: true",
				"---",
				"[绝不能被扫描或泄露的外链](https://secret-draft.test/leak) [[missing-inside-draft]]",
			].join("\n"),
		);

		// Encrypted post — MUST be skipped from scanning (fail-closed)
		await writeFile(
			join(root, "src/content/posts/locked.md"),
			[
				"---",
				'title: "加密文章"',
				"published: 2026-10-03",
				"draft: false",
				"encrypted: true",
				'password: "dummy"',
				"---",
				"[加密正文外链绝不能访问](https://secret-encrypted.test/leak)",
			].join("\n"),
		);

		// Public post containing valid + broken internal links and external URLs
		await writeFile(
			join(root, "src/content/posts/main.md"),
			[
				"---",
				'title: "主文章"',
				"published: 2026-10-04",
				"draft: false",
				"---",
				"有效 Wiki [[custom-target]] 和有效相对图 ![ok](./images/ok.avif) 和有效静态资源 [logo](/assets/logo.png)",
				"坏 Wiki [[missing-post]] 和指向草稿 [[secret-draft]]",
				"坏相对图 ![bad](./images/missing.avif) 和禁用路由 [赞助](/sponsor/)",
				"外链 [ok](https://ok.test/page) [head405](https://fallback.test/page) [bot403](https://bot.test/page) [dead404](https://dead.test/page)",
			].join("\n"),
		);

		// Public dynamic
		await writeFile(
			join(root, "src/content/dynamic/2026-12-01.md"),
			[
				"---",
				"published: 2026-12-01",
				"---",
				"动态引用公开文章 [主文章](/posts/main/) 和去重外链 [ok](https://ok.test/page)",
			].join("\n"),
		);

		const friends: FriendLink[] = [
			{
				title: "正常友链",
				imgurl: "https://friend-ok.test/avatar.png",
				desc: "ok",
				siteurl: "https://friend-ok.test/",
				feed: "https://friend-ok.test/rss.xml",
				tags: ["Blog"],
				weight: 10,
				enabled: true,
			},
			{
				title: "失效友链",
				imgurl: "https://friend-dead.test/avatar.png",
				desc: "dead",
				siteurl: "https://friend-dead.test/",
				tags: ["Blog"],
				weight: 99,
				enabled: true,
			},
			{
				title: "停用友链",
				imgurl: "https://friend-disabled.test/avatar.png",
				desc: "disabled",
				siteurl: "https://friend-disabled.test/",
				tags: ["Blog"],
				weight: 50,
				enabled: false,
			},
		];

		const seenUrls = new Set<string>();
		let headFallbackCalls = 0;
		const fetcher: ProbeFetcher = async (url, init) => {
			seenUrls.add(url);
			if (url === "https://fallback.test/page") {
				headFallbackCalls++;
				return { status: init.method === "HEAD" ? 405 : 200, url };
			}
			if (url === "https://bot.test/page") return { status: 403, url };
			if (url === "https://dead.test/page") return { status: 404, url };
			if (url.startsWith("https://friend-dead.test")) {
				throw new Error("ECONNREFUSED");
			}
			return { status: 200, url };
		};

		const report = await runHealthCheck({
			rootDir: root,
			friends,
			fetcher,
			skipSafetyCheck: true,
			concurrency: 3,
			timeoutMs: 2_000,
		});

		// Privacy fail-closed: draft & encrypted URLs were never probed or leaked.
		assert.equal(report.scanned.publicPosts, 2);
		assert.equal(report.scanned.skippedPrivateOrDraftPosts, 2);
		assert.equal(report.scanned.publicDynamics, 1);
		assert.equal(report.scanned.enabledFriends, 2);
		assert.ok(!seenUrls.has("https://secret-draft.test/leak"));
		assert.ok(!seenUrls.has("https://secret-encrypted.test/leak"));
		assert.ok(!seenUrls.has("https://friend-disabled.test/"));

		// Internal link checks
		const reasons = report.internalIssues.map((i) => i.reason).sort();
		assert.deepEqual(reasons, [
			"RELATIVE_FILE_NOT_FOUND",
			"ROUTE_DISABLED_IN_REGISTRY",
			"WIKI_TARGET_IS_DRAFT",
			"WIKI_TARGET_NOT_FOUND",
		]);

		// External deduplication + HEAD->GET fallback + status classification
		assert.equal(report.summary.externalTotal, 4);
		assert.equal(report.summary.externalOk, 2);
		assert.equal(report.summary.externalWarn, 1);
		assert.equal(report.summary.externalBroken, 1);
		assert.equal(headFallbackCalls, 2);

		// Friend links preserve input order (do NOT sort by weight)
		assert.deepEqual(
			report.friendResults.map((f) => [f.title, f.status]),
			[
				["正常友链", "ok"],
				["失效友链", "broken"],
			],
		);

		// Markdown report contains summary without leaking skipped private URLs
		const mdReport = formatMarkdownReport(report);
		assert.ok(mdReport.includes("跳过草稿/加密 2 篇"));
		assert.ok(!mdReport.includes("secret-draft.test"));
		assert.ok(!mdReport.includes("secret-encrypted.test"));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("离线巡检与页面注册表、动态评论守卫一致", async (t) => {
	const rootDir = await mkdtemp(join(tmpdir(), "dc-links-pages-"));
	t.after(() => rm(rootDir, { recursive: true, force: true }));
	const posts = join(rootDir, "src/content/posts");
	await mkdir(posts, { recursive: true });
	await writeFile(
		join(posts, "index.md"),
		"[音乐](/music/) [足迹](/footprint?year=2026) [评论](/dynamic/comments/) [未知](/music/unknown/)",
	);
	const report = await runHealthCheck({ rootDir, offline: true });
	assert.equal(report.summary.internalTotal, 4);
	const flags = resolvePageFlags(process.env, desk.pages);
	const disabled = [];
	if (!flags.music) disabled.push("/music/");
	if (!flags.footprint) disabled.push("/footprint?year=2026");
	if (
		!flags.dynamic ||
		dynamicConfig.showComment === false ||
		commentConfig.type === "none"
	)
		disabled.push("/dynamic/comments/");
	assert.deepEqual(
		report.internalIssues.map(({ target }) => target),
		[...disabled, "/music/unknown/"],
	);
});

test("巡检此刻配置和公开项目正文，并验证实际存在的详情页", async (t) => {
	const rootDir = await mkdtemp(join(tmpdir(), "dc-links-details-"));
	t.after(() => rm(rootDir, { recursive: true, force: true }));
	const fixture = {
		"src/content/posts/index.md": [
			"---\nseries: 系列 Test\n---",
			"[此刻](/now/) [项目](/projects/hello-world/) [自定项目](/projects/custom/) [草稿项目](/projects/private/)",
			"[系列](/series/%E7%B3%BB%E5%88%97-test) [不存在](/series/missing/) [只有草稿的系列](/series/draft-only/)",
			"[相册](/gallery/existing/) [自动相册](/gallery/automatic/) [不存在](/gallery/missing/)",
		].join("\n"),
		"src/content/posts/draft.md":
			"---\ndraft: true\nseries: Draft Only\n---\n[草稿](/draft-body/)",
		"src/content/projects/Hello World.mdx":
			'[此刻](/now/) <a href="/missing-in-project/">链接</a>',
		"src/content/projects/ignored-name.md":
			"---\nslug: custom\n---\n[项目](/projects/hello-world/)",
		"src/content/projects/private.md":
			"---\ndraft: true\n---\n[草稿](/draft-project-body/)",
		"src/content/dynamic/snapshot.md": "![此刻图片](./images/current.avif)",
		"src/content/dynamic/images/current.avif": "fixture",
		"src/config/manifests/gallery.json": JSON.stringify({
			version: 1,
			albums: [{ id: "existing", name: "已有相册" }],
		}),
	};
	for (const [file, body] of Object.entries(fixture)) {
		await mkdir(join(rootDir, file, ".."), { recursive: true });
		await writeFile(join(rootDir, file), body);
	}

	const settingsPath = "src/config/manifests/settings.json";
	const settings = {
		desk: {
			pages: {
				projects: true,
				dynamic: true,
				series: true,
				gallery: true,
				music: false,
			},
			now: {
				date: "2026-12-31",
				intro: "近况",
				photo: {
					entry: "snapshot",
					file: "current.avif",
					alt: "快照",
					caption: "",
				},
				notes: [
					{
						title: "站内",
						text: "一",
						link: { label: "项目", path: "/projects/missing/" },
					},
					{
						title: "外部",
						text: "二",
						link: { label: "链接", path: "https://public.test/" },
					},
					{
						title: "隐藏",
						text: "三",
						link: { label: "音乐", path: "/music/" },
					},
				],
			},
		},
	};
	const raw = JSON.stringify(settings, null, 2);
	await writeFile(join(rootDir, settingsPath), raw);
	const report = await runHealthCheck({ rootDir, offline: true });
	assert.equal(report.scanned.publicProjects, 2);
	assert.equal(report.scanned.nowConfigLinks, 3);
	assert.deepEqual(
		report.internalIssues.map(({ target }) => target),
		[
			"/projects/private/",
			"/series/missing/",
			"/series/draft-only/",
			"/gallery/missing/",
			"/missing-in-project/",
			"/projects/missing/",
		],
	);
	const configLine = (target: string) =>
		raw.split("\n").findIndex((line) => line.includes(JSON.stringify(target))) +
		1;
	assert.deepEqual(report.internalIssues.at(-1), {
		source: settingsPath,
		line: configLine("/projects/missing/"),
		kind: "html",
		target: "/projects/missing/",
		status: "broken",
		reason: "INTERNAL_ROUTE_NOT_FOUND",
	});
	assert.deepEqual(
		inspectInternalLinks(rootDir).externalRefs.get("https://public.test/"),
		[{ source: settingsPath, line: configLine("https://public.test/") }],
	);

	await writeFile(
		join(rootDir, "src/content/dynamic/snapshot.md"),
		"照片已从动态移除",
	);
	const stale = await runHealthCheck({ rootDir, offline: true });
	assert.ok(
		stale.internalIssues.some(
			({ reason, line }) =>
				reason === "NOW_PHOTO_NOT_FOUND_IN_DYNAMIC" &&
				line === configLine("current.avif"),
		),
	);

	settings.desk.pages.projects = false;
	settings.desk.pages.dynamic = false;
	await writeFile(join(rootDir, settingsPath), JSON.stringify(settings));
	const disabled = await runHealthCheck({ rootDir, offline: true });
	assert.equal(disabled.scanned.publicProjects, 0);
	assert.equal(disabled.scanned.nowConfigLinks, 1);
	assert.ok(
		disabled.internalIssues.some(
			({ target, reason }) =>
				target === "/projects/custom/" &&
				reason === "ROUTE_DISABLED_IN_REGISTRY",
		),
	);
	assert.ok(
		disabled.internalIssues.every(
			({ source }) => source !== settingsPath && !source.includes("/projects/"),
		),
	);
});

test("无法确认公开地址时中止，IPv6 字面量无需 DNS", async () => {
	let lookups = 0;
	const unavailable = async () => {
		lookups++;
		throw new Error("offline");
	};
	for (const url of [
		"http://[::1]/",
		"http://localhost./",
		"https://user:pass@host.test/",
	]) {
		assert.equal((await isSafePublicUrl(url, unavailable)).safe, false);
	}
	assert.equal(lookups, 0);
	assert.deepEqual(
		await isSafePublicUrl("https://unavailable.test/", unavailable),
		{ safe: false, reason: "DNS_LOOKUP_FAILED" },
	);
});

test("巡检对每次跳转复核目标，保留相对跳转与 HEAD 到 GET 的回退", async () => {
	const start = "https://93.184.216.34/";
	const calls: string[] = [];
	const fetcher: ProbeFetcher = async (target, options) => {
		assert.equal(options.redirect, "manual");
		calls.push(`${options.method} ${target}`);
		if (target === start) {
			return { status: 302, headers: new Headers({ location: "/page" }) };
		}
		if (options.method === "HEAD") return { status: 405 };
		return { status: 301, headers: new Headers({ location: "http://[::1]/" }) };
	};
	const blocked = await probeSingleUrl(start, { timeoutMs: 1000, fetcher });
	assert.equal(blocked.status, "skipped");
	assert.equal(blocked.reason, "PRIVATE_IP_BLOCKED");
	assert.deepEqual(calls, [
		`HEAD ${start}`,
		`HEAD ${start}page`,
		`GET ${start}`,
		`GET ${start}page`,
	]);
	const ok = await probeSingleUrl(start, {
		timeoutMs: 1000,
		fetcher: async (url) =>
			url === start
				? { status: 307, headers: new Headers({ location: "page" }) }
				: { status: 200 },
	});
	assert.equal(ok.status, "ok");
	assert.equal(ok.finalUrl, `${start}page`);
});

test("巡检限制跳转次数且超时后终止请求", async () => {
	const start = "https://93.184.216.34/";
	const loop = await probeSingleUrl(start, {
		timeoutMs: 1000,
		fetcher: async () => ({
			status: 308,
			headers: new Headers({ location: "/" }),
		}),
	});
	assert.equal(loop.status, "broken");
	assert.match(loop.reason, /REDIRECT_LIMIT/);
	const expired = await probeSingleUrl(start, {
		timeoutMs: 10,
		fetcher: async () => new Promise(() => {}),
	});
	assert.equal(expired.reason, "TIMEOUT");
});
