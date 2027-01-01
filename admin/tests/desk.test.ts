import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import sharp from "sharp";
import {
	articleImages,
	projectAlbum,
} from "../../src/utils/album-projection.js";
import {
	changePart,
	chunks,
	offset,
	shiftAnchor,
	suggestedName,
} from "../client/compose.js";
import { EditorSession, type SaveRequest } from "../client/editor-session.js";
import { jobStatus, running } from "../client/publication.js";
import { articles } from "../server/articles.js";
import { DraftError, hash } from "../server/drafts.js";
import { command, writeControlled } from "../server/executor.js";
import { releaseReader, verifiedCommit } from "../server/verified.js";
import { frontmatter, insertImage } from "../shared/editor.js";
import { mediaMarker } from "../shared/media.js";
import { fixture } from "./fixture.js";
import { mediaFixture } from "./media-fixture.js";
import { publication } from "./publish-fixture.js";

const failure = (code: string) => (error: unknown) =>
	error instanceof DraftError && error.code === code;
const query = (values: Record<string, string>) => new URLSearchParams(values);
const edited =
	"---\ntitle: 正文与插图\npublished: 2026-12-10\ncategory: 写作\ntags: [随笔, 设计]\ndraft: false\n---\n\n一个可以检索的正文标记。\n";

test("article desk preserves separate copies and filters the owner-specific list", async () => {
	const f = await fixture();
	try {
		await writeFile(join(f.root, "src/content/posts/example.mdx"), edited);
		const owner = 7;
		const working = (
			await f.drafts.create(owner, {
				requestId: randomUUID(),
				kind: "posts",
				path: "example.mdx",
				fromSource: true,
			})
		).draft;
		const copySource = edited.replace("正文与插图", "副本标题");
		const copies = await Promise.all(
			["甲", "乙"].map(
				async (suffix) =>
					(
						await f.drafts.create(owner, {
							requestId: randomUUID(),
							copyFrom: working.id,
							source: copySource + suffix,
						})
					).draft,
			),
		);
		const saved = await f.drafts.save(owner, copies[0].id, {
			requestId: randomUUID(),
			revision: 1,
			source: `${copySource}只编辑甲`,
		});
		assert.equal(saved.draft.revision, 2);
		assert.equal(
			(await f.drafts.get(copies[1].id, owner)).source,
			`${copySource}乙`,
		);
		assert.equal((await f.drafts.get(working.id, owner)).source, edited);
		assert.equal(
			await readFile(join(f.root, "src/content/posts/example.mdx"), "utf8"),
			edited,
		);
		const matched = {
			q: "检索的正文",
			category: "写作",
			tag: "随笔",
			size: "2",
		};
		const first = await articles(f.drafts, owner, query(matched), null);
		const second = await articles(
			f.drafts,
			owner,
			query({ ...matched, page: "2" }),
			null,
		);
		assert.equal(first.verified, false);
		assert.equal(first.total, 3);
		assert.equal(first.pages, 2);
		assert.deepEqual(first.categories, ["写作"]);
		assert.deepEqual(new Set(first.tags), new Set(["随笔", "设计"]));
		const rows = [...first.items, ...second.items];
		assert.deepEqual(
			new Set(rows.map((r) => r.draftId)),
			new Set([working.id, ...copies.map((copy) => copy.id)]),
		);
		assert.equal(rows.filter((row) => row.copy).length, 2);
		assert.equal(
			(await articles(f.drafts, owner, query({ tag: "不存在" }), null)).total,
			0,
		);
		assert.equal(
			(await articles(f.drafts, owner, query({ category: "不存在" }), null))
				.total,
			0,
		);
		assert.equal(
			(await articles(f.drafts, 8, query({ q: "副本标题" }), null)).total,
			0,
		);
		const live = {
			commit: "a".repeat(40),
			posts: new Map([[working.contentId, hash(edited)]]),
			photos: [],
		};
		const status = await articles(
			f.drafts,
			owner,
			query({ status: "published" }),
			live,
		);
		assert.equal(status.verified, true);
		assert.equal(
			status.items.find((row) => row.draftId === working.id)?.revised,
			false,
		);
		assert.equal(
			status.items.find((row) => row.draftId === copies[0].id)?.revised,
			true,
		);
		assert.equal(
			(await articles(f.drafts, owner, query({ recent: "1" }), live)).total,
			2,
		);
	} finally {
		await f.db.close();
	}
});

function latch() {
	let resolve = () => {};
	const promise = new Promise<void>((ready) => {
		resolve = ready;
	});
	return { promise, resolve };
}
const homeOrigins = ["https://dcelysion.cn", "https://home.dcelysion.cn"];
const routeOrigins = [
	["cloudflare", "https://blog.elysion.moe"],
	["edgeone", "https://blog.dcelysion.cn"],
];
function evidence(sha = "a".repeat(40)) {
	const probe = {
		path: "/__route/probe-v1.bin",
		bytes: 32768,
		sha256: "9ab5674dfb044ce308d393fc756a895a5808b8651dc9b5c6c506886369559d26",
	};
	const version = {
		schema: 1,
		sourceRevision: sha,
		releaseId: `blog-${sha}`,
		publicTreeSha256: "b".repeat(64),
		deploymentEligible: true,
		buildProvenance: "github-actions",
		probe,
	};
	const headers = {
		"cache-control": "no-store, no-transform",
		"x-content-type-options": "nosniff",
	};
	const report = {
		expectedRevision: sha,
		passed: true,
		errors: [] as string[],
		routes: routeOrigins.map(([source, origin]) => ({
			source,
			origin,
			checks: homeOrigins.map((homepageOrigin) => ({
				homepageOrigin,
				results: [
					{
						valid: true,
						status: 200,
						pathname: probe.path,
						bytes: probe.bytes,
						sha256: probe.sha256,
						headers,
					},
					{
						valid: true,
						status: 200,
						pathname: "/__route/version.json",
						version: structuredClone(version),
						headers,
					},
				],
			})),
		})),
	};
	return { report, version };
}

test("v2 release evidence requires all homepage origins and live HTML on both sites", () => {
	const { report, version } = evidence();
	const expanded = {
		...report,
		reportVersion: 2,
		routes: report.routes.map((route) => ({
			...route,
			home: { valid: true, status: 200 },
			checks: [
				...route.checks,
				...["https://www.dcelysion.cn", "https://elysion.moe"].map(
					(homepageOrigin) => ({ ...route.checks[0], homepageOrigin }),
				),
			],
		})),
	};
	assert.equal(verifiedCommit(expanded, version), report.expectedRevision);
	assert.equal(
		verifiedCommit({ ...expanded, reportVersion: 3 }, version),
		null,
	);
	expanded.routes[1].home.status = 503;
	assert.equal(verifiedCommit(expanded, version), null);
	expanded.routes[1].home.status = 200;
	expanded.routes[0].checks.pop();
	assert.equal(verifiedCommit(expanded, version), null);
});

test("release verification rejects incomplete or inconsistent two-origin evidence", () => {
	const { report, version } = evidence();
	assert.equal(verifiedCommit(report, version), report.expectedRevision);
	assert.equal(verifiedCommit({ ...report, passed: false }, version), null);
	assert.equal(
		verifiedCommit({ ...report, errors: ["invalid"] }, version),
		null,
	);
	assert.equal(
		verifiedCommit({ ...report, routes: report.routes.slice(0, 1) }, version),
		null,
	);
	assert.equal(
		verifiedCommit(report, { ...version, releaseId: "wrong" }),
		null,
	);
	assert.equal(
		verifiedCommit(report, { ...version, deploymentEligible: false }),
		null,
	);
	const mismatch = structuredClone(report);
	const versionResult = mismatch.routes[1].checks[1].results[1].version;
	assert.ok(versionResult);
	versionResult.sourceRevision = "c".repeat(40);
	assert.equal(verifiedCommit(mismatch, version), null);
	versionResult.sourceRevision = report.expectedRevision;
	versionResult.publicTreeSha256 = "c".repeat(64);
	assert.equal(verifiedCommit(mismatch, version), null);
	const duplicate = structuredClone(report);
	duplicate.routes[1].checks[1] = duplicate.routes[1].checks[0];
	assert.equal(
		verifiedCommit(duplicate, version),
		null,
		"copies of one CORS probe count as one observation",
	);
	const wrongRoute = structuredClone(report);
	wrongRoute.routes[1].origin = wrongRoute.routes[0].origin;
	assert.equal(verifiedCommit(wrongRoute, version), null);
	const invalidResult = structuredClone(report);
	const checks = invalidResult.routes[1].checks[1].results;
	checks.push({ ...checks[1], valid: false, status: 500 });
	assert.equal(verifiedCommit(invalidResult, version), null);
	const wrongProbe = structuredClone(report);
	wrongProbe.routes[1].checks[0].results[0].sha256 = "e".repeat(64);
	assert.equal(verifiedCommit(wrongProbe, version), null);
});

test("isolated Chinese named publication guards private media, retries after push and publishes continued edits", async () => {
	const f = await mediaFixture();
	const beginBuild = latch();
	const allowBuild = latch();
	try {
		const bytes = await sharp({
			create: { width: 6, height: 6, channels: 3, background: "red" },
		})
			.png()
			.toBuffer();
		const media = await f.media.upload(
			7,
			randomUUID(),
			"private.png",
			bytes.length,
			Readable.from([bytes]),
			"article",
		);
		await f.media.idle();
		const attachment = `\n![附件](${mediaMarker(media.id)})\n`;
		const make = async (path: string, source: string) =>
			(
				await f.drafts.create(7, {
					requestId: randomUUID(),
					kind: "posts",
					path,
					source,
				})
			).draft;
		const file = suggestedName("隔离 发稿：测试", "fixture");
		assert.equal(file, "隔离-发稿-测试.md");
		const privateDraft = await make(
			"私有稿.md",
			publication.replace("draft: false", "draft: true"),
		);
		const privateWithMedia = await make(
			"私有附件.md",
			privateDraft.source + attachment,
		);
		const encrypted = await make(
			"加密附件.md",
			publication.replace(
				"draft: false",
				"draft: false\nencrypted: true\npassword: fixture-only",
			) + attachment,
		);
		const plan = (draft: typeof privateDraft) =>
			f.jobs.diff(7, {
				draftId: draft.id,
				revision: draft.revision,
				targetId: f.target.id,
			});
		const launch = (
			draft: typeof privateDraft,
			base: string,
			mediaConfirm?: string | null,
		) =>
			f.jobs.create(7, {
				requestId: randomUUID(),
				draftId: draft.id,
				revision: draft.revision,
				targetId: f.target.id,
				kind: "publish",
				base,
				confirm: f.target.fingerprint,
				mediaConfirm,
			});
		for (const [draft, code] of [
			[privateDraft, "PRIVATE_ARTICLE"],
			[privateWithMedia, "MEDIA_PRIVATE_DRAFT"],
			[encrypted, "MEDIA_PRIVATE_DRAFT"],
		] as const) {
			const diff = await plan(draft);
			await assert.rejects(
				() => launch(draft, diff.base, diff.mediaConfirm),
				failure(code),
			);
		}
		assert.equal((await f.media.get(7, media.id)).publicCopy, "absent");
		assert.equal((await f.jobs.list(7)).length, 0);
		const first = await make(file, publication);
		const base = (await plan(first)).base;
		const originalBuild = f.builder.build.bind(f.builder);
		f.builder.build = async (...args) => {
			beginBuild.resolve();
			await allowBuild.promise;
			return originalBuild(...args);
		};
		f.releases.fail = true;
		const started = await launch(first, base);
		await Promise.race([
			beginBuild.promise,
			f.jobs.idle().then(() => {
				throw new Error("Candidate stopped before build");
			}),
		]);
		const v2 = `${publication}\n发布期间续写，第二版。🙂\n`;
		const current = (
			await f.drafts.save(7, first.id, {
				requestId: randomUUID(),
				revision: first.revision,
				source: v2,
			})
		).draft;
		allowBuild.resolve();
		await f.jobs.idle();
		const afterPush = await f.jobs.get(7, started.id);
		assert.equal(afterPush.status, "failed");
		assert.equal(afterPush.effects.pushed, true);
		assert.equal(afterPush.snapshot.source, publication);
		assert.equal(jobStatus(afterPush), "发布失败 · 已推送");
		assert.equal(running(afterPush), false);
		const readPushed = () =>
			command(
				"git",
				["show", `master:src/content/posts/${file}`],
				f.target.remote,
			);
		assert.equal(await readPushed(), publication);
		await f.jobs.retry(7, started.id);
		await f.jobs.idle();
		const installed = await f.jobs.get(7, started.id);
		assert.equal(installed.status, "succeeded");
		assert.equal(installed.effects.commit, afterPush.effects.commit);
		assert.equal(jobStatus(installed), "隔离目标 · 已部署，待核验");
		assert.equal(f.builder.count, 1);
		assert.equal((await f.drafts.get(first.id, 7)).source, v2);
		const secondPlan = await plan(current);
		assert.equal(secondPlan.base, installed.effects.commit);
		const next = await launch(current, secondPlan.base);
		await f.jobs.idle();
		const second = await f.jobs.get(7, next.id);
		assert.equal(
			second.status,
			"succeeded",
			second.error || "Second publication failed",
		);
		assert.equal(await readPushed(), v2);
		assert.equal(f.builder.count, 2);
		assert.ok(second.effects.commit);
		const mount = join(f.privateRoot, "verified-mount");
		const { report, version } = evidence(second.effects.commit);
		await writeControlled(mount, "verification.json", JSON.stringify(report));
		await writeControlled(
			mount,
			"dist/__route/version.json",
			JSON.stringify(version),
		);
		await writeControlled(
			mount,
			`dist/posts/${current.contentId}/index.html`,
			"<p>第二版</p>",
		);
		const live = releaseReader(f.target.remote, mount);
		const initial = await live();
		assert.equal(initial?.posts.get(current.contentId), hash(v2));
		assert.equal(initial?.albumAvailable, false);
		assert.deepEqual(initial?.photos, []);
		for (const invalid of [
			[{ src: "/__admin_media/fixture/preview.avif", sources: ["私有"] }],
			[{ src: "/api/library/fixture/preview.jpg", sources: ["受保护"] }],
			[{ src: "/_astro/clip.mp4", sources: ["视频"] }],
			[{ src: "/_astro/photo.png", sources: "图片" }],
		]) {
			await writeControlled(
				mount,
				"dist/gallery/automatic.json",
				JSON.stringify(invalid),
			);
			const read = await releaseReader(f.target.remote, mount)();
			assert.equal(read?.albumAvailable, false);
			assert.deepEqual(read?.photos, []);
			assert.equal(read?.posts.get(current.contentId), hash(v2));
		}
		const publicPhoto = { src: "/_astro/public.png", sources: ["文章"] };
		await writeControlled(mount, "dist/_astro/public.png", bytes);
		await writeControlled(
			mount,
			"dist/gallery/automatic.json",
			JSON.stringify([publicPhoto]),
		);
		const publicAlbum = await releaseReader(f.target.remote, mount)();
		assert.equal(publicAlbum?.albumAvailable, true);
		assert.deepEqual(publicAlbum?.photos, [publicPhoto]);
		const verified = await articles(
			f.drafts,
			7,
			query({ status: "published" }),
			await live(),
		);
		assert.ok(
			verified.items.some((row) => row.draftId === first.id && !row.revised),
		);
		assert.equal(
			jobStatus({
				...second,
				effects: { ...second.effects, verifiedCommit: second.effects.commit },
			}),
			"已上线",
		);
		report.routes.pop();
		await writeControlled(mount, "verification.json", JSON.stringify(report));
		assert.equal(await live(), null);
	} finally {
		allowBuild.resolve();
		await f.jobs.close();
		await f.media.close();
		await f.db.close();
	}
});

test("delayed insertion uses the current anchor and preserves CRLF source and existing image syntax", () => {
	const source =
		'\uFEFF---\r\ntitle: 原题 # 保留注释\r\npublished: 2026-12-13\r\n---\r\n\r\n甲段🙂\r\n\r\n![原图](/one.avif "题注")\r\n\r\n乙段\r\n';
	const header = frontmatter(source);
	assert.ok(header);
	assert.equal(chunks(source, true)[0].text, source);
	const parts = chunks(source, false);
	const image = parts.find((part) => part.url);
	assert.equal(image?.text, '![原图](/one.avif "题注")');
	const part = parts.at(-1);
	assert.ok(part);
	assert.equal(part.start + offset(part.text, 1), part.start + 2);
	const changed = changePart(source, parts[0], "\n新增开头\n\n甲段🙂\n\n");
	assert.equal(
		changed.slice(0, header.bodyStart),
		source.slice(0, header.bodyStart),
	);
	assert.ok(changed.includes("\r\n新增开头\r\n"));
	assert.ok(changed.includes(image?.text || "missing"));
	const shifted = shiftAnchor(source, changed, source.indexOf("乙段"));
	assert.equal(changed.slice(shifted, shifted + 2), "乙段");
	const result = insertImage(changed, "/delayed.avif", "新插图", shifted);
	assert.ok(
		result.includes("![新插图](/delayed.avif)") &&
			result.indexOf("![新插图](/delayed.avif)") < result.indexOf("乙段"),
	);
	assert.equal(
		result.slice(0, header.bodyStart),
		source.slice(0, header.bodyStart),
	);
});

test("album excludes nonpublic media and retains a photo while it has a public reference", () => {
	const raw = [
		"![可见](/_astro/same-article.avif)",
		"![重复](/_astro/same-article.avif)",
		'<img src="/_astro/visible-html.png">',
		'<!-- <img src="/_astro/comment.png"> -->',
		"![私有](/__managed-media/test/original)",
		"![预览](/__admin_media/test/preview.avif)",
		"![私有路径](/private/test.jpg)",
		"![视频](/wallpapers/sample.mp4)",
		"~~~md\n![示例](/_astro/code.jpg)\n~~~",
	].join("\n\n");
	assert.deepEqual(articleImages({ data: {}, body: raw }), [
		"/_astro/same-article.avif",
		"/_astro/visible-html.png",
	]);
	for (const data of [
		{ draft: true },
		{ encrypted: true },
		{ password: "fixture" },
	])
		assert.deepEqual(articleImages({ data, body: raw }), []);
	const digest = "e".repeat(64);
	const wall = {
		src: "/_astro/same-wall.avif",
		source: "壁纸",
		sha256: digest,
	};
	const body = {
		src: "/_astro/same-article.avif",
		source: "文章",
		sha256: digest,
	};
	const video = { src: "/wallpapers/sample.mp4", source: "壁纸" };
	assert.deepEqual(projectAlbum([wall, body, body, video]), [
		{ src: wall.src, sources: ["壁纸", "文章"] },
	]);
	assert.deepEqual(projectAlbum([body, video]), [
		{ src: body.src, sources: ["文章"] },
	]);
	assert.deepEqual(projectAlbum([wall, video]), [
		{ src: wall.src, sources: ["壁纸"] },
	]);
	assert.deepEqual(projectAlbum([video]), []);
});

test("saving after a lost response replays the accepted write without overwriting newer local input", async () => {
	const f = await fixture();
	try {
		const detail = await f.drafts.create(7, {
			requestId: randomUUID(),
			kind: "posts",
			path: "example.mdx",
			fromSource: true,
		});
		const attempted: SaveRequest[] = [];
		const session = new EditorSession(
			detail,
			async (request) => {
				attempted.push(request);
				const data = await f.drafts.save(7, detail.draft.id, request);
				if (attempted.length === 1)
					throw new TypeError("simulated lost response");
				return { ok: true, data };
			},
			() => {},
		);
		const first = `${detail.draft.source}已收到但响应断线。\r\n`;
		const newer = `${first}断线后继续写的内容。\r\n`;
		session.edit(first);
		await session.save();
		assert.equal(session.state, "failed");
		assert.equal(session.error, "NETWORK");
		assert.equal((await f.drafts.get(detail.draft.id, 7)).revision, 2);
		session.edit(newer);
		await session.save();
		assert.deepEqual(attempted[0], attempted[1]);
		assert.equal(session.revision, 2);
		assert.equal(session.state, "dirty");
		assert.equal(session.source, newer);
		await session.save();
		assert.notEqual(attempted[2].requestId, attempted[1].requestId);
		assert.equal(session.state, "saved");
		assert.equal((await f.drafts.get(detail.draft.id, 7)).source, newer);
		assert.equal((await f.drafts.get(detail.draft.id, 7)).revision, 3);
	} finally {
		await f.db.close();
	}
});

test("deleting post drafts cleans draft records, blocks active jobs, preserves job history, and sorts mixed dates", async () => {
	const f = await fixture();
	try {
		const owner = 7;
		const created = (
			await f.drafts.create(owner, {
				requestId: randomUUID(),
				kind: "posts",
				path: "temp-draft.md",
				source: "---\ntitle: 临时草稿\npublished: 2026-10-01\ndraft: true\n---\n\n内容\n",
			})
		).draft;
		await f.drafts.save(owner, created.id, {
			requestId: randomUUID(),
			revision: 1,
			source: "---\ntitle: 临时草稿\npublished: 2026-10-01\ndraft: true\n---\n\n更新后的内容\n",
		});

		// Active job blocks deletion
		const activeJobId = randomUUID();
		await f.db.query(
			"INSERT INTO dc_admin.jobs (id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,status) VALUES ($1,$2,'h1',$3,2,$4::jsonb,'{}'::jsonb,'publish','running')",
			[activeJobId, owner, created.id, JSON.stringify(created)],
		);
		await assert.rejects(f.drafts.delete(owner, created.id), failure("DRAFT_BUSY"));

		// Once failed/finished, deletion succeeds, preserves job history with draft_id = null, and clears lastFailure
		await f.db.query("UPDATE dc_admin.jobs SET status='failed' WHERE id=$1", [activeJobId]);
		assert.equal((await f.drafts.taskSummary(owner)).lastFailure?.id, activeJobId);

		const removed = await f.drafts.delete(owner, created.id);
		assert.deepEqual(removed, { id: created.id, deleted: true });
		await assert.rejects(f.drafts.get(created.id, owner), failure("NOT_FOUND"));
		assert.equal(
			(await f.db.query<{ c: number }>("SELECT count(*)::int AS c FROM dc_admin.draft_saves WHERE draft_id=$1", [created.id])).rows[0].c,
			0,
		);
		const jobRow = (
			await f.db.query<{ id: string; draft_id: string | null }>("SELECT id, draft_id FROM dc_admin.jobs WHERE id=$1", [activeJobId])
		).rows[0];
		assert.equal(jobRow.id, activeJobId);
		assert.equal(jobRow.draft_id, null);
		assert.equal((await f.drafts.taskSummary(owner)).lastFailure, null);

		// Non-post drafts cannot be deleted through post draft deletion
		const dynDraft = (
			await f.drafts.create(owner, {
				requestId: randomUUID(),
				kind: "dynamic",
				path: "temp-dynamic.md",
			})
		).draft;
		await assert.rejects(f.drafts.delete(owner, dynDraft.id), failure("INPUT"));

		// Timestamp sorting handles mixed date formats
		await writeFile(
			join(f.root, "src/content/posts/older-date.md"),
			"---\ntitle: 较早文章\npublished: 2026-01-05\ndraft: false\n---\n\nold\n",
		);
		await writeFile(
			join(f.root, "src/content/posts/newer-date.md"),
			"---\ntitle: 较新文章\npublished: 2026-12-20\ndraft: false\n---\n\nnew\n",
		);
		const list = await articles(f.drafts, owner, query({ status: "all", size: "15" }), null);
		const idxNew = list.items.findIndex((i) => i.path === "newer-date.md");
		const idxOld = list.items.findIndex((i) => i.path === "older-date.md");
		assert.ok(idxNew >= 0 && idxOld >= 0 && idxNew < idxOld);

		// HTTP route allows DELETE with matching Origin and rejects missing Origin
		const httpDraft = (
			await f.drafts.create(owner, {
				requestId: randomUUID(),
				kind: "posts",
				path: "http-delete-draft.md",
				source: "---\ntitle: HTTP删除测试\npublished: 2026-10-02\ndraft: true\n---\n\nbody\n",
			})
		).draft;
		const server = createServer((req, res) => {
			void f.api(req, res, new URL(req.url || "/", f.config.origin));
		});
		await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
		try {
			const address = server.address();
			assert.ok(address && typeof address === "object");
			const base = `http://127.0.0.1:${address.port}`;
			const loginRes = await fetch(`${base}/api/login`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: f.config.origin,
				},
				body: JSON.stringify({ identity: "preview", password: "preview" }),
			});
			assert.equal(loginRes.status, 200);
			const cookie = (loginRes.headers.get("set-cookie") || "").split(";")[0];
			const noOrigin = await fetch(`${base}/api/drafts/${httpDraft.id}`, {
				method: "DELETE",
				headers: { cookie },
			});
			assert.equal(noOrigin.status, 403);
			const withOrigin = await fetch(`${base}/api/drafts/${httpDraft.id}`, {
				method: "DELETE",
				headers: { cookie, origin: f.config.origin },
			});
			assert.equal(withOrigin.status, 200);
			assert.deepEqual(await withOrigin.json(), {
				ok: true,
				data: { id: httpDraft.id, deleted: true },
			});

			// Local post cover endpoint serves valid relative images and blocks traversal
			await mkdir(join(f.root, "src/content/posts/images"), { recursive: true });
			await writeFile(join(f.root, "src/content/posts/images/cover.webp"), Buffer.from("RIFF"));
			const coverOk = await fetch(
				`${base}/api/content/post-media?article=example.mdx&path=${encodeURIComponent("./images/cover.webp")}`,
				{ headers: { cookie } },
			);
			assert.equal(coverOk.status, 200);
			assert.equal(coverOk.headers.get("content-type"), "image/webp");
			const coverEscape = await fetch(
				`${base}/api/content/post-media?article=example.mdx&path=${encodeURIComponent("../../package.json")}`,
				{ headers: { cookie } },
			);
			assert.equal(coverEscape.status, 404);
		} finally {
			await new Promise<void>((done) => server.close(() => done()));
		}
	} finally {
		await f.db.close();
	}
});
