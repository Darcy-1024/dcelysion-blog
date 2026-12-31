import assert from "node:assert/strict";
import { test } from "node:test";
import { get } from "svelte/store";
import {
	hydrateTasks,
	jobs,
	resetTaskCenter,
	taskListStatus,
} from "../client/task-center.js";

test("refresh discovers server-created jobs and keeps the previous list on failure", async (t) => {
	const entries: { id: string; status: string; createdAt: string }[] = [];
	let fail = false;
	const fetch = t.mock.method(globalThis, "fetch", async (path: string) => {
		assert.equal(path, "/api/jobs");
		if (fail) throw new Error("offline");
		return Response.json({ ok: true, data: entries });
	});
	t.after(resetTaskCenter);

	await hydrateTasks();
	assert.deepEqual(get(jobs), []);

	entries.push({
		id: "scheduled",
		status: "queued",
		createdAt: "2026-12-31T00:00:00.000Z",
	});
	const refresh = hydrateTasks();
	assert.equal(hydrateTasks(), refresh);
	assert.equal(get(taskListStatus).loading, true);
	await refresh;
	assert.equal(fetch.mock.callCount(), 2);
	assert.equal(get(jobs)[0].id, "scheduled");

	fail = true;
	await hydrateTasks();
	assert.equal(get(taskListStatus).loading, false);
	assert.ok(get(taskListStatus).error);
	assert.equal(get(jobs)[0].id, "scheduled");

	fail = false;
	await hydrateTasks();
	assert.equal(get(taskListStatus).error, "");
});
