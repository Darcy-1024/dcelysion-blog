import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import sharp from "sharp";
import type { StudioDynamic, StudioPendingSnapshot } from "../shared/dynamic-studio.js";
import { DynamicPublishCoordinator } from "../server/dynamic-publish.js";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import { DraftError, hash } from "../server/drafts.js";
import { JobService } from "../server/jobs.js";
import { MediaCleanup } from "../server/media-cleanup.js";
import { verifyDynamicVariant } from "../server/media-validation.js";
import { mediaFixture } from "./media-fixture.js";
import { publication } from "./publish-fixture.js";

const hasError = (status: number, code: string) => (error: unknown) =>
	error instanceof DraftError && error.status === status && error.code === code;

const png = (width: number, height: number, background: string) =>
	sharp({
		create: { width, height, channels: 3, background },
	})
		.png()
		.toBuffer();

async function setup() {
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
		f.media,
	);
	return { f, target, jobs };
}
type Env = Awaited<ReturnType<typeof setup>>;

async function cleanup(env: Env) {
	await env.f.media.close();
	await env.jobs.close();
	await env.f.jobs.close();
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
	f: Env["f"],
	color = "#336699",
	width = 1200,
	height = 800,
) {
	const bytes = await png(width, height, color);
	const record = await f.media.upload(
		7,
		randomUUID(),
		`dynamic-${randomUUID()}.png`,
		bytes.length,
		Readable.from([bytes]),
		"dynamic",
	);
	await f.media.idle();
	const stored = await f.media.get(7, record.id);
	assert.equal(stored.local, "ready");
	assert.equal(stored.transcodeState, "ready");
	assert.equal(stored.privateCopy, "ready");
	assert.ok(stored.dynamicVariants);
	return stored;
}

function snapshotOf(item: StudioDynamic) {
	return {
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
	};
}

async function markLive(
	f: Env["f"],
	studio: DynamicStudioService,
	id: string,
) {
	const snapshot = snapshotOf(await studio.get(7, id));
	const receipts = [
		{
			source: "cloudflare",
			label: "Cloudflare",
			state: "synced",
			detail: "VERIFIED",
			sha: "a".repeat(40),
		},
		{
			source: "edgeone",
			label: "EdgeOne",
			state: "synced",
			detail: "VERIFIED",
			sha: "a".repeat(40),
		},
	];
	await f.db.query(
		`UPDATE dc_admin.dynamic_records
		 SET publish_state='live', verified_rev=$1, verified_snapshot=$2::jsonb,
		     source_receipts=$3::jsonb, edit_state='clean', last_error=NULL
		 WHERE draft_id=$4 AND owner_id=7`,
		[snapshot.rev, JSON.stringify(snapshot), JSON.stringify(receipts), id],
	);
	return snapshot;
}

async function removePrivateCopies(f: Env["f"], media: Awaited<ReturnType<typeof uploadDynamic>>) {
	const objects = [
		media.original,
		media.dynamicVariants!.hd,
		media.dynamicVariants!.thumb,
	];
	for (const object of objects) {
		await rm(join(f.mediaConfig.privateRoot, "originals", object.key), {
			force: true,
		});
		await rm(join(f.objects.root, "private", object.key), { force: true });
		await rm(join(f.objects.root, "private", `${object.key}.metadata.json`), {
			force: true,
		});
	}
}

async function queueRows(f: Env["f"], mediaId: string) {
	return (
		await f.db.query<{
			status: string;
			block_reason: string | null;
			eligible_after: unknown;
			scope: string;
		}>(
			"SELECT status,block_reason,eligible_after,scope FROM dc_admin.media_cleanup_queue WHERE media_id=$1 ORDER BY id",
			[mediaId],
		)
	).rows;
}

async function countJobs(f: Env["f"], draftId: string) {
	return Number(
		(
			await f.db.query<{ count: number }>(
				"SELECT count(*)::int AS count FROM dc_admin.jobs WHERE draft_id=$1",
				[draftId],
			)
		).rows[0].count,
	);
}

test("公开转私密副本兜底：健康公开 AVIF 回档私有副本，缺失/损坏则 PRIVATE_ARCHIVE_FAILED 且不删除公开副本", async () => {
	const env = await setup();
	try {
		const { f, jobs } = env;
		const stored = await uploadDynamic(f, "#116688");
		const plan = await f.media.plan(
			7,
			`![图](/__managed-media/${stored.id}/original)`,
		);
		await f.media.ensure(7, plan, true);
		const published = await f.media.get(7, stored.id);
		assert.equal(published.publicCopy, "ready");
		assert.ok(published.dynamicVariants);

		const studioBase = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const created = await studioBase.create(7, {
			requestId: randomUUID(),
			content: "公开转私密回档",
			media: [{ slotId: "slot-1", mediaId: stored.id, alt: "图" }],
		});
		await markLive(f, studioBase, created.id);

		const coordinator = new DynamicPublishCoordinator(
			f.adapter,
			f.drafts,
			jobs,
			f.media,
			async () => {
				throw new Error("unused artifact");
			},
			async () => {
				throw new Error("unused verifier");
			},
			null,
		);
		(jobs as unknown as { kick: () => void }).kick = () => {};
		const studio = new DynamicStudioService(
			f.drafts,
			f.adapter,
			f.media,
			undefined,
			coordinator,
		);

		await removePrivateCopies(f, stored);
		const result = await studio.updateState(7, created.id, {
			action: "visibility",
			visibility: "private",
		});
		assert.ok(!("deleted" in result));
		const item = result as StudioDynamic;
		assert.equal(item.publishState, "withdrawing");
		assert.equal(item.visibility, "public");
		assert.ok(item.pendingSnapshot?.withdraw);
		assert.ok(item.pendingSnapshot?.requestId);
		const restored = await f.media.get(7, stored.id);
		assert.equal(restored.privateCopy, "ready");
		assert.equal(restored.error, null);
		for (const object of [
			restored.dynamicVariants!.hd,
			restored.dynamicVariants!.thumb,
		]) {
			await f.objects.verify("private", object);
			await verifyDynamicVariant(
				join(f.mediaConfig.privateRoot, "originals", object.key),
				object,
			);
		}

		// Failure path: public AVIF copy missing / corrupted blocks withdrawal.
		const stored2 = await uploadDynamic(f, "#aa3344");
		const plan2 = await f.media.plan(
			7,
			`![图](/__managed-media/${stored2.id}/original)`,
		);
		await f.media.ensure(7, plan2, true);
		const published2 = await f.media.get(7, stored2.id);
		assert.equal(published2.publicCopy, "ready");
		const created2 = await studio.create(7, {
			requestId: randomUUID(),
			content: "公开转私密失败保护",
			media: [{ slotId: "slot-1", mediaId: stored2.id, alt: "图" }],
		});
		await markLive(f, studio, created2.id);
		await removePrivateCopies(f, stored2);
		const hd = stored2.dynamicVariants!.hd;
		const thumb = stored2.dynamicVariants!.thumb;
		const bucketDir = join(
			f.objects.root,
			"public",
			stored2.destination!.bucket,
		);
		const publicHd = join(bucketDir, hd.key);
		const publicThumb = join(bucketDir, thumb.key);
		const savedPublicHd = await readFile(publicHd);
		const tencentRoot = stored2.destination!.tencentRoot;
		assert.ok((await readFile(join(tencentRoot, hd.key))).equals(savedPublicHd));

		// Missing public store copy.
		await rm(publicHd);
		await rm(`${publicHd}.metadata.json`, { force: true });
		await assert.rejects(
			() =>
				studio.updateState(7, created2.id, {
					action: "visibility",
					visibility: "private",
				}),
			hasError(422, "PRIVATE_ARCHIVE_FAILED"),
		);
		let record = (
			await f.db.query<{
				publish_state: string;
				visibility: string;
				last_error: string | null;
			}>(
				"SELECT publish_state,visibility,last_error FROM dc_admin.dynamic_records WHERE draft_id=$1 AND owner_id=7",
				[created2.id],
			)
		).rows[0];
		assert.equal(record.publish_state, "live");
		assert.equal(record.visibility, "public");
		assert.equal(record.last_error, "PRIVATE_ARCHIVE_FAILED");
		let mediaState = await f.media.get(7, stored2.id);
		assert.equal(mediaState.error, "PRIVATE_ARCHIVE_FAILED");
		assert.deepEqual(
			[...(mediaState.publicKeys || [])].sort(),
			[hd.key, thumb.key].sort(),
		);
		assert.ok((await readFile(join(tencentRoot, hd.key))).equals(savedPublicHd));
		await readFile(join(tencentRoot, thumb.key));
		await f.objects.verify("public", thumb, stored2.destination);
		assert.equal(await countJobs(f, created2.id), 0);

		// Restore hd public store, then corrupt thumb public store bytes.
		await writeFile(publicHd, savedPublicHd);
		await writeFile(
			`${publicHd}.metadata.json`,
			JSON.stringify({ mime: hd.mime, size: hd.size }),
		);
		await writeFile(publicThumb, Buffer.alloc(thumb.size, 0));
		await assert.rejects(
			() =>
				studio.updateState(7, created2.id, {
					action: "visibility",
					visibility: "private",
				}),
			hasError(422, "PRIVATE_ARCHIVE_FAILED"),
		);
		record = (
			await f.db.query<{
				publish_state: string;
				visibility: string;
				last_error: string | null;
			}>(
				"SELECT publish_state,visibility,last_error FROM dc_admin.dynamic_records WHERE draft_id=$1 AND owner_id=7",
				[created2.id],
			)
		).rows[0];
		assert.equal(record.publish_state, "live");
		assert.equal(record.visibility, "public");
		assert.equal(record.last_error, "PRIVATE_ARCHIVE_FAILED");
		mediaState = await f.media.get(7, stored2.id);
		assert.ok((await readFile(join(tencentRoot, hd.key))).equals(savedPublicHd));
		await readFile(join(tencentRoot, thumb.key));
		await access(publicThumb);
		await assert.rejects(() =>
			f.objects.verify("public", thumb, stored2.destination),
		);
		assert.equal(await countJobs(f, created2.id), 0);
	} finally {
		await cleanup(env);
	}
});

test("保留期默认 fail-closed：retentionMs=null 清理阻塞且不物理删除", async () => {
	const env = await setup();
	try {
		const { f, jobs, target } = env;
		const stored = await uploadDynamic(f);
		const cleanupQueue = new MediaCleanup(
			f.adapter,
			f.media,
			() => jobs.executor(target),
			null,
		);
		await cleanupQueue.enqueue(7, [stored.id], "private_original");
		let rows = await queueRows(f, stored.id);
		assert.ok(rows.length >= 1);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "RETENTION_NOT_CONFIGURED");
			assert.equal(row.eligible_after, null);
		}
		await cleanupQueue.tick(new Date(Date.now() + 365 * 86_400_000));
		rows = await queueRows(f, stored.id);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "RETENTION_NOT_CONFIGURED");
			assert.equal(row.eligible_after, null);
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored.original.key));
		await f.objects.verify("private", stored.original);
	} finally {
		await cleanup(env);
	}
});

test("引用保护：文章草稿与历史版本引用均 blocked 不误删", async () => {
	const env = await setup();
	try {
		const { f, jobs, target } = env;
		const cleanupQueue = new MediaCleanup(
			f.adapter,
			f.media,
			() => jobs.executor(target),
			120_000,
		);
		const stored = await uploadDynamic(f, "#224466");
		await f.drafts.create(7, {
			requestId: randomUUID(),
			kind: "posts",
			path: "reuse-media.md",
			source: `${publication}![复用](/__managed-media/${stored.id}/original)\n`,
		});
		await cleanupQueue.enqueue(7, [stored.id], "private_original");
		let rows = await queueRows(f, stored.id);
		assert.ok(rows.length >= 1);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_DRAFT");
		}
		await cleanupQueue.tick(new Date(Date.now() + 180_000));
		rows = await queueRows(f, stored.id);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_DRAFT");
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored.original.key));
		await f.objects.verify("private", stored.original);

		const stored2 = await uploadDynamic(f, "#446622");
		const studio = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const created = await studio.create(7, {
			requestId: randomUUID(),
			content: "历史版本引用",
			media: [{ slotId: "slot-1", mediaId: stored2.id, alt: "图" }],
		});
		const updated = await studio.save(7, created.id, {
			requestId: randomUUID(),
			revision: 1,
			content: "移除图片",
			media: [],
		});
		assert.equal(updated.currentRev, 2);
		assert.equal(updated.media.length, 0);
		await cleanupQueue.enqueue(7, [stored2.id], "private_original");
		rows = await queueRows(f, stored2.id);
		assert.ok(rows.length >= 1);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_DYNAMIC_REVISION");
		}
		await cleanupQueue.tick(new Date(Date.now() + 180_000));
		rows = await queueRows(f, stored2.id);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_DYNAMIC_REVISION");
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored2.original.key));
		await f.objects.verify("private", stored2.original);
	} finally {
		await cleanup(env);
	}
});

test("到期前新增草稿或 Git 公开引用：tick 二次复核转为 blocked 不误删", async () => {
	const env = await setup();
	try {
		const { f, jobs, target } = env;
		const cleanupQueue = new MediaCleanup(
			f.adapter,
			f.media,
			() => jobs.executor(target),
			120_000,
		);
		const tickAt = () => new Date(Date.now() + 180_000);

		// New article draft after enqueue.
		const stored = await uploadDynamic(f, "#226622");
		await cleanupQueue.enqueue(7, [stored.id], "private_original");
		let rows = await queueRows(f, stored.id);
		assert.ok(rows.length >= 1);
		for (const row of rows) {
			assert.equal(row.status, "pending");
			assert.equal(row.block_reason, null);
		}
		await f.drafts.create(7, {
			requestId: randomUUID(),
			kind: "posts",
			path: "late-draft.md",
			source: `${publication}![晚到](/__managed-media/${stored.id}/original)\n`,
		});
		await cleanupQueue.tick(tickAt());
		rows = await queueRows(f, stored.id);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_DRAFT");
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored.original.key));
		await f.objects.verify("private", stored.original);

		// New Git public content reference after enqueue.
		const stored2 = await uploadDynamic(f, "#662266");
		await cleanupQueue.enqueue(7, [stored2.id], "private_original");
		rows = await queueRows(f, stored2.id);
		assert.ok(rows.length >= 1);
		for (const row of rows) {
			assert.equal(row.status, "pending");
			assert.equal(row.block_reason, null);
		}
		const relativePath = "src/content/posts/late-git-reference.md";
		await writeFile(
			join(f.root, relativePath),
			`${publication}\n晚到公开内容引用：${stored2.original.key}\n`,
		);
		await f.git(["add", "--", relativePath]);
		await f.git(["commit", "-m", "test: late media reference"]);
		await f.git(["push", target.remote, "HEAD:refs/heads/master"]);
		await cleanupQueue.tick(tickAt());
		rows = await queueRows(f, stored2.id);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_GIT");
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored2.original.key));
		await f.objects.verify("private", stored2.original);
	} finally {
		await cleanup(env);
	}
});

test("Git 扫描异常 fail-closed：停止删除并标记 REFERENCE_SCAN_FAILED", async () => {
	const env = await setup();
	try {
		const { f, jobs, target } = env;
		const stored = await uploadDynamic(f, "#225588");
		const executor = jobs.executor(target);
		let failing = false;
		const cleanupQueue = new MediaCleanup(
			f.adapter,
			f.media,
			() => {
				if (failing) throw new Error("git scan unavailable");
				return executor;
			},
			120_000,
		);
		await cleanupQueue.enqueue(7, [stored.id], "private_original");
		let rows = await queueRows(f, stored.id);
		assert.ok(rows.length >= 1);
		for (const row of rows) assert.equal(row.status, "pending");
		failing = true;
		await cleanupQueue.tick(new Date(Date.now() + 180_000));
		rows = await queueRows(f, stored.id);
		for (const row of rows) {
			assert.equal(row.status, "blocked");
			assert.equal(row.block_reason, "REFERENCE_SCAN_FAILED");
			assert.equal(row.eligible_after, null);
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored.original.key));
		await f.objects.verify("private", stored.original);
	} finally {
		await cleanup(env);
	}
});

test("公开后临时原件清理闭环：私有 AVIF 校验后物理清理 private_original 并保持副本可读", async () => {
	const env = await setup();
	try {
		const { f, jobs, target } = env;
		const stored = await uploadDynamic(f, "#884422");
		const studio = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const created = await studio.create(7, {
			requestId: randomUUID(),
			content: "公开后清理临时原件",
			media: [{ slotId: "slot-1", mediaId: stored.id, alt: "图" }],
		});
		const snapshot = await markLive(f, studio, created.id);
		const draft = await f.drafts.get(created.id, 7);
		const jobId = randomUUID();
		const meta = {
			ownerId: 7,
			requestId: jobId,
			snapshot: snapshot as unknown as StudioPendingSnapshot,
		};
		await f.db.query(
			`INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,status,stage,effects,studio_meta)
			 VALUES($1,7,$2,$3,$4,$5::jsonb,$6::jsonb,'publish','succeeded','complete',$7::jsonb,$8::jsonb)`,
			[
				jobId,
				hash(JSON.stringify(meta)),
				created.id,
				draft.revision,
				JSON.stringify(draft),
				JSON.stringify(target),
				JSON.stringify({
					verifiedCommit: "c".repeat(40),
					pushed: true,
				}),
				JSON.stringify(meta),
			],
		);
		const coordinator = new DynamicPublishCoordinator(
			f.adapter,
			f.drafts,
			jobs,
			f.media,
			async () => {
				throw new Error("unused artifact");
			},
			async () => {
				throw new Error("unused verifier");
			},
			120_000,
		);
		await coordinator.maintenance();
		let rows = await queueRows(f, stored.id);
		assert.equal(rows.length, 2);
		for (const row of rows) {
			assert.equal(row.scope, "private_original");
			assert.equal(row.status, "pending");
			assert.equal(row.block_reason, null);
		}
		await access(join(f.mediaConfig.privateRoot, "originals", stored.original.key));
		await f.objects.verify("private", stored.original);
		const jobAfterQueue = (
			await f.db.query<{ effects: Record<string, unknown> }>(
				"SELECT effects FROM dc_admin.jobs WHERE id=$1",
				[jobId],
			)
		).rows[0];
		assert.equal(jobAfterQueue.effects.cleanupQueued, true);

		await coordinator.cleanup!.tick(new Date(Date.now() + 180_000));
		rows = await queueRows(f, stored.id);
		assert.equal(rows.length, 2);
		for (const row of rows) {
			assert.equal(row.scope, "private_original");
			assert.equal(row.status, "completed");
			assert.equal(row.block_reason, null);
		}
		await assert.rejects(() =>
			access(join(f.mediaConfig.privateRoot, "originals", stored.original.key)),
		);
		await assert.rejects(() => f.objects.verify("private", stored.original));
		const current = await f.media.get(7, stored.id);
		assert.ok(current.dynamicVariants);
		for (const object of [
			current.dynamicVariants!.hd,
			current.dynamicVariants!.thumb,
		]) {
			await verifyDynamicVariant(
				join(f.mediaConfig.privateRoot, "originals", object.key),
				object,
			);
			await f.objects.verify("private", object);
		}
	} finally {
		await cleanup(env);
	}
});
