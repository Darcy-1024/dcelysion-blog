import { lstat, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type { Draft } from "../shared/contracts.js";
import type { PublishTarget } from "../shared/publishing.js";
import { DraftError, type DraftService, type Queryable } from "./drafts.js";
import { acquireExecutorLock } from "./executor.js";
import type { ReleaseDriver } from "./releases.js";

export async function withPublicationBase(
	drafts: DraftService,
	draft: Draft,
	target: PublishTarget,
) {
	const previous = await drafts.lastPushState(draft, target.fingerprint);
	if (!previous) return draft;
	if (previous.kind === "withdraw")
		return { ...draft, sourceId: null, remoteBase: undefined };
	return previous.source === null
		? draft
		: { ...draft, remoteBase: previous.source };
}

export async function lockJobWorker(stateRoot: string) {
	await mkdir(stateRoot, { recursive: true });
	return acquireExecutorLock(join(stateRoot, "worker.lock"), "EXECUTOR_BUSY");
}

export async function recoverInterruptedJobs(db: Queryable) {
	// Lock acquisition proves the prior worker is gone; containers are reconciled per job.
	await db.query(
		"UPDATE dc_admin.jobs SET status='queued' WHERE status='running'",
	);
}

export async function preserveInterruptedOutput(
	path: string,
	interruptedPath: string,
) {
	try {
		await lstat(path);
		await rename(path, interruptedPath);
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
	}
}

export async function releaseList(
	releases: Map<string, ReleaseDriver>,
	target: PublishTarget,
) {
	const driver = releases.get(target.id);
	if (!driver) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
	return driver.list();
}

export async function rollbackRelease(
	db: Queryable,
	releases: Map<string, ReleaseDriver>,
	stateRoot: string,
	target: PublishTarget,
	owner: number,
	input: Record<string, unknown>,
) {
	if (
		input.confirm !== target.fingerprint ||
		typeof input.releaseId !== "string" ||
		!(input.expected === null || typeof input.expected === "string")
	)
		throw new DraftError(400, "PUBLISH_CONFIRM");
	const driver = releases.get(target.id);
	if (!driver) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
	const unlock = await lockJobWorker(stateRoot);
	try {
		await driver.rollback(input.releaseId, input.expected);
		await db.query(
			"INSERT INTO dc_admin.audit(actor_id,action,result) VALUES($1,'release.rollback','success')",
			[owner],
		);
		return driver.list();
	} finally {
		await unlock();
	}
}
