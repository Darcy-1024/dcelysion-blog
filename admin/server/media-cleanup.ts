import type { Media } from "../shared/media.js";
import type { CandidateExecutor } from "./candidate.js";
import { DraftError, type Queryable } from "./drafts.js";
import type { MediaService } from "./media.js";
import { distributionPath } from "./media-distribution.js";

export type PoolLike = Queryable & {
	connect?: () => Promise<Queryable & { release: () => void }>;
};
export async function withTransaction<T>(pool: PoolLike, run: (client: Queryable) => Promise<T>): Promise<T> {
	const client = pool.connect ? await pool.connect() : pool;
	try {
		await client.query("BEGIN");
		const result = await run(client);
		await client.query("COMMIT");
		return result;
	} catch (cause) {
		await client.query("ROLLBACK").catch(() => {});
		throw cause;
	} finally {
		if ("release" in client && typeof client.release === "function") client.release();
	}
}

export type CleanupScope = "private_original" | "public_variant";
type CleanupRow = {
	id: string;
	media_id: string;
	owner_id: number;
	scope: CleanupScope;
	object_key: string;
	sha256: string;
	size: string | number;
	bucket: string;
	aliases: string[];
	eligible_after: string | null;
	status: string;
};

export class MediaCleanup {
	constructor(private pool: PoolLike, private media: MediaService,
		private executor: () => CandidateExecutor, readonly retentionMs: number | null = null) {}

	async list(owner: number) {
		return (await this.pool.query(
			`SELECT q.* FROM dc_admin.media_cleanup_queue q JOIN dc_admin.media m ON m.id=q.media_id
			 WHERE m.owner_id=$1 ORDER BY q.updated_at DESC,q.id DESC LIMIT 200`, [owner])).rows;
	}
	private tokens(media: Media, aliases: string[]) {
		return [...new Set([media.id, media.original.key, media.preview?.key,
			media.dynamicVariants?.hd.key, media.dynamicVariants?.thumb.key, ...aliases]
			.filter((value): value is string => !!value))];
	}
	private async referenceReason(db: Queryable, media: Media, scope: CleanupScope, aliases: string[]) {
		const tokens = this.tokens(media, aliases);
		// Index plus direct scans cover existing documents written before the
		// revision triggers and references using URLs/aliases rather than markers.
		if (scope === "private_original") {
			// A verified live public dynamic relies on its archived AVIF variants,
			// not the raw upload original. Any non-dynamic draft (e.g. article),
			// private/unpublished/dirty/pending/archived/trash dynamic, or active job
			// still requires retaining the original.
			const refs = await db.query(
				`SELECT r.kind FROM dc_admin.media_refs r WHERE r.media_id=$1 AND (
				 (r.kind='job' AND EXISTS (SELECT 1 FROM dc_admin.jobs j
				   WHERE j.id::text=r.ref_id AND j.status IN ('queued','running','failed')))
				 OR (r.kind='draft' AND EXISTS (SELECT 1 FROM dc_admin.drafts d
				   LEFT JOIN dc_admin.dynamic_records dr ON dr.draft_id=d.id
				   WHERE d.id::text=r.ref_id AND (d.kind<>'dynamic' OR dr.draft_id IS NULL
				     OR dr.visibility<>'public' OR dr.management_state<>'normal'
				     OR dr.publish_state<>'live' OR dr.edit_state<>'clean' OR dr.pending_snapshot IS NOT NULL)))
				 OR (r.kind='draft_revision' AND EXISTS (SELECT 1 FROM dc_admin.drafts d
				   LEFT JOIN dc_admin.dynamic_records dr ON dr.draft_id=d.id
				   WHERE d.id::text=split_part(r.ref_id,':',1) AND (d.kind<>'dynamic' OR dr.draft_id IS NULL
				     OR dr.visibility<>'public' OR dr.management_state<>'normal'
				     OR dr.publish_state<>'live' OR dr.edit_state<>'clean' OR dr.pending_snapshot IS NOT NULL)))
				 OR (r.kind IN ('dynamic_active','dynamic_pending','dynamic_verified') AND EXISTS (
				   SELECT 1 FROM dc_admin.dynamic_records dr WHERE dr.draft_id::text=r.ref_id
				   AND (dr.visibility<>'public' OR dr.management_state<>'normal'
				     OR dr.publish_state<>'live' OR dr.edit_state<>'clean' OR dr.pending_snapshot IS NOT NULL)))
				 OR (r.kind='dynamic_revision' AND EXISTS (
				   SELECT 1 FROM dc_admin.dynamic_records dr WHERE dr.draft_id::text=split_part(r.ref_id,':',1)
				   AND (dr.visibility<>'public' OR dr.management_state<>'normal'
				     OR dr.publish_state<>'live' OR dr.edit_state<>'clean' OR dr.pending_snapshot IS NOT NULL)))
				) LIMIT 1`, [media.id]);
			if (refs.rows.length) return "REFERENCE_" + String(refs.rows[0].kind).toUpperCase();
			const direct = await db.query(
				`SELECT kind FROM (
				 SELECT 'draft' AS kind,d.source AS body FROM dc_admin.drafts d
				   LEFT JOIN dc_admin.dynamic_records dr ON dr.draft_id=d.id
				   WHERE d.kind<>'dynamic' OR dr.draft_id IS NULL
				     OR dr.visibility<>'public' OR dr.management_state<>'normal'
				     OR dr.publish_state<>'live' OR dr.edit_state<>'clean' OR dr.pending_snapshot IS NOT NULL
				 UNION ALL SELECT 'draft_revision',s.result::text FROM dc_admin.draft_saves s
				   JOIN dc_admin.drafts d ON d.id=s.draft_id
				   LEFT JOIN dc_admin.dynamic_records dr ON dr.draft_id=d.id
				   WHERE d.kind<>'dynamic' OR dr.draft_id IS NULL
				     OR dr.visibility<>'public' OR dr.management_state<>'normal'
				     OR dr.publish_state<>'live' OR dr.edit_state<>'clean' OR dr.pending_snapshot IS NOT NULL
				 UNION ALL SELECT 'dynamic_active',to_jsonb(r)::text FROM dc_admin.dynamic_records r
				   WHERE r.visibility<>'public' OR r.management_state<>'normal'
				     OR r.publish_state<>'live' OR r.edit_state<>'clean' OR r.pending_snapshot IS NOT NULL
				 UNION ALL SELECT 'dynamic_revision',m.record_snapshot::text FROM dc_admin.dynamic_revision_meta m
				   JOIN dc_admin.dynamic_records r ON r.draft_id=m.draft_id
				   WHERE r.visibility<>'public' OR r.management_state<>'normal'
				     OR r.publish_state<>'live' OR r.edit_state<>'clean' OR r.pending_snapshot IS NOT NULL
				 UNION ALL SELECT 'job',to_jsonb(j)::text FROM dc_admin.jobs j WHERE status IN ('queued','running','failed')
				) documents WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) token
				 WHERE strpos(lower(documents.body),lower(token))>0) LIMIT 1`, [tokens]);
			if (direct.rows.length) return "REFERENCE_" + String(direct.rows[0].kind).toUpperCase();
		} else {
			const refs = await db.query(
				`SELECT kind FROM dc_admin.media_refs r WHERE r.media_id=$1 AND (
				 r.kind<>'job' OR EXISTS (SELECT 1 FROM dc_admin.jobs j
				 WHERE j.id::text=r.ref_id AND j.status IN ('queued','running','failed'))) LIMIT 1`, [media.id]);
			if (refs.rows.length) return "REFERENCE_" + String(refs.rows[0].kind).toUpperCase();
			const direct = await db.query(
				`SELECT kind FROM (
				 SELECT 'draft' AS kind,source AS body FROM dc_admin.drafts
				 UNION ALL SELECT 'draft_revision',result::text FROM dc_admin.draft_saves
				 UNION ALL SELECT 'dynamic_active',to_jsonb(r)::text FROM dc_admin.dynamic_records r
				 UNION ALL SELECT 'dynamic_revision',record_snapshot::text FROM dc_admin.dynamic_revision_meta
				 UNION ALL SELECT 'job',to_jsonb(j)::text FROM dc_admin.jobs j WHERE status IN ('queued','running','failed')
				) documents WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) token
				 WHERE strpos(lower(documents.body),lower(token))>0) LIMIT 1`, [tokens]);
			if (direct.rows.length) return "REFERENCE_" + String(direct.rows[0].kind).toUpperCase();
		}
		const executor = this.executor();
		const head = await executor.remoteHead();
		// A public dynamic's Git content depends on AVIF derivatives, not its
		// raw upload. For original cleanup scan the exact original identity.
		const publicTokens = scope === "private_original" ? [media.original.key] : tokens;
		if (await executor.referencesAt(head, publicTokens)) return "REFERENCE_GIT";
		const manifest = await executor.read(executor.repository, head, distributionPath);
		if (manifest && publicTokens.some((token) => manifest.includes(token)))
			return "REFERENCE_DISTRIBUTION";
		if (await executor.remoteHead() !== head) return "GIT_CHANGED";
		return null;
	}
	async enqueue(owner: number, ids: string[], scope: CleanupScope, aliases: Record<string,string[]> = {}) {
		for (const id of new Set(ids)) {
			const media = await this.media.get(owner, id);
			if (media.purpose !== "dynamic") continue;
			let reason: string | null;
			try { reason = await this.referenceReason(this.pool, media, scope, aliases[id] || []); }
			catch { reason = "REFERENCE_SCAN_FAILED"; }
			if (this.retentionMs === null) reason = "RETENTION_NOT_CONFIGURED";
			for (const {object, bucket} of this.media.cleanupCopies(media, scope)) {
				await this.pool.query(
					`INSERT INTO dc_admin.media_cleanup_queue(media_id,scope,object_key,sha256,size,bucket,reason,aliases,status,block_reason,eligible_after,last_checked_at)
					 VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,now())
					 ON CONFLICT(media_id,scope,bucket,object_key,sha256,size) DO NOTHING`, [
						id,scope,object.key,object.sha256,object.size,bucket,
						scope === "private_original" ? "LIVE_VERIFIED" : "WITHDRAWN_VERIFIED",
						JSON.stringify(aliases[id] || []),reason ? "blocked" : "pending",reason,
						reason ? null : new Date(Date.now() + this.retentionMs!),
					]);
			}
		}
	}
	async tick(now = new Date()) {
		const candidates = (await this.pool.query(
			`SELECT q.id FROM dc_admin.media_cleanup_queue q WHERE status IN ('pending','blocked')
			 AND (eligible_after IS NULL OR eligible_after<=$1)
			 AND (last_checked_at IS NULL OR last_checked_at<$1::timestamptz-interval '1 minute')
			 ORDER BY last_checked_at NULLS FIRST,id LIMIT 20`, [now])).rows;
		for (const candidate of candidates) {
			await this.media.withCleanupLock(async () => {
			try {
				await withTransaction(this.pool, async (client) => {
					// Prevent references from being inserted between the final scan and
					// the object deletion. This runs under the publication worker lock.
					await client.query("LOCK TABLE dc_admin.drafts,dc_admin.draft_saves,dc_admin.dynamic_records,dc_admin.dynamic_revision_meta,dc_admin.jobs,dc_admin.media,dc_admin.media_refs IN SHARE ROW EXCLUSIVE MODE");
					const row = (await client.query(
						`SELECT q.*,m.owner_id,m.document FROM dc_admin.media_cleanup_queue q JOIN dc_admin.media m ON m.id=q.media_id
						 WHERE q.id=$1 AND q.status IN ('pending','blocked') FOR UPDATE OF q SKIP LOCKED`,
						[candidate.id])).rows[0] as (CleanupRow & {document: Media}) | undefined;
					if (!row) return;
					let reason: string | null = null;
					try {
						reason = this.retentionMs === null ? "RETENTION_NOT_CONFIGURED" :
							await this.referenceReason(client, row.document, row.scope, row.aliases);
						const copy = this.media.cleanupCopies(row.document, row.scope).find(({object,bucket}) =>
							object.key === row.object_key && object.sha256 === row.sha256 &&
							object.size === Number(row.size) && bucket === row.bucket);
						if (!copy || row.document.id !== row.media_id || row.bucket === "unconfigured")
							reason ||= "OBJECT_IDENTITY_UNKNOWN";
					} catch { reason = "REFERENCE_SCAN_FAILED"; }
					let status = reason ? "blocked" : "pending";
					let eligible = reason ? null : row.eligible_after ? new Date(row.eligible_after) :
						new Date(now.getTime() + this.retentionMs!);
					if (!reason && eligible && eligible <= now) {
						try {
							await this.media.removeCleanupCopy(Number(row.owner_id),row.media_id,row.scope,
								row.object_key,row.sha256,Number(row.size),row.bucket);
							status = "completed";
						} catch (cause) {
							status = "blocked";
							reason = cause instanceof DraftError ? cause.code : "OBJECT_DELETE_UNCONFIRMED";
							eligible = null;
						}
					}
					await client.query(
						"UPDATE dc_admin.media_cleanup_queue SET status=$2,block_reason=$3,eligible_after=$4,last_checked_at=$5,updated_at=now() WHERE id=$1",
						[row.id,status,reason,eligible,now]);
				});
			} catch {
				await this.pool.query("UPDATE dc_admin.media_cleanup_queue SET status='blocked',block_reason='REFERENCE_SCAN_FAILED',eligible_after=NULL,last_checked_at=$2,updated_at=now() WHERE id=$1 AND status IN ('pending','blocked')",[candidate.id,now]);
			}
			});
		}
	}
}
