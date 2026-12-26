import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DraftSession } from "../client/draft-session.js";
import { nextJobPoll } from "../client/job-monitor.js";
import {
	lookupPublication,
	submitPublication,
} from "../client/publish-controller.js";
import { fetchAllStudioDynamics, mapServerJob } from "../client/studio-api.js";
import {
	createIndexedDbOfflineStore,
	createMemoryOfflineStore,
	restoreOfflineDraft,
	runReconnectDraftSync,
	saveOfflineDraft,
} from "../client/studio-offline.js";
import { createEmptyDraft } from "../client/studio-state.js";
import type { DraftService } from "../server/drafts.js";
import { DynamicPublishCoordinator } from "../server/dynamic-publish.js";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import type { JobService } from "../server/jobs.js";
import { fixture } from "./fixture.js";

test("a failed local write never looks durable", async () => {
	await assert.rejects(
		saveOfflineDraft(createIndexedDbOfflineStore(), {
			origin: "https://admin.invalid",
			accountId: 7,
			draftId: "active",
			draft: createEmptyDraft(),
			deviceSync: "local_only",
		}),
		/INDEXEDDB_UNAVAILABLE/,
	);
});

test("a failed withdrawal remains retryable and stops polling", () => {
	const job = mapServerJob({
		id: randomUUID(),
		draftId: randomUUID(),
		revision: 1,
		title: "draft",
		hasMedia: false,
		createdAt: "",
		updatedAt: "",
		status: "failed",
		kind: "withdraw",
		effects: {},
		stage: "shared_release",
		error: "SHARED_RELEASE_DOWNLOAD_FAILED",
	});
	assert.equal(job.state, "failed");
	assert.equal(nextJobPoll([job], []), Number.POSITIVE_INFINITY);
	assert.equal(nextJobPoll([{ ...job, status: "running" }], []), 2500);
});

test("page through every state and deduplicate records moved between groups", async (t) => {
	t.mock.method(globalThis, "fetch", async (path: string) => {
		const params = new URL(path, "https://admin.invalid").searchParams;
		const start = (Number(params.get("page")) - 1) * 100;
		const state = params.get("managementState");
		const total = state === "normal" ? 101 : state === "archived" ? 1 : 0;
		const items = Array.from({ length: total }, (_, id) => ({
			id: String(id),
			media: [],
		}));
		return Response.json({
			ok: true,
			data: { total, items: items.slice(start, start + 100) },
		});
	});
	const rows = await fetchAllStudioDynamics();
	assert.equal(rows.length, 101);
	assert.ok(rows.some((row) => row.id === "100"));
});

test("replay lost draft writes after reload and reconcile a scheduled publish without a second POST", async (t) => {
	const f = await fixture();
	t.after(() => f.db.close());
	// No scheduler, release driver or real HTTP requests in this fixture.
	const coordinator = new DynamicPublishCoordinator(
		f.adapter,
		f.drafts,
		{} as JobService,
		null,
	);
	const studio = new DynamicStudioService(
		f.drafts,
		f.adapter,
		null,
		undefined,
		coordinator,
	);
	const store = createMemoryOfflineStore();
	const origin = "https://admin.invalid";
	let drop = true;
	let posts = 0;
	t.mock.method(
		globalThis,
		"fetch",
		async (path: string, init: RequestInit) => {
			const url = new URL(path, origin);
			const match = url.pathname.match(
				/^\/api\/studio\/dynamics(?:\/([^/]+)\/([^/]+))?$/,
			);
			assert.ok(match);
			const [, id, action] = match;
			const body = JSON.parse(String(init.body ?? "{}"));
			if (init.method === "POST") posts++;
			const data =
				action === "publish-receipt"
					? await studio.publishReceipt(
							7,
							id,
							url.searchParams.get("requestId") ?? "",
						)
					: action === "publish-snapshot"
						? await studio.queuePublish(7, id, body)
						: action === "save"
							? await studio.save(7, id, body)
							: await studio.create(7, body);
			if (drop) {
				drop = false;
				throw new TypeError("lost response");
			}
			return Response.json({ ok: true, data });
		},
	);
	const draft = {
		...createEmptyDraft(),
		content: "first",
		visibility: "public" as const,
	};
	let session = new DraftSession();
	let revision: number | null = null;
	const save = () =>
		session.save(
			structuredClone(draft),
			revision,
			false,
			async () => {
				await saveOfflineDraft(store, {
					origin,
					accountId: 7,
					draftId: "active",
					draft,
					deviceSync: "local_only",
					pendingWrite: structuredClone(session.pending),
				});
			},
			() => true,
			(id, rev) => {
				draft.editingId = id;
				revision = rev;
			},
		);
	await assert.rejects(save(), /lost response/);
	const restored = await restoreOfflineDraft(store, origin, 7, "active");
	assert.ok(restored?.pendingWrite);
	session = new DraftSession(restored.pendingWrite);
	const first = await save();
	assert.equal((await studio.list(7)).total, 1);
	assert.equal(first?.currentRev, 1);
	draft.content = "second";
	drop = true;
	await assert.rejects(save(), /lost response/);
	draft.content = "third";
	session.edited();
	const saved = await save();
	assert.ok(saved);
	assert.equal(saved.content, "third");
	assert.equal(saved.currentRev, 3);

	const requestId = randomUUID();
	const scheduledAt = new Date(Date.now() + 3600000).toISOString();
	drop = true;
	await assert.rejects(
		submitPublication({
			requestId,
			id: saved.id,
			revision: 3,
			plan: "scheduled",
			scheduledAt,
			changed: false,
		}),
		/lost response/,
	);
	const before = posts;
	const outcome = await runReconnectDraftSync({
		draft: { ...draft, deviceSync: "synced" },
		recoveredFiles: [],
		pendingPublishRequestId: requestId,
		resumeUploads: () => assert.fail(),
		syncDraft: async () => assert.fail(),
		reconcilePublish: async (id) => {
			const queued = await lookupPublication(saved.id, id);
			assert.ok(queued);
			assert.equal(queued.pendingRev, 3);
			assert.equal(
				nextJobPoll([], [queued], Date.parse(scheduledAt) - 10000),
				10500,
			);
			return Boolean(queued);
		},
	});
	assert.equal(outcome.reconciledRequestId, requestId);
	assert.equal(posts, before);
});

test("task summaries use a single owner-scoped query regardless of history size", async () => {
	for (const count of [1, 100]) {
		let queries = 0;
		const adapter = {
			async query(sql: string, params?: unknown[]) {
				queries++;
				assert.match(sql, /owner_id=\$1/);
				assert.deepEqual(params, [7]);
				assert.doesNotMatch(sql, /job_logs|to_jsonb\(jobs\)/);
				return {
					rows: Array.from({ length: count }, () => ({ id: randomUUID() })),
				};
			},
		};
		const coordinator = new DynamicPublishCoordinator(
			adapter,
			{} as DraftService,
			{} as JobService,
			null,
		);
		assert.equal((await coordinator.list(7)).length, count);
		assert.equal(queries, 1);
	}
});

test("an unresolved publish never triggers another draft revision on reconnect", async () => {
	const result = await runReconnectDraftSync({
		draft: { ...createEmptyDraft(), content: "unsynced" },
		recoveredFiles: [],
		pendingPublishRequestId: randomUUID(),
		reconcilePublish: async () => false,
		syncDraft: async () => assert.fail("must check the receipt before syncing"),
		resumeUploads: () => assert.fail(),
	});
	assert.equal(result.reconciledRequestId, undefined);
	assert.equal(result.syncedDraft, false);
});
