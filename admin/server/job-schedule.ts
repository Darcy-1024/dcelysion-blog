import type { Draft } from "../shared/contracts.js";
import { inspect, needsPrivateMedia } from "../shared/editor.js";
import type { Job, PostSchedule, PublishTarget } from "../shared/publishing.js";
import type { BuildDriver } from "./build.js";
import type { CandidateExecutor } from "./candidate.js";
import {
	DraftError,
	type DraftService,
	hash,
	type Queryable,
	uuid,
} from "./drafts.js";
import { withPublicationBase } from "./job-recovery.js";
import { type MediaService, mediaPlanDigest } from "./media.js";
import { validateSnapshot } from "./publish-validation.js";

export function decodeSchedule(row: Record<string, unknown>): PostSchedule {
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

export class JobSchedules {
	constructor(
		private db: Queryable,
		private drafts: DraftService,
		private media: MediaService | null,
		private buildMode: () => BuildDriver["mode"],
		private target: (id: unknown) => PublishTarget,
		private executor: (target: PublishTarget) => CandidateExecutor,
	) {}
	async getSchedule(owner: number, id: string): Promise<PostSchedule> {
		const row = (
			await this.db.query(
				"SELECT to_jsonb(post_schedules) AS document FROM dc_admin.post_schedules WHERE id=$1 AND owner_id=$2",
				[uuid(id), owner],
			)
		).rows[0];
		if (!row) throw new DraftError(404, "NOT_FOUND");
		return decodeSchedule(row);
	}
	async listSchedules(
		owner: number,
		draftId?: string,
	): Promise<PostSchedule[]> {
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
		return rows.map((row) => decodeSchedule(row));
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
		const draft = await withPublicationBase(
			this.drafts,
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
			if (input.mediaConfirm !== mediaPlanDigest(publicPlan))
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
		if (result.rows[0]) return decodeSchedule(result.rows[0]);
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
	async enqueueDueSchedules(now: Date) {
		const rows = (
			await this.db.query(
				"SELECT to_jsonb(post_schedules) AS document FROM dc_admin.post_schedules WHERE status='scheduled' AND scheduled_at<=$1 ORDER BY scheduled_at,created_at LIMIT 20",
				[now.toISOString()],
			)
		).rows;
		if (!rows.length) return false;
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
				const resolved = await withPublicationBase(
					this.drafts,
					currentDraft,
					target,
				);
				const executor = this.executor(target);
				const base = await executor.remoteHead();
				await executor.checkSource(resolved, base);
				const currentPlan = await this.media?.plan(owner, currentDraft.source);
				if (currentDraft.source.includes("/__managed-media/") && !this.media)
					throw new DraftError(503, "MEDIA_NOT_CONFIGURED");
				if (
					currentPlan?.dependencies.length ||
					savedMediaPlan?.dependencies.length
				) {
					if (
						!currentPlan ||
						!savedMediaPlan ||
						mediaPlanDigest(currentPlan) !== mediaPlanDigest(savedMediaPlan)
					)
						throw new DraftError(409, "MEDIA_CONFIRM_CHANGED");
					if (needsPrivateMedia(currentDraft.source))
						throw new DraftError(422, "MEDIA_PRIVATE_DRAFT");
				}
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
				// Hold both row locks through job creation and association in one transaction.
				const created = await this.db.query(
					`WITH current_draft AS (
      SELECT id FROM dc_admin.drafts
      WHERE id=$4 AND owner_id=$2 AND revision=$5
      FOR NO KEY UPDATE
     ), claimed AS (
      SELECT schedule.id FROM dc_admin.post_schedules AS schedule
      JOIN current_draft ON current_draft.id=schedule.draft_id
      WHERE schedule.id=$1 AND schedule.owner_id=$2 AND schedule.revision=$5 AND schedule.status='scheduled'
      FOR UPDATE OF schedule
     ), created AS (
      INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,effects,media_plan)
      SELECT id,$2,$3,$4,$5,$6::jsonb,$7::jsonb,'publish',$8::jsonb,$9::jsonb
      FROM claimed
      RETURNING id
     )
     UPDATE dc_admin.post_schedules AS schedule
     SET status='enqueued',job_id=created.id,error=NULL,updated_at=now()
     FROM created WHERE schedule.id=created.id
     RETURNING schedule.id`,
					[
						scheduleId,
						owner,
						requestHash,
						draftId,
						revision,
						JSON.stringify(resolved),
						JSON.stringify(target),
						JSON.stringify({ base, buildMode: this.buildMode() }),
						mediaPlan ? JSON.stringify(mediaPlan) : null,
					],
				);
				if (!created.rows.length)
					throw new DraftError(409, "REVISION_CONFLICT");
				enqueuedAny = true;
			} catch (cause) {
				const code =
					cause instanceof DraftError ? cause.code : "EXECUTOR_FAILED";
				await this.db.query(
					"UPDATE dc_admin.post_schedules SET status='failed',error=$3,updated_at=now() WHERE id=$1 AND owner_id=$2 AND status='scheduled'",
					[scheduleId, owner, code],
				);
			}
		}
		return enqueuedAny;
	}
}
