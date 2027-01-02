import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import sharp from "sharp";
import type { StudioDynamic, StudioMediaSlot, StudioPendingSnapshot } from "../shared/dynamic-studio.js";
import type { Job, SharedPublicVersion } from "../shared/publishing.js";
import type { PublicMedia } from "../../src/utils/media-contract.js";
import type { DynamicVerifier } from "../server/dynamic-verify.js";
import { verifyDynamic } from "../server/dynamic-verify.js";
import {
	DynamicPublishCoordinator,
	type SharedArtifactDriver,
} from "../server/dynamic-publish.js";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import { DraftError } from "../server/drafts.js";
import { command } from "../server/executor.js";
import { JobService } from "../server/jobs.js";
import { MediaService } from "../server/media.js";
import { distributionPath } from "../server/media-distribution.js";
import { mediaFixture } from "./media-fixture.js";

type SourceName = "cloudflare" | "edgeone";
type Artifact = {
	version: SharedPublicVersion;
	index: unknown;
	detail: string | null;
};
type Scenario = {
	fail?: Partial<Record<SourceName, "http" | "timeout">>;
	versionPatch?: Partial<
		Record<SourceName, (version: SharedPublicVersion) => SharedPublicVersion>
	>;
	withdrawStillListed?: SourceName[];
};
type HarnessState = {
	artifact: Artifact | null;
	slug: string;
	scenario: Scenario;
	artifactHook: ((job: Job, artifact: Artifact) => Artifact | Promise<Artifact>) | null;
};
type ManifestEntry = {
	id: string;
	variant: "original" | "preview";
	defaultUrl: string;
	width?: number;
	height?: number;
};

const PROBE_SHA =
	"9ab5674dfb044ce308d393fc756a895a5808b8651dc9b5c6c506886369559d26";
function makeProbe() {
	const blocks: Buffer[] = [];
	for (let counter = 0; counter < (32 * 1024) / 32; counter++)
		blocks.push(
			createHash("sha256")
				.update(`dcelysion.blog-route.probe-v1:${counter}`)
				.digest(),
		);
	return Buffer.concat(blocks);
}
const PROBE = makeProbe();
const TEST_ORIGINS = {
	cloudflare: "https://cf.studio.fixture.invalid",
	edgeone: "https://eo.studio.fixture.invalid",
} as const;
const MEDIA_PUBLIC_BASE = "https://admin-media.dcelysion.cn";
const MEDIA_TENCENT_BASE = "https://media-tx.dcelysion.cn/media/objects/verified";

const hasError = (status: number, code: string) => (error: unknown) =>
	error instanceof DraftError && error.status === status && error.code === code;

const png = (width: number, height: number, background: string) =>
	sharp({
		create: { width, height, channels: 3, background },
	})
		.png()
		.toBuffer();

function urlOf(input: string | URL | Request) {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	return input.url;
}

function mediaKeyFromUrl(url: URL) {
	if (url.hostname === "media-tx.dcelysion.cn") {
		const prefix = "/media/objects/verified/";
		if (url.pathname.startsWith(prefix))
			return decodeURIComponent(url.pathname.slice(prefix.length));
		return null;
	}
	if (url.hostname === "admin-media.dcelysion.cn" && url.pathname.length > 1) {
		return decodeURIComponent(url.pathname.slice(1));
	}
	return null;
}

async function mediaFileResponse(
	privateRoot: string,
	url: URL,
	method: string,
) {
	const key = mediaKeyFromUrl(url);
	if (!key) throw new Error(`unexpected media path: ${url.pathname}`);
	const bytes = await readFile(join(privateRoot, "originals", key));
	const headers = new Headers({
		"content-type": "image/avif",
		"content-length": String(bytes.length),
		"cache-control": "public, max-age=31536000, immutable",
		"access-control-allow-origin": "*",
		"timing-allow-origin": "*",
	});
	if (method === "HEAD") return new Response(null, { status: 200, headers });
	return new Response(bytes as unknown as BodyInit, { status: 200, headers });
}

function createGlobalFetch(privateRoot: string) {
	return async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(urlOf(input));
		const method = (init?.method || "GET").toUpperCase();
		if (mediaKeyFromUrl(url) !== null)
			return mediaFileResponse(privateRoot, url, method);
		throw new Error(`unexpected external fetch: ${url.href}`);
	};
}

function createSiteFetch(state: HarnessState, privateRoot?: string) {
	return async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(urlOf(input));
		const method = (init?.method || "GET").toUpperCase();
		if (mediaKeyFromUrl(url) !== null) {
			if (!privateRoot)
				throw new Error(`unexpected media fetch: ${url.href}`);
			return mediaFileResponse(privateRoot, url, method);
		}
		const source = (
			Object.entries(TEST_ORIGINS) as Array<[SourceName, string]>
		).find(([, origin]) => new URL(origin).origin === url.origin)?.[0];
		if (!source) throw new Error(`unexpected external fetch: ${url.href}`);
		const failure = state.scenario.fail?.[source];
		if (failure === "timeout") throw new Error("fixture timeout");
		if (failure === "http")
			return new Response("unavailable", {
				status: 503,
				headers: { "content-type": "text/plain" },
			});
		const artifact = state.artifact;
		if (!artifact) throw new Error("fixture artifact missing");
		const baseHeaders = {
			"access-control-allow-origin": "*",
			"x-content-type-options": "nosniff",
			"cache-control": "no-store, no-transform",
		};
		if (url.pathname === "/__route/version.json") {
			let version = structuredClone(artifact.version);
			const patch = state.scenario.versionPatch?.[source];
			if (patch) version = patch(version);
			return new Response(JSON.stringify(version), {
				status: 200,
				headers: {
					...baseHeaders,
					"content-type": "application/json; charset=utf-8",
				},
			});
		}
		if (url.pathname === "/__route/probe-v1.bin") {
			return new Response(new Uint8Array(PROBE) as unknown as BodyInit, {
				status: 200,
				headers: {
					...baseHeaders,
					"content-type": "application/octet-stream",
					"content-encoding": "identity",
				},
			});
		}
		if (url.pathname === "/api/dynamic.json") {
			let index = Array.isArray(artifact.index)
				? structuredClone(artifact.index)
				: [];
			if (state.scenario.withdrawStillListed?.includes(source))
				index = [{ id: state.slug }];
			return new Response(JSON.stringify(index), {
				status: 200,
				headers: {
					...baseHeaders,
					"content-type": "application/json; charset=utf-8",
				},
			});
		}
		if (url.pathname.startsWith("/dynamic/")) {
			if (artifact.detail === null)
				return new Response("not found", {
					status: 404,
					headers: { "content-type": "text/html; charset=utf-8" },
				});
			return new Response(artifact.detail, {
				status: 200,
				headers: {
					...baseHeaders,
					"content-type": "text/html; charset=utf-8",
				},
			});
		}
		throw new Error(`unexpected fixture URL: ${url.href}`);
	};
}

async function buildArtifact(
	job: Job,
	directory: string,
): Promise<Artifact> {
	const sha = job.effects.commit!;
	const meta = job.studioMeta!;
	const snap = meta.snapshot;
	const version: SharedPublicVersion = {
		schema: 1,
		sourceRevision: sha,
		releaseId: `blog-${sha}`,
		publicTreeSha256: createHash("sha256")
			.update(`fixture-tree:${sha}:${snap.slug}`)
			.digest("hex"),
		buildProvenance: "github-actions",
		deploymentEligible: true,
		probe: { path: "/__route/probe-v1.bin", bytes: 32768, sha256: PROBE_SHA },
	};
	if (job.kind === "withdraw") return { version, index: [], detail: null };
	let manifestEntries: ManifestEntry[] = [];
	try {
		const manifest = JSON.parse(
			await readFile(join(directory, "input", distributionPath), "utf8"),
		) as { entries?: ManifestEntry[] };
		manifestEntries = manifest.entries || [];
	} catch {
		manifestEntries = [];
	}
	const html = `<p>${snap.content}</p>`;
	const images = snap.media.flatMap((slot) => {
		if (!slot.mediaId) return [];
		const hd = manifestEntries.find(
			(entry) => entry.id === slot.mediaId && entry.variant === "original",
		);
		const thumb = manifestEntries.find(
			(entry) => entry.id === slot.mediaId && entry.variant === "preview",
		);
		if (!hd || !thumb) return [];
		return [
			{
				src: hd.defaultUrl,
				alt: slot.alt,
				preview: {
					src: thumb.defaultUrl,
					width: thumb.width!,
					height: thumb.height!,
				},
			},
		];
	});
	const entry = {
		id: snap.slug,
		published: Date.parse(snap.displayTime),
		html,
		images,
		detailUrl: `/dynamic/${snap.slug}/`,
	};
	const detail = `<article data-dynamic-entry="${snap.slug}">${html}</article>`;
	return { version, index: [entry], detail };
}

async function makeEnv() {
	const f = await mediaFixture();
	await f.db.exec(
		await readFile(
			new URL("../server/migrations/008_dynamic_studio.sql", import.meta.url),
			"utf8",
		),
	);
	await f.db.exec(
		await readFile(
			new URL("../server/migrations/009_dynamic_studio_phase3.sql", import.meta.url),
			"utf8",
		),
	);
	const destinations = Object.fromEntries(
		Object.entries(f.mediaConfig.destinations || {}).map(([name, destination]) => [
			name,
			destination
				? {
						...destination,
						publicBase: MEDIA_PUBLIC_BASE,
						tencentBase: MEDIA_TENCENT_BASE,
					}
				: destination,
		]),
	) as unknown as NonNullable<MediaService["config"]["destinations"]>;
	const mediaConfig = {
		...f.mediaConfig,
		destinations,
		publicBase: MEDIA_PUBLIC_BASE,
		tencentBase: MEDIA_TENCENT_BASE,
	};
	const media = new MediaService(mediaConfig, f.objects, "", f.adapter);
	f.drafts.managedMedia = media;
	const target = {
		...f.target,
		id: "studio-master-fixture",
		branch: "master",
		pages: true,
		deploy: false,
	};
	const jobs = new JobService(
		{ ...f.publicationConfig, targets: [target] },
		f.drafts,
		f.builder,
		new Map(),
		"",
		f.adapter,
		media,
	);
	const state: HarnessState = {
		artifact: null,
		slug: "",
		scenario: {},
		artifactHook: null,
	};
	const artifact: SharedArtifactDriver = async (job, directory) => {
		state.slug = job.studioMeta!.snapshot.slug;
		let result = await buildArtifact(job, directory);
		if (state.artifactHook) result = await state.artifactHook(job, result);
		state.artifact = result;
		return result;
	};
	const siteFetch = createSiteFetch(state, mediaConfig.privateRoot);
	const verifier: DynamicVerifier = (input) =>
		verifyDynamic(input, {
			fetchImpl: siteFetch as unknown as typeof fetch,
			origins: TEST_ORIGINS,
		});
	const coordinator = new DynamicPublishCoordinator(
		f.adapter,
		f.drafts,
		jobs,
		media,
		artifact,
		verifier,
		null,
	);
	const studio = new DynamicStudioService(
		f.drafts,
		f.adapter,
		media,
		undefined,
		coordinator,
	);
	const originalFetch = globalThis.fetch;
	return {
		f,
		media,
		mediaConfig,
		target,
		jobs,
		coordinator,
		studio,
		state,
		originalFetch,
	};
}
type Env = Awaited<ReturnType<typeof makeEnv>>;

function installFetch(env: Env) {
	globalThis.fetch = createGlobalFetch(
		env.mediaConfig.privateRoot,
	) as typeof fetch;
}

async function closeEnv(env: Env) {
	globalThis.fetch = env.originalFetch;
	await env.media.close();
	await env.jobs.close();
	await env.f.jobs.close();
	await env.f.media.close();
	await env.f.db.close();
	await rm(env.f.privateRoot, {
		recursive: true,
		force: true,
		maxRetries: 3,
		retryDelay: 50,
	});
	await rm(env.f.root, {
		recursive: true,
		force: true,
		maxRetries: 3,
		retryDelay: 50,
	});
}

async function uploadDynamic(
	env: Env,
	color = "#336699",
	width = 1200,
	height = 800,
) {
	const bytes = await png(width, height, color);
	const record = await env.media.upload(
		7,
		randomUUID(),
		`dynamic-${randomUUID()}.png`,
		bytes.length,
		Readable.from([bytes]),
		"dynamic",
	);
	await env.media.idle();
	const stored = await env.media.get(7, record.id);
	assert.equal(stored.local, "ready");
	assert.equal(stored.transcodeState, "ready");
	assert.ok(stored.dynamicVariants);
	return stored;
}

async function createDynamic(
	env: Env,
	input: { content: string; mediaIds?: string[] },
) {
	const media: StudioMediaSlot[] = (input.mediaIds || []).map((mediaId, index) => ({
		slotId: `slot-${index + 1}`,
		mediaId,
		alt: `图片 ${index + 1}`,
	}));
	return env.studio.create(7, {
		requestId: randomUUID(),
		content: input.content,
		media,
	});
}

async function remoteHead(env: Env) {
	return (
		await command("git", [
			"-C",
			env.target.remote,
			"rev-parse",
			"refs/heads/master",
		])
	).trim();
}

async function seedQueuedJob(env: Env, draftId: string) {
	const row = (
		await env.f.db.query<{
			pending_snapshot: StudioPendingSnapshot;
			pending_rev: number;
		}>(
			"SELECT pending_snapshot,pending_rev FROM dc_admin.dynamic_records WHERE draft_id=$1 AND owner_id=7",
			[draftId],
		)
	).rows[0];
	assert.ok(row);
	assert.ok(row.pending_snapshot?.requestId);
	const draft = await env.f.drafts.get(draftId, 7);
	const seeded = env.coordinator.seed(7, draft, row.pending_snapshot);
	const id = row.pending_snapshot.requestId!;
	await env.f.db.query(
		`INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,studio_meta)
		 VALUES($1,7,$2,$3,$4,$5::jsonb,$6::jsonb,'publish',$7::jsonb)`,
		[
			id,
			seeded.requestHash,
			draftId,
			row.pending_rev,
			JSON.stringify(seeded.snapshot),
			JSON.stringify(seeded.target),
			JSON.stringify(seeded.meta),
		],
	);
	return env.jobs.get(7, id);
}

function fakeMediaPair(
	id: string,
	dims = { width: 1200, height: 800, thumbWidth: 600, thumbHeight: 400 },
) {
	const hdKey = `${id}/hd-${"a".repeat(64)}.avif`;
	const thumbKey = `${id}/thumb-${"b".repeat(64)}.avif`;
	const hd: PublicMedia = {
		id,
		variant: "original",
		key: hdKey,
		sha256: "a".repeat(64),
		size: 4096,
		mime: "image/avif",
		purpose: "dynamic",
		width: dims.width,
		height: dims.height,
		defaultUrl: `https://media.fixture.invalid/library/${hdKey}`,
		sources: {
			r2: `https://media.fixture.invalid/library/${hdKey}`,
			tencent: `https://tx.fixture.invalid/library/${hdKey}`,
		},
	};
	const thumb: PublicMedia = {
		id,
		variant: "preview",
		key: thumbKey,
		sha256: "b".repeat(64),
		size: 1024,
		mime: "image/avif",
		purpose: "dynamic",
		width: dims.thumbWidth,
		height: dims.thumbHeight,
		defaultUrl: `https://media.fixture.invalid/library/${thumbKey}`,
		sources: {
			r2: `https://media.fixture.invalid/library/${thumbKey}`,
			tencent: `https://tx.fixture.invalid/library/${thumbKey}`,
		},
	};
	return { hd, thumb };
}

function imageForSlot(slot: StudioMediaSlot, pair: ReturnType<typeof fakeMediaPair>) {
	return {
		src: pair.hd.defaultUrl,
		alt: slot.alt,
		preview: {
			src: pair.thumb.defaultUrl,
			width: pair.thumb.width!,
			height: pair.thumb.height!,
		},
	};
}

function directVerifyWorld() {
	const sha = "b".repeat(40);
	const slug = "verify-fixture";
	const html = "<p>verify</p>";
	const displayTime = "2026-10-01T12:00:00.000Z";
	const version: SharedPublicVersion = {
		schema: 1,
		sourceRevision: sha,
		releaseId: `blog-${sha}`,
		publicTreeSha256: "a".repeat(64),
		buildProvenance: "github-actions",
		deploymentEligible: true,
		probe: { path: "/__route/probe-v1.bin", bytes: 32768, sha256: PROBE_SHA },
	};
	const detail = `<article data-dynamic-entry="${slug}">${html}</article>`;
	const snapshot = {
		rev: 1,
		slug,
		content: "verify",
		markdown: "verify",
		mode: "structured",
		isLegacyMixed: false,
		visibility: "public",
		displayTime,
		displayTimeMode: "now",
		location: "",
		pinned: false,
		topics: [],
		refs: [],
		media: [] as StudioMediaSlot[],
		bilibili: null,
	} as unknown as StudioPendingSnapshot;
	const index = [
		{
			id: slug,
			published: Date.parse(displayTime),
			html,
			images: [] as unknown[],
			detailUrl: `/dynamic/${slug}/`,
		},
	];
	return { sha, slug, html, displayTime, version, detail, snapshot, index };
}

async function runDirectVerify(
	world: ReturnType<typeof directVerifyWorld>,
	options: {
		index?: unknown;
		media?: PublicMedia[];
		snapshot?: StudioPendingSnapshot;
		scenario?: Scenario;
	},
) {
	const index = options.index ?? world.index;
	const snapshot = options.snapshot ?? world.snapshot;
	const state: HarnessState = {
		artifact: { version: world.version, index, detail: world.detail },
		slug: world.slug,
		scenario: options.scenario ?? {},
		artifactHook: null,
	};
	const fetchImpl = createSiteFetch(state) as unknown as typeof fetch;
	return verifyDynamic(
		{
			sha: world.sha,
			snapshot,
			withdraw: false,
			version: world.version,
			index,
			detail: world.detail,
			media: options.media ?? [],
		},
		{ fetchImpl, origins: TEST_ORIGINS },
	);
}

test("动态发布闭环：转码后立即发布，共享产物与双源核验通过并写入 verified 状态", async () => {
	const env = await makeEnv();
	installFetch(env);
	try {
		assert.equal(
			createHash("sha256").update(PROBE).digest("hex"),
			PROBE_SHA,
		);
		const stored = await uploadDynamic(env);
		const created = await createDynamic(env, {
			content: "发布闭环 #测试",
			mediaIds: [stored.id],
		});
		const queued = await env.studio.queuePublish(7, created.id, {
			revision: created.currentRev,
			publishPlan: "immediate",
		});
		assert.equal(queued.publishState, "queued");
		assert.ok(queued.pendingSnapshot?.markdown.includes("/__managed-media/"));
		await env.jobs.idle();

		const jobs = await env.coordinator.list(7);
		assert.equal(jobs[0].title, "发布闭环 #测试");
		assert.equal("logs" in jobs[0], false);
		assert.equal("snapshot" in jobs[0], false);
		assert.equal("studioMeta" in jobs[0], false);
		const job = jobs.find((entry) => entry.draftId === created.id);
		assert.ok(job);
		assert.equal(job.status, "succeeded", job.error || "publish failed");
		assert.equal(job.kind, "publish");
		const commit = job.effects.commit!;
		assert.match(commit, /^[a-f0-9]{40}$/u);
		assert.equal(job.effects.pushed, true);
		assert.equal(job.effects.verifiedCommit, commit);
		assert.equal(job.effects.sharedVersion?.sourceRevision, commit);
		assert.equal(job.effects.sharedVersion?.releaseId, `blog-${commit}`);
		assert.match(job.effects.sharedVersion!.releaseId, /^blog-[a-f0-9]{40}$/u);
		assert.ok(job.effects.sourceReceipts);
		assert.equal(job.effects.sourceReceipts.length, 2);
		assert.equal(await remoteHead(env), commit);

		const state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "live");
		assert.equal(state.visibility, "public");
		assert.equal(state.verifiedRev, 1);
		assert.equal(state.editState, "clean");
		assert.equal(state.pendingSnapshot, null);
		assert.equal(state.pendingRev, undefined);
		assert.equal(state.lastError, undefined);
		assert.equal(state.sourceReceipts.length, 2);
		const cf = state.sourceReceipts.find((receipt) => receipt.source === "cloudflare");
		const eo = state.sourceReceipts.find((receipt) => receipt.source === "edgeone");
		assert.ok(cf && eo);
		for (const receipt of [cf, eo]) {
			assert.equal(receipt.state, "synced");
			assert.equal(receipt.detail, "VERIFIED");
			assert.equal(receipt.sha, commit);
			assert.ok(receipt.checkedAt);
		}
		assert.equal(state.verifiedSnapshot?.rev, 1);
		assert.equal(state.verifiedSnapshot?.slug, state.slug);
		assert.equal(state.verifiedSnapshot?.content, "发布闭环 #测试");
		assert.ok(state.verifiedSnapshot?.markdown.includes(stored.dynamicVariants!.hd.key));
		assert.ok(!state.verifiedSnapshot?.markdown.includes("/__managed-media/"));
		assert.ok(
			state.verifiedSnapshot?.markdown.includes(
				stored.destination!.publicBase,
			),
		);
		const distributionRaw = await command("git", [
			"-C",
			env.target.remote,
			"show",
			`${commit}:${distributionPath}`,
		]);
		const manifest = JSON.parse(distributionRaw) as {
			entries: Array<{ id: string; purpose: string; mime: string; key: string }>;
		};
		const entries = manifest.entries.filter((entry) => entry.id === stored.id);
		assert.equal(entries.length, 2);
		assert.ok(
			entries.every(
				(entry) => entry.purpose === "dynamic" && entry.mime === "image/avif",
			),
		);
		assert.ok(!distributionRaw.includes(stored.original.key));
		const draftRow = await env.f.drafts.get(created.id, 7);
		const publishedMarkdown = await command("git", [
			"-C",
			env.target.remote,
			"show",
			`${commit}:src/content/dynamic/${draftRow.path}`,
		]);
		assert.ok(publishedMarkdown.includes(stored.dynamicVariants!.hd.key));
		assert.ok(!publishedMarkdown.includes("/__managed-media/"));
		assert.ok(publishedMarkdown.includes("draft: false"));
	} finally {
		await closeEnv(env);
	}
});

test("单源失败或超时不报 live：partial_live 保留逐源回执且重试仍不误报", async () => {
	const env = await makeEnv();
	installFetch(env);
	try {
		const created = await createDynamic(env, { content: "单源核验动态" });
		env.state.scenario = { fail: { edgeone: "http" } };
		const queued = await env.studio.queuePublish(7, created.id, {
			revision: 1,
			publishPlan: "immediate",
		});
		assert.equal(queued.publishState, "queued");
		await env.jobs.idle();

		let state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "partial_live");
		assert.notEqual(state.publishState, "live");
		assert.equal(state.visibility, "public");
		assert.equal(state.verifiedRev, undefined);
		assert.equal(state.verifiedSnapshot, null);
		assert.ok(state.pendingSnapshot);
		let cf = state.sourceReceipts.find((receipt) => receipt.source === "cloudflare");
		let eo = state.sourceReceipts.find((receipt) => receipt.source === "edgeone");
		assert.ok(cf && eo);
		assert.equal(cf.state, "synced");
		assert.equal(cf.detail, "VERIFIED");
		assert.equal(eo.state, "failed");
		assert.equal(eo.detail, "HTTP_503");
		assert.ok(state.lastError?.includes("edgeone"));

		const job = (await env.studio.jobs(7)).find(
			(entry) => entry.draftId === created.id,
		);
		assert.ok(job);
		assert.equal(job.status, "failed");
		assert.equal(job.error, "DYNAMIC_VERIFICATION_INCOMPLETE");
		assert.equal(cf.sha, job.effects.commit);

		env.state.scenario = { fail: { edgeone: "timeout" } };
		await env.coordinator.retry(7, job.id);
		await env.jobs.idle();
		state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "partial_live");
		assert.notEqual(state.publishState, "live");
		assert.equal(state.verifiedRev, undefined);
		assert.equal(state.verifiedSnapshot, null);
		cf = state.sourceReceipts.find((receipt) => receipt.source === "cloudflare");
		eo = state.sourceReceipts.find((receipt) => receipt.source === "edgeone");
		assert.ok(cf && eo);
		assert.equal(cf.state, "synced");
		assert.equal(cf.detail, "VERIFIED");
		assert.equal(eo.state, "pending");
		assert.equal(eo.detail, "VERIFICATION_UNAVAILABLE");
	} finally {
		await closeEnv(env);
	}
});

test("verifyDynamic 拒绝版本不符、图片错序与尺寸不符，协调器绝不报 live", async () => {
	// Direct verification cases with a mocked fetch.
	const world = directVerifyWorld();
	const versionMismatch = await runDirectVerify(world, {
		scenario: {
			versionPatch: {
				cloudflare: (version) => ({
					...version,
					sourceRevision: "f".repeat(40),
				}),
				edgeone: (version) => ({
					...version,
					releaseId: `blog-${"e".repeat(40)}`,
				}),
			},
		},
	});
	assert.equal(versionMismatch.length, 2);
	for (const receipt of versionMismatch) {
		assert.equal(receipt.state, "failed");
		assert.equal(receipt.detail, "SHARED_RELEASE_INVALID");
	}

	const idA = randomUUID();
	const idB = randomUUID();
	const pairA = fakeMediaPair(idA);
	const pairB = fakeMediaPair(idB);
	const slotA: StudioMediaSlot = { slotId: "a", mediaId: idA, alt: "A" };
	const slotB: StudioMediaSlot = { slotId: "b", mediaId: idB, alt: "B" };
	const twoSlotSnapshot = {
		...(world.snapshot as unknown as Record<string, unknown>),
		media: [slotA, slotB],
	} as unknown as StudioPendingSnapshot;
	const orderedImages = [
		imageForSlot(slotA, pairA),
		imageForSlot(slotB, pairB),
	];
	const reversedIndex = [
		{
			...world.index[0],
			images: [orderedImages[1], orderedImages[0]],
		},
	];
	const orderReceipts = await runDirectVerify(world, {
		index: reversedIndex,
		snapshot: twoSlotSnapshot,
		media: [pairA.hd, pairA.thumb, pairB.hd, pairB.thumb],
	});
	for (const receipt of orderReceipts) {
		assert.equal(receipt.state, "failed");
		assert.equal(receipt.detail, "DYNAMIC_IMAGE_ORDER_OR_DIMENSIONS");
	}

	const wrongDims = imageForSlot(slotA, pairA);
	wrongDims.preview.width += 1;
	const singleSlotSnapshot = {
		...(world.snapshot as unknown as Record<string, unknown>),
		media: [slotA],
	} as unknown as StudioPendingSnapshot;
	const dimsIndex = [{ ...world.index[0], images: [wrongDims] }];
	const dimsReceipts = await runDirectVerify(world, {
		index: dimsIndex,
		snapshot: singleSlotSnapshot,
		media: [pairA.hd, pairA.thumb],
	});
	for (const receipt of dimsReceipts) {
		assert.equal(receipt.state, "failed");
		assert.equal(receipt.detail, "DYNAMIC_IMAGE_ORDER_OR_DIMENSIONS");
	}

	// Coordinator states with real verifyDynamic and mocked fetch.
	const env = await makeEnv();
	installFetch(env);
	try {
		env.state.artifactHook = (_job, artifact) => ({
			...artifact,
			version: {
				...artifact.version,
				releaseId: `blog-${"0".repeat(40)}`,
			},
		});
		const versionDraft = await createDynamic(env, { content: "产物版本不符" });
		await env.studio.queuePublish(7, versionDraft.id, {
			revision: 1,
			publishPlan: "immediate",
		});
		await env.jobs.idle();
		let state = await env.studio.get(7, versionDraft.id);
		assert.equal(state.publishState, "failed");
		assert.notEqual(state.publishState, "live");
		const versionJob = (await env.studio.jobs(7)).find(
			(entry) => entry.draftId === versionDraft.id,
		);
		assert.ok(versionJob);
		assert.equal(versionJob.status, "failed");
		assert.equal(versionJob.error, "SHARED_RELEASE_INVALID");

		env.state.artifactHook = null;
		env.state.scenario = {
			versionPatch: {
				cloudflare: (version) => ({
					...version,
					sourceRevision: "f".repeat(40),
				}),
				edgeone: (version) => ({
					...version,
					releaseId: `blog-${"e".repeat(40)}`,
				}),
			},
		};
		const sourceVersionDraft = await createDynamic(env, { content: "源版本不符" });
		await env.studio.queuePublish(7, sourceVersionDraft.id, {
			revision: 1,
			publishPlan: "immediate",
		});
		await env.jobs.idle();
		state = await env.studio.get(7, sourceVersionDraft.id);
		assert.equal(state.publishState, "failed");
		assert.notEqual(state.publishState, "live");
		assert.equal(state.sourceReceipts.length, 2);
		assert.ok(
			state.sourceReceipts.every(
				(receipt) =>
					receipt.state === "failed" &&
					receipt.detail === "SHARED_RELEASE_INVALID",
			),
		);

		env.state.scenario = {};
		const mediaA = await uploadDynamic(env, "#aa2200");
		const mediaB = await uploadDynamic(env, "#0022aa");
		env.state.artifactHook = (job, artifact) => {
			const index = structuredClone(artifact.index) as Array<{
				id: string;
				images: unknown[];
			}>;
			const entry = index.find(
				(item) => item.id === job.studioMeta!.snapshot.slug,
			);
			if (entry) entry.images = [...entry.images].reverse();
			return { ...artifact, index };
		};
		const orderDraft = await createDynamic(env, {
			content: "图片错序产物",
			mediaIds: [mediaA.id, mediaB.id],
		});
		await env.studio.queuePublish(7, orderDraft.id, {
			revision: 1,
			publishPlan: "immediate",
		});
		await env.jobs.idle();
		state = await env.studio.get(7, orderDraft.id);
		assert.equal(state.publishState, "failed");
		assert.notEqual(state.publishState, "live");
		assert.equal(state.verifiedRev, undefined);
		assert.equal(state.sourceReceipts.length, 2);
		assert.ok(
			state.sourceReceipts.every(
				(receipt) =>
					receipt.state === "failed" &&
					receipt.detail === "DYNAMIC_IMAGE_ORDER_OR_DIMENSIONS",
			),
		);

		env.state.artifactHook = (job, artifact) => {
			const index = structuredClone(artifact.index) as Array<{
				id: string;
				images: Array<{ preview: { width: number } }>;
			}>;
			const entry = index.find(
				(item) => item.id === job.studioMeta!.snapshot.slug,
			);
			if (entry?.images[0]) entry.images[0].preview.width += 1;
			return { ...artifact, index };
		};
		const dimsDraft = await createDynamic(env, {
			content: "图片尺寸不符产物",
			mediaIds: [mediaA.id, mediaB.id],
		});
		await env.studio.queuePublish(7, dimsDraft.id, {
			revision: 1,
			publishPlan: "immediate",
		});
		await env.jobs.idle();
		state = await env.studio.get(7, dimsDraft.id);
		assert.equal(state.publishState, "failed");
		assert.notEqual(state.publishState, "live");
		assert.equal(state.sourceReceipts.length, 2);
		assert.ok(
			state.sourceReceipts.every(
				(receipt) =>
					receipt.state === "failed" &&
					receipt.detail === "DYNAMIC_IMAGE_ORDER_OR_DIMENSIONS",
			),
		);
	} finally {
		await closeEnv(env);
	}
});

test("远端已含提交时重试跳过重复推送，同 requestId 幂等不重复建任务", async () => {
	const env = await makeEnv();
	installFetch(env);
	try {
		const created = await createDynamic(env, { content: "不明提交重试" });
		const requestId = randomUUID();
		env.state.scenario = { fail: { edgeone: "http" } };
		const first = await env.studio.queuePublish(7, created.id, {
			requestId,
			revision: 1,
			publishPlan: "immediate",
		});
		assert.equal(first.id, created.id);
		assert.equal(first.publishState, "queued");
		await env.jobs.idle();
		assert.equal((await env.studio.publishReceipt(7, created.id, requestId))?.id, created.id);
		assert.equal(await env.studio.publishReceipt(8, created.id, requestId), null);
		assert.equal(await env.studio.publishReceipt(7, created.id, randomUUID()), null);

		let job = await env.jobs.get(7, requestId);
		assert.equal(job.status, "failed");
		assert.equal(job.error, "DYNAMIC_VERIFICATION_INCOMPLETE");
		const commit = job.effects.commit!;
		assert.equal(job.effects.pushed, true);
		assert.equal(await remoteHead(env), commit);
		let duplicateCheck = await env.f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.jobs WHERE owner_id=7 AND studio_meta->>'requestId'=$1",
			[requestId],
		);
		assert.equal(duplicateCheck.rows.length, 1);
		assert.equal(duplicateCheck.rows[0].id, requestId);
		const second = await env.studio.queuePublish(7, created.id, {
			requestId,
			revision: 1,
			publishPlan: "immediate",
		});
		assert.equal(second.id, created.id);
		await env.jobs.idle();
		duplicateCheck = await env.f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.jobs WHERE owner_id=7 AND studio_meta->>'requestId'=$1",
			[requestId],
		);
		assert.equal(duplicateCheck.rows.length, 1);

		const countBefore = Number(
			(
				await command("git", [
					"-C",
					env.target.remote,
					"rev-list",
					"--count",
					"refs/heads/master",
				])
			).trim(),
		);

		env.state.scenario = {};
		await env.coordinator.retry(7, requestId);
		await env.jobs.idle();
		job = await env.jobs.get(7, requestId);
		assert.equal(job.status, "succeeded", job.error || "retry failed");
		assert.equal(job.effects.commit, commit);
		assert.equal(job.effects.pushed, true);
		const countAfter = Number(
			(
				await command("git", [
					"-C",
					env.target.remote,
					"rev-list",
					"--count",
					"refs/heads/master",
				])
			).trim(),
		);
		assert.equal(countAfter, countBefore);
		assert.equal(await remoteHead(env), commit);
		const pushLogs = job.logs.filter((log) => log.stage === "push");
		assert.equal(
			pushLogs.filter((log) => log.message.includes("同步候选提交")).length,
			1,
		);
		assert.ok(
			pushLogs.some((log) => log.message.includes("远端已包含本任务提交")),
		);

		const state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "live");
		assert.equal(state.verifiedRev, 1);
		await env.studio.queuePublish(7, created.id, {
			requestId,
			revision: 1,
			publishPlan: "immediate",
		});
		const afterRepeat = await env.f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.jobs WHERE owner_id=7 AND studio_meta->>'requestId'=$1",
			[requestId],
		);
		assert.equal(afterRepeat.rows.length, 1);
	} finally {
		await closeEnv(env);
	}
});

test("定时发布调度与撤销保护：到期入队发布，撤销或转私密/回收站绝不公开", async () => {
	const env = await makeEnv();
	installFetch(env);
	try {
		const due = await createDynamic(env, { content: "定时到期发布" });
		const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		const queued = await env.studio.queuePublish(7, due.id, {
			revision: 1,
			publishPlan: "scheduled",
			scheduledAt: future,
		});
		assert.equal(queued.publishState, "queued");
		assert.equal(queued.publishPlan, "scheduled");
		assert.equal(queued.scheduledAt, future);
		assert.ok(queued.pendingSnapshot);
		await env.coordinator.tickScheduled(new Date(Date.now() + 60_000));
		await env.jobs.idle();
		assert.equal(
			(
				await env.f.db.query(
					"SELECT id FROM dc_admin.jobs WHERE draft_id=$1",
					[due.id],
				)
			).rows.length,
			0,
		);
		assert.equal((await env.studio.get(7, due.id)).publishState, "queued");

		await env.coordinator.tickScheduled(
			new Date(Date.parse(future) + 1000),
		);
		await env.jobs.idle();
		const live = await env.studio.get(7, due.id);
		assert.equal(live.publishState, "live");
		assert.equal(live.verifiedRev, 1);
		assert.match(
			(await env.studio.jobs(7)).find((job) => job.draftId === due.id)?.effects
				.commit || "",
			/^[a-f0-9]{40}$/u,
		);

		// cancelSchedule before due
		const cancelled = await createDynamic(env, { content: "到期前撤销" });
		const futureCancel = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		await env.studio.queuePublish(7, cancelled.id, {
			revision: 1,
			publishPlan: "scheduled",
			scheduledAt: futureCancel,
		});
		const cancelJob = await seedQueuedJob(env, cancelled.id);
		const cancelledItem = await env.studio.cancelSchedule(7, cancelled.id);
		assert.equal(cancelledItem.publishState, "unpublished");
		assert.equal(cancelledItem.publishPlan, "immediate");
		assert.equal(cancelledItem.pendingSnapshot, null);
		assert.equal(cancelledItem.scheduledAt, undefined);
		const headBeforeCancel = await remoteHead(env);
		await env.coordinator.tickScheduled(
			new Date(Date.parse(futureCancel) + 1000),
		);
		await env.jobs.idle();
		assert.equal(await remoteHead(env), headBeforeCancel);
		const cancelJobs = await env.f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.jobs WHERE draft_id=$1",
			[cancelled.id],
		);
		assert.equal(cancelJobs.rows.length, 1);
		assert.equal(cancelJobs.rows[0].id, cancelJob.id);
		const failedCancelJob = await env.jobs.get(7, cancelJob.id);
		assert.equal(failedCancelJob.status, "failed");
		assert.equal(failedCancelJob.error, "PUBLISH_INTENT_CANCELLED");
		const cancelledState = await env.studio.get(7, cancelled.id);
		assert.notEqual(cancelledState.publishState, "live");
		assert.equal(cancelledState.publishState, "unpublished");
		assert.equal(cancelledState.visibility, "public");

		// converted to private before due
		const privateDraft = await createDynamic(env, { content: "到期前转私密" });
		const futurePrivate = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		await env.studio.queuePublish(7, privateDraft.id, {
			revision: 1,
			publishPlan: "scheduled",
			scheduledAt: futurePrivate,
		});
		const privateJob = await seedQueuedJob(env, privateDraft.id);
		const privateResult = await env.studio.updateState(7, privateDraft.id, {
			action: "visibility",
			visibility: "private",
		});
		assert.ok(!("deleted" in privateResult));
		const privateState = privateResult as StudioDynamic;
		assert.equal(privateState.visibility, "private");
		assert.equal(privateState.pendingSnapshot, null);
		const headBeforePrivate = await remoteHead(env);
		await env.coordinator.tickScheduled(
			new Date(Date.parse(futurePrivate) + 1000),
		);
		await env.jobs.idle();
		assert.equal(await remoteHead(env), headBeforePrivate);
		const privateJobState = await env.jobs.get(7, privateJob.id);
		assert.equal(privateJobState.status, "failed");
		assert.equal(privateJobState.error, "PUBLISH_INTENT_CANCELLED");
		const afterPrivate = await env.studio.get(7, privateDraft.id);
		assert.equal(afterPrivate.visibility, "private");
		assert.notEqual(afterPrivate.publishState, "live");

		// converted to trash before due
		const trashDraft = await createDynamic(env, { content: "到期前转回收站" });
		const futureTrash = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		await env.studio.queuePublish(7, trashDraft.id, {
			revision: 1,
			publishPlan: "scheduled",
			scheduledAt: futureTrash,
		});
		const trashJob = await seedQueuedJob(env, trashDraft.id);
		const trashResult = await env.studio.updateState(7, trashDraft.id, {
			action: "trash",
		});
		assert.ok(!("deleted" in trashResult));
		assert.equal((trashResult as StudioDynamic).managementState, "trash");
		const headBeforeTrash = await remoteHead(env);
		await env.coordinator.tickScheduled(
			new Date(Date.parse(futureTrash) + 1000),
		);
		await env.jobs.idle();
		assert.equal(await remoteHead(env), headBeforeTrash);
		const trashJobState = await env.jobs.get(7, trashJob.id);
		assert.equal(trashJobState.status, "failed");
		assert.equal(trashJobState.error, "PUBLISH_INTENT_CANCELLED");
		const afterTrash = await env.studio.get(7, trashDraft.id);
		assert.equal(afterTrash.managementState, "trash");
		assert.notEqual(afterTrash.publishState, "live");
	} finally {
		await closeEnv(env);
	}
});

test("撤回下线与部分撤回：单源移除仅 partial_withdrawn，双源移除后才 withdrawn/private", async () => {
	const env = await makeEnv();
	installFetch(env);
	try {
		const created = await createDynamic(env, { content: "待撤回动态" });
		await env.studio.queuePublish(7, created.id, {
			revision: 1,
			publishPlan: "immediate",
		});
		await env.jobs.idle();
		let state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "live");

		env.state.scenario = { withdrawStillListed: ["edgeone"] };
		const result = await env.studio.updateState(7, created.id, {
			action: "withdraw",
		});
		assert.ok(!("deleted" in result));
		const withdrawing = result as StudioDynamic;
		assert.ok(
			["withdrawing", "partial_withdrawn"].includes(withdrawing.publishState),
		);
		assert.equal(withdrawing.visibility, "public");
		assert.ok(withdrawing.pendingSnapshot?.withdraw);
		await env.jobs.idle();

		state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "partial_withdrawn");
		assert.notEqual(state.publishState, "withdrawn");
		assert.equal(state.visibility, "public");
		assert.equal(state.verifiedRev, 1);
		assert.ok(state.pendingSnapshot?.withdraw);
		let cf = state.sourceReceipts.find((receipt) => receipt.source === "cloudflare");
		let eo = state.sourceReceipts.find((receipt) => receipt.source === "edgeone");
		assert.ok(cf && eo);
		assert.equal(cf.state, "removed");
		assert.equal(cf.detail, "VERIFIED");
		assert.equal(eo.state, "failed");
		assert.equal(eo.detail, "DYNAMIC_STILL_LISTED");
		assert.ok(state.lastError?.includes("edgeone"));
		const withdrawJob = (await env.studio.jobs(7)).find(
			(job) => job.draftId === created.id && job.kind === "withdraw",
		);
		assert.ok(withdrawJob);
		assert.equal(withdrawJob.status, "failed");
		assert.equal(withdrawJob.error, "DYNAMIC_VERIFICATION_INCOMPLETE");

		env.state.scenario = {};
		await env.coordinator.retry(7, withdrawJob.id);
		await env.jobs.idle();
		state = await env.studio.get(7, created.id);
		assert.equal(state.publishState, "withdrawn");
		assert.equal(state.visibility, "private");
		assert.equal(state.pendingSnapshot, null);
		assert.equal(state.pendingRev, undefined);
		cf = state.sourceReceipts.find((receipt) => receipt.source === "cloudflare");
		eo = state.sourceReceipts.find((receipt) => receipt.source === "edgeone");
		assert.ok(cf && eo);
		for (const receipt of [cf, eo]) {
			assert.equal(receipt.state, "removed");
			assert.equal(receipt.detail, "VERIFIED");
		}
		const finalJob = await env.jobs.get(7, withdrawJob.id);
		assert.equal(finalJob.status, "succeeded", finalJob.error || "withdraw failed");
		const draft = await env.f.drafts.get(created.id, 7);
		const files = (
			await command("git", [
				"-C",
				env.target.remote,
				"ls-tree",
				"-r",
				"--name-only",
				finalJob.effects.commit!,
			])
		)
			.trim()
			.split("\n");
		assert.ok(!files.includes(`src/content/dynamic/${draft.path}`));
	} finally {
		await closeEnv(env);
	}
});
