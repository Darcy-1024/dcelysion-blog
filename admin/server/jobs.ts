import { lstat, mkdir, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import pg from "pg";
import { isConfiguration } from "../shared/configuration.js";
import type { Draft } from "../shared/contracts.js";
import { inspect, needsPrivateMedia } from "../shared/editor.js";
import type {
	Job,
	JobEffects,
	PostSchedule,
	PublishingInfo,
	PublishTarget,
} from "../shared/publishing.js";
import type { BuildDriver } from "./build.js";
import { CandidateExecutor, contentPath } from "./candidate.js";
import { configurationMedia } from "./configuration.js";
import {
	DraftError,
	type DraftService,
	hash,
	type Queryable,
	uuid,
} from "./drafts.js";
import { acquireExecutorLock, reportExecutorError } from "./executor.js";
import type { MediaService } from "./media.js";
import type { DynamicPublishCoordinator } from "./dynamic-publish.js";
import { inside } from "./paths.js";
import { validateMedia, validateSnapshot } from "./publish-validation.js";
import {
	packageArtifact,
	type ReleaseDriver,
	readPackage,
} from "./releases.js";

export type JobConfiguration = {
	stateRoot: string;
	repository: string;
	targets: PublishTarget[];
	mediaOrigins: string[];
};
export class JobService {
	studio?: DynamicPublishCoordinator;
	private db: Queryable;
	private pool?: pg.Pool;
	private worker: Promise<void> | null = null;
	private scheduling: Promise<void> | null = null;
	lastExecutionError?: ReturnType<typeof reportExecutorError>;
	constructor(
		private config: JobConfiguration,
		private drafts: DraftService,
		private builder: BuildDriver,
		private releases: Map<string, ReleaseDriver>,
		databaseUrl: string,
		adapter?: Queryable,
		private media: MediaService | null = null,
	) {
		if (inside(resolve(config.repository), resolve(config.stateRoot)))
			throw new Error("Executor state must be outside the content repository");
		if (adapter) this.db = adapter;
		else {
			this.pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
			this.db = this.pool;
		}
	}
	async close() {
		await this.scheduling;
		await this.worker;
		await this.pool?.end();
	}
	async info(): Promise<PublishingInfo> {
		const available = await this.builder.available();
		return {
			targets: this.config.targets,
			buildMode: this.builder.mode,
			available,
			reason: available ? null : "BUILD_UNAVAILABLE",
		};
	}
	executor(target: PublishTarget) {
		return new CandidateExecutor(
			this.config.repository,
			target.remote,
			target.branch,
			join(this.config.stateRoot, "source.git"),
		);
	}
	studioTarget() {
		const target = this.config.targets.find((entry) => entry.pages && entry.branch === "master");
		if (!target) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
		return target;
	}
	mediaOrigins() { return this.config.mediaOrigins; }
	private target(id: unknown) {
		const value = this.config.targets.find((target) => target.id === id);
		if (!value) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
		return value;
	}
	directory(id: string) {
		return join(this.config.stateRoot, uuid(id));
	}
	private decode(row: Record<string, unknown>): Job {
		const data = (row.document || row) as Record<string, unknown>;
		return {
			id: String(data.id),
			draftId: data.draft_id == null ? null : String(data.draft_id),
			revision: Number(data.revision),
			snapshot: data.snapshot as Draft,
			mediaPlan: data.media_plan
				? (data.media_plan as Job["mediaPlan"])
				: undefined,
			target: data.target as PublishTarget,
			kind: data.kind as Job["kind"],
			...(data.studio_meta ? { studioMeta: data.studio_meta as Job["studioMeta"] } : {}),
			status: data.status as Job["status"],
			stage: String(data.stage),
			effects: data.effects as JobEffects,
			error: data.error === null ? null : String(data.error),
			attempt: Number(data.attempt),
			createdAt: new Date(String(data.created_at)).toISOString(),
			logs: [],
		};
	}
	async get(owner: number, id: string) {
		const row = (
			await this.db.query(
				"SELECT to_jsonb(jobs) AS document FROM dc_admin.jobs WHERE id=$1 AND owner_id=$2",
				[uuid(id), owner],
			)
		).rows[0];
		if (!row) throw new DraftError(404, "NOT_FOUND");
		const job = this.decode(row);
		job.logs = (
			await this.db.query(
				"SELECT stage,message,created_at FROM dc_admin.job_logs WHERE job_id=$1 ORDER BY id",
				[id],
			)
		).rows as Job["logs"];
		return job;
	}
	async list(owner: number) {
		return (
			await this.db.query(
				"SELECT to_jsonb(jobs) AS document FROM dc_admin.jobs WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 40",
				[owner],
			)
		).rows.map((row) => this.decode(row));
	}
	private async withPublicationBase(draft: Draft, target: PublishTarget) {
		const previous = await this.drafts.lastPushState(draft, target.fingerprint);
		if (!previous) return draft;
		if (previous.kind === "withdraw")
			return { ...draft, sourceId: null, remoteBase: undefined };
		return previous.source === null
			? draft
			: { ...draft, remoteBase: previous.source };
	}
	async diff(owner: number, input: Record<string, unknown>) {
		const kind = input.kind === undefined ? "publish" : input.kind;
		if (kind !== "preview" && kind !== "publish" && kind !== "withdraw")
			throw new DraftError(400, "INPUT");
		const draft = await this.drafts.get(uuid(input.draftId), owner);
		if (draft.revision !== input.revision)
			throw new DraftError(409, "REVISION_CONFLICT");
		if (kind === "withdraw") {
			if (draft.kind !== "posts") throw new DraftError(422, "PUBLISH_INVALID");
			if ((await this.drafts.sourceState(draft)).changed)
				throw new DraftError(409, "SOURCE_CONFLICT");
			const target = this.target(input.targetId);
			const executor = this.executor(target);
			const base = await executor.remoteHead();
			const resolved = await this.withPublicationBase(draft, target);
			const path = contentPath(resolved);
			const before = await executor.read(executor.repository, base, path);
			if (before === null) throw new DraftError(409, "NOT_PUBLISHED");
			await executor.checkSource(resolved, base);
			return {
				draftId: draft.id,
				revision: draft.revision,
				base,
				target,
				path,
				before,
				after: "",
				withdraw: true,
				mediaPlan: undefined,
				mediaConfirm: null,
			};
		}
		validateSnapshot(draft);
		if ((await this.drafts.sourceState(draft)).changed)
			throw new DraftError(409, "SOURCE_CONFLICT");
		const target = this.target(input.targetId);
		const base = await this.executor(target).remoteHead();
		const mediaPlan = isConfiguration(draft.kind)
			? await configurationMedia(owner, draft, this.media)
			: await this.media?.plan(owner, draft.source);
		const resolved = await this.withPublicationBase(
			mediaPlan ? { ...draft, source: mediaPlan.source } : draft,
			target,
		);
		return {
			draftId: draft.id,
			revision: draft.revision,
			base,
			target,
			...(await this.executor(target).diff(resolved, base)),
			mediaPlan,
			mediaConfirm: mediaPlan?.dependencies.length
				? hash(JSON.stringify(mediaPlan))
				: null,
		};
	}
	async create(owner: number, input: Record<string, unknown>) {
		const id = uuid(input.requestId);
		const draftId = uuid(input.draftId);
		const target = this.target(input.targetId);
		const kind = input.kind;
		if (
			(kind !== "preview" && kind !== "publish" && kind !== "withdraw") ||
			!Number.isSafeInteger(input.revision)
		)
			throw new DraftError(400, "INPUT");
		if (
			(kind === "publish" || kind === "withdraw") &&
			input.confirm !== target.fingerprint
		)
			throw new DraftError(400, "PUBLISH_CONFIRM");
		if (typeof input.base !== "string" || !/^[a-f0-9]{40}$/u.test(input.base))
			throw new DraftError(400, "INPUT");
		const fingerprint = hash(
			JSON.stringify({
				draftId,
				revision: input.revision,
				target,
				kind,
				base: input.base,
				mediaConfirm: kind === "withdraw" ? null : input.mediaConfirm || null,
			}),
		);
		const existing = (
			await this.db.query(
				"SELECT request_hash FROM dc_admin.jobs WHERE id=$1 AND owner_id=$2",
				[id, owner],
			)
		).rows[0];
		if (existing) {
			if (existing.request_hash !== fingerprint)
				throw new DraftError(409, "REQUEST_REUSE");
			return this.get(owner, id);
		}
		const draft = await this.withPublicationBase(
			await this.drafts.get(draftId, owner),
			target,
		);
		if (draft.revision !== input.revision)
			throw new DraftError(409, "REVISION_CONFLICT");
		if (kind === "withdraw" && draft.kind !== "posts")
			throw new DraftError(422, "PUBLISH_INVALID");
		const metadata = kind === "withdraw" ? null : validateSnapshot(draft);
		if (
			kind === "publish" &&
			draft.kind === "posts" &&
			metadata?.values.draft === true
		)
			throw new DraftError(
				422,
				draft.source.includes("/__managed-media/")
					? "MEDIA_PRIVATE_DRAFT"
					: "PRIVATE_ARTICLE",
			);
		if ((await this.drafts.sourceState(draft)).changed)
			throw new DraftError(409, "SOURCE_CONFLICT");
		const executor = this.executor(target);
		if ((await executor.remoteHead()) !== input.base)
			throw new DraftError(409, "REMOTE_CONFLICT");
		if (kind === "withdraw") {
			const remoteFile = await executor.read(
				executor.repository,
				input.base,
				contentPath(draft),
			);
			if (remoteFile === null) throw new DraftError(409, "NOT_PUBLISHED");
		}
		await executor.checkSource(draft, input.base);
		const publicPlan =
			kind === "withdraw"
				? undefined
				: isConfiguration(draft.kind)
					? await configurationMedia(owner, draft, this.media)
					: await this.media?.plan(owner, draft.source);
		if (kind !== "withdraw" && publicPlan?.dependencies.length) {
			if (input.mediaConfirm !== hash(JSON.stringify(publicPlan)))
				throw new DraftError(409, "MEDIA_CONFIRM_CHANGED");
			if (
				kind === "publish" &&
				!isConfiguration(draft.kind) &&
				(metadata?.values.draft === true ||
					(draft.kind === "posts" && needsPrivateMedia(draft.source)))
			)
				throw new DraftError(422, "MEDIA_PRIVATE_DRAFT");
		} else if (
			kind !== "withdraw" &&
			draft.source.includes("/__managed-media/") &&
			!this.media
		)
			throw new DraftError(503, "MEDIA_NOT_CONFIGURED");
		const mediaPlan =
			kind === "withdraw"
				? null
				: kind === "preview"
					? isConfiguration(draft.kind)
						? await configurationMedia(owner, draft, this.media, true)
						: await this.media?.plan(owner, draft.source, true)
					: publicPlan;
		// INSERT SELECT binds the captured document to its actual revision in one SQL statement.
		await this.db.query(
			`INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,effects,media_plan)
   SELECT $1,$2,$3,id,revision,$6::jsonb,$7::jsonb,$8,$9::jsonb,$10::jsonb FROM dc_admin.drafts WHERE id=$4 AND owner_id=$2 AND revision=$5 ON CONFLICT(id) DO NOTHING`,
			[
				id,
				owner,
				fingerprint,
				draftId,
				input.revision,
				JSON.stringify(draft),
				JSON.stringify(target),
				kind,
				JSON.stringify({ base: input.base, buildMode: this.builder.mode }),
				mediaPlan ? JSON.stringify(mediaPlan) : null,
			],
		);
		const receipt = (
			await this.db.query(
				"SELECT request_hash FROM dc_admin.jobs WHERE id=$1 AND owner_id=$2",
				[id, owner],
			)
		).rows[0];
		if (!receipt) throw new DraftError(409, "REVISION_CONFLICT");
		if (receipt.request_hash !== fingerprint)
			throw new DraftError(409, "REQUEST_REUSE");
		if (kind === "withdraw") {
			await this.db.query(
				"UPDATE dc_admin.post_schedules SET status='cancelled',updated_at=now() WHERE owner_id=$1 AND draft_id=$2 AND status='scheduled'",
				[owner, draftId],
			);
		}
		this.kick();
		return this.get(owner, id);
	}
	private decodeSchedule(row: Record<string, unknown>): PostSchedule {
		const data = (row.document || row) as Record<string, unknown>;
		const snapshot = data.snapshot as Draft;
		const title = String(
			inspect(snapshot.source, "posts").values.title || snapshot.path,
		);
		return {
			id: String(data.id),
			draftId: String(data.draft_id),
			revision: Number(data.revision),
			path: snapshot.path,
			title,
			target: data.target as PublishTarget,
			scheduledAt: new Date(String(data.scheduled_at)).toISOString(),
			status: data.status as PostSchedule["status"],
			jobId: data.job_id == null ? null : String(data.job_id),
			error: data.error === null ? null : String(data.error),
			createdAt: new Date(String(data.created_at)).toISOString(),
			updatedAt: new Date(String(data.updated_at)).toISOString(),
		};
	}
	async getSchedule(owner: number, id: string): Promise<PostSchedule> {
		const row = (
			await this.db.query(
				"SELECT to_jsonb(post_schedules) AS document FROM dc_admin.post_schedules WHERE id=$1 AND owner_id=$2",
				[uuid(id), owner],
			)
		).rows[0];
		if (!row) throw new DraftError(404, "NOT_FOUND");
		return this.decodeSchedule(row);
	}
	async listSchedules(owner: number, draftId?: string): Promise<PostSchedule[]> {
		const rows = draftId
			? (
					await this.db.query(
						"SELECT to_jsonb(post_schedules) AS document FROM dc_admin.post_schedules WHERE owner_id=$1 AND draft_id=$2 ORDER BY created_at DESC LIMIT 20",
						[owner, uuid(draftId)],
					)
				).rows
			: (
					await this.db.query(
						"SELECT to_jsonb(post_schedules) AS document FROM dc_admin.post_schedules WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 40",
						[owner],
					)
				).rows;
		return rows.map((row) => this.decodeSchedule(row));
	}
	async schedule(
		owner: number,
		input: Record<string, unknown>,
		now = new Date(),
	): Promise<PostSchedule> {
		const id = uuid(input.requestId);
		const draftId = uuid(input.draftId);
		const target = this.target(input.targetId);
		if (!Number.isSafeInteger(input.revision))
			throw new DraftError(400, "INPUT");
		if (input.confirm !== target.fingerprint)
			throw new DraftError(400, "PUBLISH_CONFIRM");
		if (typeof input.base !== "string" || !/^[a-f0-9]{40}$/u.test(input.base))
			throw new DraftError(400, "INPUT");
		if (typeof input.scheduledAt !== "string")
			throw new DraftError(400, "SCHEDULE_TIME_INVALID");
		const parsedAt = Date.parse(input.scheduledAt);
		if (!Number.isFinite(parsedAt) || parsedAt <= now.getTime())
			throw new DraftError(400, "SCHEDULE_TIME_INVALID");
		const scheduledAt = new Date(parsedAt).toISOString();
		const fingerprint = hash(
			JSON.stringify({
				draftId,
				revision: input.revision,
				target,
				base: input.base,
				mediaConfirm: input.mediaConfirm || null,
				scheduledAt,
			}),
		);
		const existing = (
			await this.db.query(
				"SELECT request_hash FROM dc_admin.post_schedules WHERE id=$1 AND owner_id=$2",
				[id, owner],
			)
		).rows[0];
		if (existing) {
			if (existing.request_hash !== fingerprint)
				throw new DraftError(409, "REQUEST_REUSE");
			return this.getSchedule(owner, id);
		}
		const draft = await this.withPublicationBase(
			await this.drafts.get(draftId, owner),
			target,
		);
		if (draft.kind !== "posts") throw new DraftError(422, "PUBLISH_INVALID");
		if (draft.revision !== input.revision)
			throw new DraftError(409, "REVISION_CONFLICT");
		const metadata = validateSnapshot(draft);
		if (metadata.values.draft === true)
			throw new DraftError(
				422,
				draft.source.includes("/__managed-media/")
					? "MEDIA_PRIVATE_DRAFT"
					: "PRIVATE_ARTICLE",
			);
		if ((await this.drafts.sourceState(draft)).changed)
			throw new DraftError(409, "SOURCE_CONFLICT");
		const executor = this.executor(target);
		if ((await executor.remoteHead()) !== input.base)
			throw new DraftError(409, "REMOTE_CONFLICT");
		await executor.checkSource(draft, input.base);
		const publicPlan = await this.media?.plan(owner, draft.source);
		if (publicPlan?.dependencies.length) {
			if (input.mediaConfirm !== hash(JSON.stringify(publicPlan)))
				throw new DraftError(409, "MEDIA_CONFIRM_CHANGED");
			if (needsPrivateMedia(draft.source))
				throw new DraftError(422, "MEDIA_PRIVATE_DRAFT");
		} else if (draft.source.includes("/__managed-media/") && !this.media)
			throw new DraftError(503, "MEDIA_NOT_CONFIGURED");
		try {
			await this.db.query(
				`INSERT INTO dc_admin.post_schedules(id,owner_id,request_hash,draft_id,revision,snapshot,media_plan,target,scheduled_at)
   SELECT $1,$2,$3,id,revision,$6::jsonb,$7::jsonb,$8::jsonb,$9::timestamptz
   FROM dc_admin.drafts WHERE id=$4 AND owner_id=$2 AND kind='posts' AND revision=$5
   ON CONFLICT(id) DO NOTHING`,
				[
					id,
					owner,
					fingerprint,
					draftId,
					input.revision,
					JSON.stringify(draft),
					publicPlan ? JSON.stringify(publicPlan) : null,
					JSON.stringify(target),
					scheduledAt,
				],
			);
		} catch (cause) {
			if (
				cause &&
				typeof cause === "object" &&
				"code" in cause &&
				cause.code === "23505"
			)
				throw new DraftError(409, "SCHEDULE_EXISTS");
			throw cause;
		}
		const receipt = (
			await this.db.query(
				"SELECT request_hash FROM dc_admin.post_schedules WHERE id=$1 AND owner_id=$2",
				[id, owner],
			)
		).rows[0];
		if (!receipt) throw new DraftError(409, "REVISION_CONFLICT");
		if (receipt.request_hash !== fingerprint)
			throw new DraftError(409, "REQUEST_REUSE");
		return this.getSchedule(owner, id);
	}
	async cancelSchedule(owner: number, id: string): Promise<PostSchedule> {
		const scheduleId = uuid(id);
		const result = await this.db.query(
			"UPDATE dc_admin.post_schedules SET status='cancelled',updated_at=now() WHERE id=$1 AND owner_id=$2 AND status='scheduled' RETURNING to_jsonb(post_schedules) AS document",
			[scheduleId, owner],
		);
		if (result.rows[0]) return this.decodeSchedule(result.rows[0]);
		const exists = (
			await this.db.query(
				"SELECT 1 FROM dc_admin.post_schedules WHERE id=$1 AND owner_id=$2",
				[scheduleId, owner],
			)
		).rows.length;
		throw new DraftError(
			exists ? 409 : 404,
			exists ? "SCHEDULE_STATE" : "NOT_FOUND",
		);
	}
	async tickScheduled(now = new Date()) {
		if (this.scheduling) return this.scheduling;
		this.scheduling = this.enqueueDueSchedules(now).finally(() => {
			this.scheduling = null;
		});
		return this.scheduling;
	}
	private async enqueueDueSchedules(now: Date) {
		const rows = (
			await this.db.query(
				"SELECT to_jsonb(post_schedules) AS document FROM dc_admin.post_schedules WHERE status='scheduled' AND scheduled_at<=$1 ORDER BY scheduled_at,created_at LIMIT 20",
				[now.toISOString()],
			)
		).rows;
		if (!rows.length) return;
		let enqueuedAny = false;
		for (const row of rows) {
			const data = (row.document || row) as Record<string, unknown>;
			const scheduleId = String(data.id);
			const owner = Number(data.owner_id);
			const draftId = String(data.draft_id);
			const revision = Number(data.revision);
			const target = data.target as PublishTarget;
			const savedMediaPlan = data.media_plan
				? (data.media_plan as Job["mediaPlan"])
				: null;
			try {
				const configured = this.target(target.id);
				if (configured.fingerprint !== target.fingerprint)
					throw new DraftError(409, "TARGET_CHANGED");
				const currentDraft = await this.drafts.get(draftId, owner);
				if (currentDraft.kind !== "posts")
					throw new DraftError(422, "PUBLISH_INVALID");
				if (currentDraft.revision !== revision)
					throw new DraftError(409, "REVISION_CONFLICT");
				const metadata = validateSnapshot(currentDraft);
				if (metadata.values.draft === true)
					throw new DraftError(
						422,
						currentDraft.source.includes("/__managed-media/")
							? "MEDIA_PRIVATE_DRAFT"
							: "PRIVATE_ARTICLE",
					);
				if ((await this.drafts.sourceState(currentDraft)).changed)
					throw new DraftError(409, "SOURCE_CONFLICT");
				const resolved = await this.withPublicationBase(currentDraft, target);
				const executor = this.executor(target);
				const base = await executor.remoteHead();
				await executor.checkSource(resolved, base);
				const currentPlan = await this.media?.plan(owner, currentDraft.source);
				if (currentPlan?.dependencies.length) {
					if (
						!savedMediaPlan ||
						hash(JSON.stringify(currentPlan)) !==
							hash(JSON.stringify(savedMediaPlan))
					)
						throw new DraftError(409, "MEDIA_CONFIRM_CHANGED");
					if (needsPrivateMedia(currentDraft.source))
						throw new DraftError(422, "MEDIA_PRIVATE_DRAFT");
				} else if (
					currentDraft.source.includes("/__managed-media/") &&
					!this.media
				)
					throw new DraftError(503, "MEDIA_NOT_CONFIGURED");
				const mediaPlan = currentPlan ?? savedMediaPlan;
				const requestHash = hash(
					JSON.stringify({
						scheduleId,
						draftId,
						revision,
						target,
						kind: "publish",
						base,
					}),
				);
				const created = await this.db.query(
					`WITH claimed AS (
      UPDATE dc_admin.post_schedules
      SET status='enqueued',error=NULL,updated_at=now()
      WHERE id=$1 AND owner_id=$2 AND status='scheduled'
      RETURNING id
     )
     INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,effects,media_plan)
     SELECT $1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,'publish',$8::jsonb,$9::jsonb
     FROM claimed
     ON CONFLICT(id) DO NOTHING
     RETURNING id`,
					[
						scheduleId,
						owner,
						requestHash,
						draftId,
						revision,
						JSON.stringify(resolved),
						JSON.stringify(target),
						JSON.stringify({ base, buildMode: this.builder.mode }),
						mediaPlan ? JSON.stringify(mediaPlan) : null,
					],
				);
				if (created.rows.length) {
					await this.db.query(
						"UPDATE dc_admin.post_schedules SET job_id=$1,updated_at=now() WHERE id=$1 AND status='enqueued'",
						[scheduleId],
					);
					enqueuedAny = true;
				}
			} catch (cause) {
				const code =
					cause instanceof DraftError ? cause.code : "EXECUTOR_FAILED";
				await this.db.query(
					"UPDATE dc_admin.post_schedules SET status='failed',error=$3,updated_at=now() WHERE id=$1 AND owner_id=$2 AND status='scheduled'",
					[scheduleId, owner, code],
				);
			}
		}
		if (enqueuedAny) this.kick();
	}
	async retry(owner: number, id: string) {
		const job = await this.get(owner, id);
		if (job.status !== "failed") throw new DraftError(409, "JOB_STATE");
		if (this.target(job.target.id).fingerprint !== job.target.fingerprint)
			throw new DraftError(409, "TARGET_CHANGED");
		await this.db.query(
			"UPDATE dc_admin.jobs SET status='queued',error=NULL,updated_at=now() WHERE id=$1 AND owner_id=$2 AND status='failed'",
			[id, owner],
		);
		this.kick();
		return this.get(owner, id);
	}
	private async update(
		job: Job,
		stage: string,
		message: string,
		effects = job.effects,
	) {
		const result = await this.db.query(
			"UPDATE dc_admin.jobs SET stage=$1,effects=$2::jsonb,updated_at=now() WHERE id=$3 AND status='running' AND attempt=$4 RETURNING id",
			[stage, JSON.stringify(effects), job.id, job.attempt],
		);
		if (!result.rows.length) throw new DraftError(409, "JOB_STATE");
		job.stage = stage;
		job.effects = effects;
		await this.db.query(
			"INSERT INTO dc_admin.job_logs(job_id,stage,message) SELECT $1,$2,$3 WHERE (SELECT count(*) FROM dc_admin.job_logs WHERE job_id=$1)<200",
			[job.id, stage, message],
		);
	}
	// One host / shared private state root. Never use expiry alone to steal a live worker's lock.
	kick() {
		if (!this.worker)
			this.worker = this.drain()
				.catch((cause) => {
					this.lastExecutionError = reportExecutorError("jobs", "drain", cause);
				})
				.finally(() => {
					this.worker = null;
				});
	}
	async idle() {
		await this.scheduling;
		await this.worker;
	}
	private async lock() {
		await mkdir(this.config.stateRoot, { recursive: true });
		return acquireExecutorLock(
			join(this.config.stateRoot, "worker.lock"),
			"EXECUTOR_BUSY",
		);
	}
	private async drain() {
		const unlock = await this.lock();
		try {
			// Lock acquisition proves the prior worker is gone; containers are reconciled per job.
			await this.db.query(
				"UPDATE dc_admin.jobs SET status='queued' WHERE status='running'",
			);
			for (;;) {
				const row = (
					await this.db.query(
						`UPDATE dc_admin.jobs SET status='running',attempt=attempt+1,updated_at=now() WHERE id=(SELECT id FROM dc_admin.jobs WHERE status='queued' ORDER BY created_at LIMIT 1) AND status='queued' RETURNING to_jsonb(jobs) AS document`,
					)
				).rows[0];
				if (!row) break;
				const job = this.decode(row);
				try {
					await this.execute(job);
					await this.db.query(
						"UPDATE dc_admin.jobs SET status='succeeded',error=NULL,updated_at=now() WHERE id=$1 AND status='running' AND attempt=$2",
						[job.id, job.attempt],
					);
				} catch (cause) {
					this.lastExecutionError = reportExecutorError(
						"jobs",
						job.stage,
						cause,
						job.id,
					);
					const code =
						cause instanceof DraftError ? cause.code : "EXECUTOR_FAILED";
					await this.update(job, job.stage, `执行停止：${code}`);
					await this.db.query(
						"UPDATE dc_admin.jobs SET status='failed',error=$1,updated_at=now() WHERE id=$2 AND status='running' AND attempt=$3",
						[code, job.id, job.attempt],
					);
					if (job.studioMeta && this.studio) await this.studio.failed(job, code);
				}
			}
			await this.studio?.maintenance();
		} finally {
			await unlock();
		}
	}
	private async execute(job: Job) {
		const configured = this.target(job.target.id);
		if (configured.fingerprint !== job.target.fingerprint)
			throw new DraftError(409, "TARGET_CHANGED");
		if (job.studioMeta) {
			if (!this.studio) throw new DraftError(503, "STUDIO_PUBLISH_NOT_CONFIGURED");
			return this.studio.execute(job, (stage, message) => this.update(job, stage, message));
		}
		const withdraw = job.kind === "withdraw";
		if (withdraw && job.snapshot.kind !== "posts")
			throw new DraftError(422, "PUBLISH_INVALID");
		await this.builder.stop(job.id);
		const directory = this.directory(job.id);
		const executor = this.executor(job.target);
		const effects = job.effects;
		const base = effects.base as string;
		const metadata = withdraw ? null : validateSnapshot(job.snapshot);
		// Recheck immutable snapshots queued before the private media policy changed.
		if (
			job.kind === "publish" &&
			job.snapshot.kind === "posts" &&
			(metadata?.values.draft === true ||
				(job.mediaPlan?.dependencies.length &&
					needsPrivateMedia(job.snapshot.source)))
		)
			throw new DraftError(422, "MEDIA_PRIVATE_DRAFT");
		const draft =
			!withdraw && job.mediaPlan
				? { ...job.snapshot, source: job.mediaPlan.source }
				: job.snapshot;
		if (!withdraw && job.mediaPlan?.dependencies.length) {
			if (!this.media) throw new DraftError(503, "MEDIA_NOT_CONFIGURED");
			await this.update(
				job,
				"media",
				"正在核对固定媒体依赖；正式发布将交付公开副本",
			);
			const owner = Number(
				(
					await this.db.query(
						"SELECT owner_id FROM dc_admin.jobs WHERE id=$1",
						[job.id],
					)
				).rows[0].owner_id,
			);
			await this.media.ensure(owner, job.mediaPlan, job.kind === "publish");
		}
		if (!effects.commit) {
			if ((await executor.remoteHead()) !== base)
				throw new DraftError(409, "REMOTE_CONFLICT");
			if ((await this.drafts.sourceState(job.snapshot)).changed)
				throw new DraftError(409, "SOURCE_CONFLICT");
			await this.update(
				job,
				"candidate",
				withdraw
					? "正在形成撤回公开文章的候选提交"
					: "正在形成仅含目标内容的候选提交",
			);
			// Interrupted preparation is preserved for inspection and never mixed into another attempt.
			try {
				await lstat(directory);
				await rename(directory, `${directory}.interrupted-${job.attempt}`);
			} catch (cause) {
				if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
			}
			let distribution: string | undefined;
			if (job.kind === "publish" && this.media) {
				const owner = Number(
					(
						await this.db.query(
							"SELECT owner_id FROM dc_admin.jobs WHERE id=$1",
							[job.id],
						)
					).rows[0].owner_id,
				);
				distribution = `${JSON.stringify(await this.media.distribution(owner, hash(JSON.stringify([base, job.snapshot.id, job.revision, draft.source]))), null, 2)}\n`;
				effects.distributionHash = hash(distribution);
			}
			const candidate = await executor.prepare(
				directory,
				draft,
				base,
				job.target,
				job.kind === "preview",
				distribution,
				withdraw,
			);
			effects.commit = candidate.commit;
			await this.update(job, "candidate", "候选提交已形成", effects);
		}
		if (
			job.kind === "preview" &&
			job.mediaPlan?.dependencies.length &&
			this.media
		) {
			const owner = Number(
				(
					await this.db.query(
						"SELECT owner_id FROM dc_admin.jobs WHERE id=$1",
						[job.id],
					)
				).rows[0].owner_id,
			);
			await this.media.ensure(
				owner,
				job.mediaPlan,
				false,
				join(directory, "input/public"),
			);
		}
		if (!effects.built) {
			if (job.kind === "publish" || withdraw)
				await executor.verifyCandidate(
					directory,
					effects.commit as string,
					base,
					draft,
					effects.distributionHash,
					withdraw,
				);
			if (!withdraw)
				await validateMedia(
					draft,
					join(directory, "input"),
					this.config.mediaOrigins,
					job.kind === "publish"
						? job.mediaPlan?.dependencies.map((d) => d.url)
						: [],
				);
			await this.update(job, "build", `开始 ${this.builder.mode} 构建`);
			// Failed/interrupted outputs are never reused as completed artifacts.
			try {
				await lstat(join(directory, "artifact"));
				await rename(
					join(directory, "artifact"),
					join(directory, `artifact.interrupted-${job.attempt}`),
				);
			} catch (cause) {
				if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
			}
			await this.builder.build(
				directory,
				job.id,
				draft,
				job.kind === "preview",
			);
			if (
				job.kind === "preview" &&
				job.mediaPlan?.dependencies.length &&
				this.media
			) {
				const owner = Number(
					(
						await this.db.query(
							"SELECT owner_id FROM dc_admin.jobs WHERE id=$1",
							[job.id],
						)
					).rows[0].owner_id,
				);
				await this.media.ensure(
					owner,
					job.mediaPlan,
					false,
					join(directory, "artifact"),
				);
			}
			const packaged = await packageArtifact(directory);
			effects.built = true;
			effects.digest = packaged.digest;
			effects.release = packaged.release;
			await this.update(job, "build", "构建与产物校验完成", effects);
		}
		const packaged = await readPackage(directory);
		if (
			packaged.digest !== effects.digest ||
			packaged.release !== effects.release
		)
			throw new DraftError(409, "ARTIFACT_INVALID");
		if (job.kind === "preview") {
			await this.update(job, "preview", "受保护静态排版预览就绪");
			return;
		}
		await executor.verifyCandidate(
			directory,
			effects.commit as string,
			base,
			draft,
			effects.distributionHash,
			withdraw,
		);
		if (!withdraw && job.mediaPlan?.dependencies.length && this.media) {
			const owner = Number(
				(
					await this.db.query(
						"SELECT owner_id FROM dc_admin.jobs WHERE id=$1",
						[job.id],
					)
				).rows[0].owner_id,
			);
			await this.media.ensure(owner, job.mediaPlan, true);
		}
		// Reconcile uncertain push outcomes before retrying any external effect.
		const remote = await executor.remoteHead();
		if (remote === effects.commit) {
			effects.pushed = true;
			await this.update(job, "push", "远端已包含本任务提交", effects);
		} else if (effects.pushed || remote !== base)
			throw new DraftError(409, "REMOTE_CONFLICT");
		if (!effects.pushed) {
			if ((await this.drafts.sourceState(job.snapshot)).changed)
				throw new DraftError(409, "SOURCE_CONFLICT");
			await this.update(
				job,
				"push",
				job.target.pages
					? "准备同步 Git；master 推送会触发既有 Pages 工作流"
					: "准备同步配置的 Git 远端",
			);
			await executor.push(directory, effects.commit as string, base);
			effects.pushed = true;
			await this.update(job, "push", "Git 推送完成", effects);
		}
		if (!job.target.deploy) {
			await this.update(job, "complete", "Git 同步完成；此目标不安装 release");
			return;
		}
		const releases = this.releases.get(job.target.id);
		if (!releases) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
		const current = await releases.current();
		if (current === effects.release) {
			await releases.list();
			effects.installed = true;
			await this.update(
				job,
				"complete",
				"已核对 current 与本任务 release",
				effects,
			);
			return;
		}
		if (effects.installed) throw new DraftError(409, "RELEASE_CONFLICT");
		if (effects.previous === undefined) effects.previous = current;
		if (current !== effects.previous)
			throw new DraftError(409, "RELEASE_CONFLICT");
		await this.update(
			job,
			"install",
			"Git 已推送，准备安装腾讯格式 release",
			effects,
		);
		await releases.install(packaged, effects.previous);
		effects.installed = true;
		await this.update(job, "complete", "release 安装完成", effects);
	}
	async releaseList(targetId: string) {
		const target = this.target(targetId);
		const driver = this.releases.get(target.id);
		if (!driver) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
		return driver.list();
	}
	async rollback(owner: number, input: Record<string, unknown>) {
		const target = this.target(input.targetId);
		if (
			input.confirm !== target.fingerprint ||
			typeof input.releaseId !== "string" ||
			!(input.expected === null || typeof input.expected === "string")
		)
			throw new DraftError(400, "PUBLISH_CONFIRM");
		const driver = this.releases.get(target.id);
		if (!driver) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
		const unlock = await this.lock();
		try {
			await driver.rollback(input.releaseId, input.expected);
			await this.db.query(
				"INSERT INTO dc_admin.audit(actor_id,action,result) VALUES($1,'release.rollback','success')",
				[owner],
			);
			return driver.list();
		} finally {
			await unlock();
		}
	}
}
