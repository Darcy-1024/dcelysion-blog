// Local loopback debug fixture only. Never reads the production environment.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "../server/api.js";
import { DynamicPublishCoordinator } from "../server/dynamic-publish.js";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import { JobService } from "../server/jobs.js";
import { inside } from "../server/paths.js";
import { mediaFixture } from "./media-fixture.js";

const port = Number(process.env.STUDIO_PREVIEW_PORT || 4328);
const f = await mediaFixture(port);
for (const sql of ["008_dynamic_studio.sql", "009_dynamic_studio_phase3.sql"]) {
	await f.db.exec(
		await readFile(new URL(`../server/migrations/${sql}`, import.meta.url), "utf8"),
	);
}
await f.jobs.close();
const masterTarget = {
	...f.target,
	id: "studio-master-preview",
	branch: "master",
	pages: true,
	deploy: false,
};
// Ensure the local fixture remote has a master ref pointing to its current head.
const { command } = await import("../server/executor.js");
const currentRef = (
	await command("git", ["ls-remote", "--refs", f.target.remote, `refs/heads/${f.target.branch}`], f.root)
)
	.trim()
	.split(/\s/u)[0];
if (currentRef) {
	await command("git", ["update-ref", "refs/heads/master", currentRef], f.target.remote).catch(() => {});
}
const studioJobs = new JobService(
	{ ...f.publicationConfig, targets: [masterTarget] },
	f.drafts,
	f.builder,
	new Map(),
	"",
	f.adapter,
	f.media,
);
const probeDigest = "9ab5674dfb044ce308d393fc756a895a5808b8651dc9b5c6c506886369559d26";
const coordinator = new DynamicPublishCoordinator(
	f.adapter,
	f.drafts,
	studioJobs,
	f.media,
	async (job) => {
		const sha = job.effects.commit!;
		const snap = job.studioMeta!.snapshot;
		const tree = createHash("sha256").update(sha).digest("hex");
		const entry = {
			id: snap.slug,
			published: Date.parse(snap.displayTime),
			html: `<p>${snap.content}</p>`,
			images: [],
			detailUrl: `/dynamic/${snap.slug}/`,
		};
		return {
			version: {
				schema: 1 as const,
				sourceRevision: sha,
				releaseId: `blog-${sha}`,
				publicTreeSha256: tree,
				buildProvenance: "github-actions" as const,
				deploymentEligible: true as const,
				probe: { path: "/__route/probe-v1.bin", bytes: 32768, sha256: probeDigest },
			},
			index: job.kind === "withdraw" ? [] : [entry],
			detail: job.kind === "withdraw" ? null : `<article data-dynamic-entry="${snap.slug}">${entry.html}</article>`,
		};
	},
	async (input) => {
		const now = new Date().toISOString();
		return [
			{
				source: "cloudflare",
				label: "Cloudflare",
				state: input.withdraw ? "removed" : "synced",
				detail: "VERIFIED (本地模拟双源)",
				checkedAt: now,
				sha: input.sha,
			},
			{
				source: "edgeone",
				label: "EdgeOne",
				state: input.withdraw ? "removed" : "synced",
				detail: "VERIFIED (本地模拟双源)",
				checkedAt: now,
				sha: input.sha,
			},
		];
	},
	null,
);
const studio = new DynamicStudioService(
	f.drafts,
	f.adapter,
	f.media,
	undefined,
	coordinator,
);
const api = createApi(
	f.config,
	f.auth,
	f.drafts,
	studioJobs,
	f.media,
	undefined,
	undefined,
	undefined,
	studio,
);

const snapshotOf = (item: Awaited<ReturnType<DynamicStudioService["get"]>>) => ({
	rev: item.currentRev,
	slug: item.slug,
	content: item.content,
	markdown: item.markdown,
	mode: item.mode,
	isLegacyMixed: item.isLegacyMixed,
	visibility: item.visibility,
	displayTime: item.displayTime,
	displayTimeMode: item.displayTimeMode,
	location: item.location,
	pinned: item.pinned,
	topics: item.topics,
	refs: item.refs,
	media: item.media,
	bilibili: item.bilibili,
});

// One published dynamic with a verified snapshot.
const live = await studio.create(7, {
	requestId: randomUUID(),
	content: "已公开动态：工作室本地联调样例 #动态预览",
	topics: ["动态预览"],
	refs: ["preview-live"],
	location: "广州",
	pinned: true,
});
const verified = {
	...snapshotOf(live),
	publicUrl: `https://blog.dcelysion.cn/dynamic/${live.slug}`,
	publishedAt: live.displayTime,
};
await f.db.query(
	`UPDATE dc_admin.dynamic_records
	 SET publish_state='live', verified_rev=$1, verified_snapshot=$2::jsonb, edit_state='clean'
	 WHERE draft_id=$3 AND owner_id=$4`,
	[live.currentRev, JSON.stringify(verified), live.id, 7],
);

// One private dynamic.
await studio.create(7, {
	requestId: randomUUID(),
	visibility: "private",
	content: "私密动态：仅登录账号可见的本地样例",
	topics: ["私密"],
});

// One unpublished draft dynamic.
await studio.create(7, {
	requestId: randomUUID(),
	content: "草稿动态：尚未发布的本地样例 #草稿",
	topics: ["草稿"],
	refs: ["preview-draft"],
});

// One archived dynamic.
const archived = await studio.create(7, {
	requestId: randomUUID(),
	content: "已归档动态：本地归档样例",
	topics: ["归档"],
});
await studio.updateState(7, archived.id, { action: "archive" });

// Register a ready-to-use local test session and print test credentials.
const session = await f.auth.login("preview", "preview", "");

const dist = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
const mime: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
};
const server = createServer(async (req, res) => {
	res.setHeader("cache-control", "no-store");
	res.setHeader("x-robots-tag", "noindex, nofollow");
	try {
		if (req.headers.host !== new URL(f.config.origin).host) {
			res.writeHead(421);
			res.end();
			return;
		}
		const url = new URL(req.url || "/", f.config.origin);
		if (url.pathname === "/api/status") {
			res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
			res.end(
				JSON.stringify({
					ok: true,
					data: {
						configured: true,
						missing: [],
						blogOrigin: f.config.blogOrigin,
						testEnvironment:
							"动态工作台本地隔离预览：PGlite + 模拟身份 + 文件系统 mock 对象存储",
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
		const file = resolve(dist, name);
		if (!inside(dist, file)) {
			res.writeHead(404);
			res.end();
			return;
		}
		const bytes = await readFile(file);
		res.writeHead(200, {
			"content-type": mime[extname(name).toLowerCase()] || "application/octet-stream",
		});
		res.end(bytes);
	} catch {
		if (!res.headersSent) res.writeHead(404);
		res.end();
	}
});
const timer = setInterval(() => {
	f.media.kick();
	studioJobs.kick();
	void studio.tickScheduled()?.catch(() => {});
}, 2000);
timer.unref();
server.listen(port, "127.0.0.1", () => {
	console.log(
		`动态工作台隔离预览（阶段 3 闭环）：http://127.0.0.1:${port}/?studio-preview=1 （账号 preview / 密码 preview）`,
	);
	if (session)
		console.log(`测试登录会话 Cookie：dc_admin_local=${session.token}`);
	console.log(`临时数据目录：${f.privateRoot}`);
});
let stopping = false;
async function stop() {
	if (stopping) return;
	stopping = true;
	clearInterval(timer);
	server.close();
	await f.media.close();
	await studioJobs.close();
	await f.db.close();
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.once(signal, () => void stop());
