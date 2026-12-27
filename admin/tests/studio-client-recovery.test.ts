import assert from "node:assert/strict";
import { test } from "node:test";
import { DraftSession } from "../client/draft-session.js";
import { JobDetails, JobMonitor } from "../client/job-monitor.js";
import { mapServerJob } from "../client/studio-api.js";
import {
	createMemoryOfflineStore,
	restoreOfflineDraft,
	saveOfflineDraft,
} from "../client/studio-offline.js";
import { createEmptyDraft } from "../client/studio-state.js";
import type { StudioDynamic } from "../client/studio-types.js";

test("edits made during replay survive a second lost receipt and reload", async (t) => {
	const store = createMemoryOfflineStore();
	const key = {
		origin: "https://studio.invalid",
		accountId: 7,
		draftId: "active",
	};
	const draft = { ...createEmptyDraft(), content: "A" };
	let revision: number | null = null;
	let session = new DraftSession();
	const requests: { content: string; requestId: string; revision?: number }[] =
		[];
	t.mock.method(
		globalThis,
		"fetch",
		async (_path: string, init: RequestInit) => {
			const body = JSON.parse(String(init.body));
			requests.push(body);
			if (requests.length === 1 || requests.length === 3) {
				throw new TypeError("lost response");
			}
			if (requests.length === 2) {
				draft.content = "C";
				session.edited();
			}
			return Response.json({
				ok: true,
				data: {
					id: "draft",
					media: [],
					content: body.content,
					currentRev: (body.revision ?? 0) + 1,
				},
			});
		},
	);
	const save = () => {
		const snapshot = structuredClone(draft);
		return session.save(
			snapshot,
			revision,
			false,
			async () => {
				await saveOfflineDraft(store, {
					...key,
					draft,
					deviceSync: "local_only",
					editingBaseRev: revision,
					pendingWrite: structuredClone(session.pending),
				});
			},
			() => true,
			(id, rev) => {
				draft.editingId = id;
				revision = rev;
			},
			() => snapshot.content !== draft.content,
		);
	};
	await assert.rejects(save(), /lost response/);
	draft.content = "B";
	session.edited();
	await assert.rejects(save(), /lost response/);
	const restored = await restoreOfflineDraft(
		store,
		key.origin,
		key.accountId,
		key.draftId,
	);
	assert.equal(restored?.draft.content, "C");
	assert.equal(restored.editingBaseRev, 1);
	session = new DraftSession(restored.pendingWrite);
	const saved = await save();
	assert.equal(saved?.content, "C");
	assert.equal(saved?.currentRev, 3);
	assert.deepEqual(
		requests.map((r) => r.content),
		["A", "A", "B", "B", "C"],
	);
	assert.deepEqual(requests[0], requests[1]);
	assert.deepEqual(requests[2], requests[3]);
	assert.notEqual(requests[4].requestId, requests[3].requestId);
	assert.equal(requests[4].revision, 2);
});

test("terminal job details retry independently, deduplicate and stop after two retries", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const details = new JobDetails();
	const job = mapServerJob({
		id: "job",
		draftId: "draft",
		revision: 1,
		title: "draft",
		hasMedia: false,
		createdAt: "",
		updatedAt: "",
		status: "succeeded",
		kind: "publish",
		effects: {},
		error: null,
		stage: "complete",
	});
	const queued = {
		id: "draft",
		pendingRequestId: "job",
		publishState: "queued",
	} as StudioDynamic;
	const live = {
		...queued,
		publishState: "live" as const,
		pendingRequestId: undefined,
	};
	assert.deepEqual([...details.update([job], [queued])], ["draft"]);
	let calls = 0;
	const applied: StudioDynamic[] = [];
	await details.refresh(
		"draft",
		async () => {
			if (++calls === 1) throw new Error("offline");
			return live;
		},
		(record) => applied.push(record),
	);
	assert.equal(details.update([job], [queued]).size, 0);
	t.mock.timers.tick(5000);
	await Promise.resolve();
	assert.deepEqual(applied, [live]);
	assert.equal(calls, 2);

	calls = 0;
	await details.refresh(
		"draft",
		async () => {
			calls++;
			throw new Error("offline");
		},
		() => assert.fail(),
	);
	for (let i = 0; i < 4; i++) {
		t.mock.timers.tick(5000);
		await Promise.resolve();
	}
	assert.equal(calls, 3);
});

function deferred<T>() {
	let resolve!: (result: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

test("new state and session teardown invalidate stale details, retries and poll timers", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const details = new JobDetails();
	const stale = deferred<StudioDynamic>();
	const first = details.refresh(
		"draft",
		() => stale.promise,
		() => assert.fail(),
	);
	const current = { id: "draft", currentRev: 3 } as StudioDynamic;
	const applied: StudioDynamic[] = [];
	await details.refresh(
		"draft",
		async () => current,
		(record) => applied.push(record),
	);
	stale.resolve({ ...current, currentRev: 2 });
	await first;
	assert.deepEqual(applied, [current]);

	let calls = 0;
	await details.refresh(
		"draft",
		async () => {
			calls++;
			throw new Error("offline");
		},
		() => assert.fail(),
	);
	const monitor = new JobMonitor();
	const poll = deferred<void>();
	monitor.schedule(2500, async () => {
		calls++;
		await poll.promise;
	});
	t.mock.timers.tick(2500);
	details.stop();
	monitor.stop();
	poll.resolve();
	await Promise.resolve();
	await Promise.resolve();
	t.mock.timers.tick(10000);
	assert.equal(calls, 2);
});
