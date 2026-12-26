import { randomUUID } from "node:crypto";
import { lstat, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import type { Draft } from "../shared/contracts.js";
import { studioMediaIds as ids, type StudioPendingSnapshot, type StudioSourceReceipt } from "../shared/dynamic-studio.js";
import type { Job, StudioJobMeta, StudioJobSummary } from "../shared/publishing.js";
import { parsePublicMediaManifest, type MediaDistribution, type PublicMedia } from "../../src/utils/media-contract.js";
import { contentPath, type CandidateExecutor } from "./candidate.js";
import { DraftError, hash, type DraftService, type Queryable, uuid } from "./drafts.js";
import { assertSharedVersion, verifyDynamic, type DynamicVerificationInput, type DynamicVerifier } from "./dynamic-verify.js";
import { command, safeFile } from "./executor.js";
import type { JobService } from "./jobs.js";
import { MediaCleanup, type PoolLike, withTransaction } from "./media-cleanup.js";
import { distributionPath } from "./media-distribution.js";
import type { MediaService } from "./media.js";
import { validateMedia, validateSnapshot } from "./publish-validation.js";

type SharedArtifact = Pick<DynamicVerificationInput, "version" | "index" | "detail">;
export type SharedArtifactDriver = (job: Job, directory: string, executor: CandidateExecutor) => Promise<SharedArtifact>;
async function optionalFile(root: string, name: string) {
	try { return await readFile(await safeFile(root, name), "utf8"); }
	catch (cause) {
		if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw cause;
	}
}
// The production platforms are already configured to deploy the same public
// Release on master push. Run the canonical downloader in an isolated candidate
// checkout to independently verify its archive and manifest before acceptance.
async function sharedArtifact(job: Job, directory: string, executor: CandidateExecutor): Promise<SharedArtifact> {
	const sha = job.effects.commit!;
	if (!/^[a-f0-9]{40}$/u.test(sha)) throw new DraftError(409, "GIT_BASE");
	const root = join(directory, "git");
	await command("git", ["update-ref", "--no-deref", "HEAD", sha], root);
	try {
		await command("node", [join(executor.repository, "scripts", "download-blog-release.mjs"), "cloudflare"], root, undefined, 15 * 60_000);
	} catch { throw new DraftError(503, "SHARED_RELEASE_DOWNLOAD_FAILED"); }
	const dist = join(root, "dist");
	const version = assertSharedVersion(JSON.parse(await readFile(await safeFile(dist, "__route/version.json"), "utf8")), sha);
	const index = JSON.parse(await readFile(await safeFile(dist, "api/dynamic.json"), "utf8"));
	const slug = job.studioMeta!.snapshot.slug;
	const detail = await optionalFile(dist, `dynamic/${slug}/index.html`);
	return {version,index,detail};
}

type Stage = (stage: string, message: string) => Promise<void>;
function entryTokens(entry: PublicMedia) {
	return [entry.id,entry.key,entry.defaultUrl,...Object.values(entry.sources),...(entry.aliases || []).map((alias) => alias.url)];
}
const success = (receipt: StudioSourceReceipt, withdraw: boolean) => receipt.state === (withdraw ? "removed" : "synced");

export class DynamicPublishCoordinator {
	readonly cleanup: MediaCleanup | null;
	private ticking: Promise<void> | null = null;
	constructor(private pool: PoolLike, private drafts: DraftService, private jobs: JobService,
		private media: MediaService | null, private artifact: SharedArtifactDriver = sharedArtifact,
		private verifier: DynamicVerifier = verifyDynamic, retentionMs: number | null = null) {
		this.cleanup = media ? new MediaCleanup(pool,media,() => jobs.executor(jobs.studioTarget()),retentionMs) : null;
		jobs.studio = this;
	}
	target() { return this.jobs.studioTarget(); }
	async idle() { await this.ticking; }
	kick() { this.jobs.kick(); }
	seed(owner: number,draft: Draft,pending: StudioPendingSnapshot) {
		const meta: StudioJobMeta = {ownerId:owner,requestId:pending.requestId!,snapshot:pending};
		return {
			requestHash: hash(JSON.stringify(meta)),
			snapshot: {...draft, revision:pending.rev,source:pending.markdown},
			target: this.target(),
			meta,
		};
	}
	async list(owner: number): Promise<StudioJobSummary[]> {
		const result = await this.pool.query(
			`SELECT id, draft_id AS "draftId", revision, kind, status, stage, error,
			 created_at AS "createdAt", updated_at AS "updatedAt",
			 coalesce(nullif(left(studio_meta #>> '{snapshot,content}',26),''),studio_meta #>> '{snapshot,slug}',left(draft_id::text,8)) AS title,
			 coalesce(jsonb_array_length(studio_meta #> '{snapshot,media}'),0)>0 AS "hasMedia",
			 jsonb_strip_nulls(jsonb_build_object(
			   'commit',effects->'commit','pushed',effects->'pushed','verifiedCommit',effects->'verifiedCommit',
			   'sharedVersion',effects->'sharedVersion','sourceReceipts',effects->'sourceReceipts')) AS effects
			 FROM dc_admin.jobs WHERE owner_id=$1 AND studio_meta IS NOT NULL
			 ORDER BY created_at DESC, id DESC LIMIT 100`, [owner],
		);
		return result.rows as StudioJobSummary[];
	}
	async retry(owner: number, id: string) {
		const job = await this.jobs.get(owner,id);
		if (!job.studioMeta) throw new DraftError(404,"NOT_FOUND");
		await this.assertIntent(this.pool,job);
		return this.jobs.retry(owner,id);
	}
	async request(owner: number, requestId: string, draftId: string, kind: "publish" | "withdraw", revision?: number) {
		const row = (await this.pool.query(
			`SELECT draft_id,kind,revision FROM dc_admin.dynamic_publish_requests WHERE owner_id=$1 AND request_id=$2
			 UNION ALL SELECT draft_id,kind,revision FROM dc_admin.jobs WHERE owner_id=$1 AND studio_meta->>'requestId'=$2::text LIMIT 1`,
			[owner,uuid(requestId)])).rows[0];
		if (!row) return false;
		if (row.draft_id !== draftId || row.kind !== kind || (revision !== undefined && Number(row.revision) !== revision))
			throw new DraftError(409,"REQUEST_REUSE");
		return true;
	}
	async verify(owner: number, id: string) {
		const row = (await this.pool.query(
			"SELECT id FROM dc_admin.jobs WHERE owner_id=$1 AND draft_id=$2 AND studio_meta IS NOT NULL ORDER BY created_at DESC LIMIT 1",
			[owner,uuid(id)])).rows[0];
		if (!row) throw new DraftError(404,"NOT_FOUND");
		const job = await this.jobs.get(owner,String(row.id));
		if (job.status === "failed") return this.retry(owner,job.id);
		return job;
	}
	async tickScheduled(now = new Date()) {
		if (this.ticking) return this.ticking;
		this.ticking = this.enqueueDue(now).finally(() => {this.ticking = null;});
		return this.ticking;
	}
	private async enqueueDue(now: Date) {
		const target = this.target();
		await withTransaction(this.pool, async (client) => {
			const rows = (await client.query(
				`SELECT r.* FROM dc_admin.dynamic_records r JOIN dc_admin.drafts d ON d.id=r.draft_id AND d.owner_id=r.owner_id
				 WHERE r.pending_snapshot IS NOT NULL AND (
				  (r.publish_state='queued' AND r.visibility='public' AND r.management_state='normal'
				    AND (r.publish_plan='immediate' OR (r.publish_plan='scheduled' AND r.scheduled_at<=$1)))
				  OR (r.publish_state='withdrawing' AND r.pending_snapshot->>'withdraw'='true'))
				 AND NOT EXISTS(SELECT 1 FROM dc_admin.jobs j WHERE j.studio_meta->>'requestId'=r.pending_snapshot->>'requestId')
				 ORDER BY r.scheduled_at NULLS FIRST,r.updated_at LIMIT 40 FOR UPDATE OF d,r SKIP LOCKED`,[now])).rows;
			for (const row of rows) {
				const pending = row.pending_snapshot as StudioPendingSnapshot;
				// A phase-2 pending snapshot has no request ID. Assign it while
				// holding the record lock, and use the same ID for every retry.
				if (!pending.requestId) {
					pending.requestId = randomUUID();
					await client.query("UPDATE dc_admin.dynamic_records SET pending_snapshot=$2::jsonb,updated_at=now() WHERE draft_id=$1",
						[row.draft_id,JSON.stringify(pending)]);
				}
				const draft = await this.drafts.get(String(row.draft_id),Number(row.owner_id));
				const {meta,snapshot,requestHash} = this.seed(Number(row.owner_id),draft,pending);
				const kind = pending.withdraw ? "withdraw" : "publish";
				const inserted = await client.query(
					`INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,studio_meta)
					 VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9::jsonb) ON CONFLICT(id) DO NOTHING RETURNING id`,
					[meta.requestId,meta.ownerId,requestHash,draft.id,pending.rev,JSON.stringify(snapshot),JSON.stringify(target),kind,JSON.stringify(meta)]);
				if (!inserted.rows.length) throw new DraftError(409,"REQUEST_REUSE");
			}
		});
		this.jobs.kick();
	}
	private async assertIntent(db: Queryable, job: Job, lock = false) {
		const meta = job.studioMeta!;
		const row = (await db.query(
			`SELECT r.* FROM dc_admin.dynamic_records r WHERE draft_id=$1 AND owner_id=$2${lock ? " FOR UPDATE" : ""}`,
			[job.draftId,meta.ownerId])).rows[0];
		const current = row?.pending_snapshot as StudioPendingSnapshot | undefined;
		if (!row || current?.requestId !== meta.requestId || Number(row.pending_rev) !== job.revision ||
			!current || hash(JSON.stringify(current)) !== hash(JSON.stringify(meta.snapshot)) ||
			(job.kind === "withdraw" ? !current.withdraw || row.visibility !== "public" :
				current.withdraw || row.management_state !== "normal" || row.visibility !== "public"))
			throw new DraftError(409,"PUBLISH_INTENT_CANCELLED");
		return row;
	}
	private async state(job: Job, value: string, error: string | null = null) {
		const meta = job.studioMeta!;
		await this.pool.query(
			"UPDATE dc_admin.dynamic_records SET publish_state=$3,last_error=$4,updated_at=now() WHERE draft_id=$1 AND owner_id=$2 AND pending_snapshot->>'requestId'=$5",
			[job.draftId,meta.ownerId,value,error,meta.requestId]);
	}
	async failed(job: Job, code: string) {
		const meta = job.studioMeta!;
		const message = code + (job.effects.publicMediaStarted ? "；公开媒体副本可能已经可以访问" : "");
		// Preserve the per-source result when verification itself returned an
		// incomplete receipt. A superseded intent is never written back.
		await this.pool.query(
			`UPDATE dc_admin.dynamic_records SET publish_state=CASE
			 WHEN $3 LIKE 'DYNAMIC_VERIFICATION_INCOMPLETE%' THEN publish_state
			 WHEN $4='withdraw' THEN 'withdrawing' ELSE 'failed' END,
			 last_error=CASE WHEN last_error IS NOT NULL AND $3 LIKE 'DYNAMIC_VERIFICATION_INCOMPLETE%' THEN last_error ELSE $3 END,updated_at=now()
			 WHERE draft_id=$1 AND owner_id=$2 AND pending_snapshot->>'requestId'=$5`,
			[job.draftId,meta.ownerId,message,job.kind,meta.requestId]);
	}
	private async sourceBase(job: Job, executor: CandidateExecutor, base: string): Promise<Draft> {
		const draft = job.snapshot;
		const actual = await executor.read(executor.repository,base,contentPath(draft));
		const earlier = (await this.pool.query(
			`SELECT kind,effects,coalesce(media_plan->>'source',snapshot->>'source') AS source
			 FROM dc_admin.jobs WHERE draft_id=$1 AND owner_id=$2 AND id<>$3
			 AND target->>'fingerprint'=$4 AND effects->>'commit' IS NOT NULL
			 ORDER BY created_at DESC`,[job.draftId,job.studioMeta!.ownerId,job.id,job.target.fingerprint])).rows;
		for (const row of earlier) {
			const effects = (row.effects || {}) as { pushed?: boolean };
			if (row.kind === "withdraw" && (effects.pushed || actual === null)) {
				if (actual !== null) throw new DraftError(409,"SOURCE_CONFLICT");
				return {...draft,sourceId:null,remoteBase:undefined};
			}
			if (row.kind === "publish" && (effects.pushed || actual === row.source)) {
				if (actual !== row.source) throw new DraftError(409,"SOURCE_CONFLICT");
				return {...draft,remoteBase:String(row.source)};
			}
		}
		await executor.checkSource(draft,base);
		return draft;
	}
	private async distribution(job: Job, executor: CandidateExecutor, base: string, draft: Draft) {
		const raw = await executor.read(executor.repository,base,distributionPath);
		const old: MediaDistribution = raw ? parsePublicMediaManifest(JSON.parse(raw)) : {version:1,snapshot:base,entries:[]};
		// Preserve operator-owned manifest metadata and every unrelated entry.
		const source = raw ? JSON.parse(raw) as MediaDistribution : old;
		const snapshot = job.studioMeta!.snapshot;
		const mediaIds = ids(snapshot);
		const included = new Set(job.mediaPlan?.dependencies.map((dep) => dep.id) || []);
		const removed = new Set(mediaIds);
		const previous = await executor.read(executor.repository,base,contentPath(draft));
		for (const item of old.entries) {
			if (item.purpose === "dynamic" && previous && entryTokens(item).some((token) => previous.includes(token)))
				removed.add(item.id);
		}
		for (const id of removed) {
			if (included.has(id)) continue;
			const entries = old.entries.filter((item) => item.id === id);
			if (!entries.length) continue;
			const tokens = entries.flatMap(entryTokens);
			if (!(await executor.referencesAt(base,tokens,contentPath(draft)))) {
				old.entries = old.entries.filter((item) => item.id !== id);
				(job.effects.cleanupTokens ??= {})[id] = tokens;
			}
		}
		if (included.size) {
			if (!this.media) throw new DraftError(503,"MEDIA_NOT_CONFIGURED");
			const additions = await this.media.studioDistribution(job.studioMeta!.ownerId,[...included],hash(JSON.stringify([base,job.id])));
			for (const item of additions.entries) {
				const prior = old.entries.find((entry) => entry.id === item.id && entry.variant === item.variant);
				if (prior && (prior.key !== item.key || prior.sha256 !== item.sha256 || prior.size !== item.size))
					throw new DraftError(409,"MEDIA_MANIFEST_CONFLICT");
				if (!prior) old.entries.push(item);
			}
		}
		const result: MediaDistribution = {...source,snapshot:hash(JSON.stringify([base,job.id])),entries:old.entries};
		if (result.probe && !result.entries.some((item) => item.id === result.probe!.id && item.variant === result.probe!.variant))
			delete result.probe;
		parsePublicMediaManifest(result);
		return JSON.stringify(result,null,2) + "\n";
	}
	async execute(job: Job, stage: Stage) {
		const meta = job.studioMeta!;
		const withdraw = job.kind === "withdraw";
		const executor = this.jobs.executor(job.target);
		const directory = this.jobs.directory(job.id);
		const effects = job.effects;
		let draft = job.mediaPlan ? {...job.snapshot,source:job.mediaPlan.source} : job.snapshot;
		await this.assertIntent(this.pool,job);
		if (!effects.commit) {
			const base = await executor.remoteHead();
			effects.base = base;
			const bound = await this.sourceBase(job,executor,base);
			if (!withdraw) {
				validateSnapshot(job.snapshot);
				if (this.media) {
					job.mediaPlan = await this.media.plan(meta.ownerId,meta.snapshot.markdown);
					await this.pool.query("UPDATE dc_admin.jobs SET media_plan=$2::jsonb WHERE id=$1 AND status='running'",
						[job.id,JSON.stringify(job.mediaPlan)]);
					draft = {...bound,source:job.mediaPlan.source};
					if (job.mediaPlan.dependencies.length) {
						await this.assertIntent(this.pool,job);
						effects.publicMediaStarted = true;
						await stage("media","核对并交付公开媒体副本");
						await this.media.ensure(meta.ownerId,job.mediaPlan,true);
					}
				} else if (ids(meta.snapshot).length || meta.snapshot.markdown.includes("/__managed-media/"))
					throw new DraftError(503,"MEDIA_NOT_CONFIGURED");
				else draft = bound;
			} else draft = bound;
			await this.assertIntent(this.pool,job);
			await stage("candidate","形成固定内容与媒体清单的候选提交");
			try { await lstat(directory); await rename(directory,`${directory}.interrupted-${job.attempt}`); }
			catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause; }
			const distribution = await this.distribution(job,executor,base,draft);
			effects.distributionHash = hash(distribution);
			const candidate = await executor.prepare(directory,draft,base,job.target,withdraw,distribution,withdraw);
			effects.commit = candidate.commit;
			await stage("candidate","候选提交已保存");
		}
		const sha = effects.commit!;
		const base = effects.base!;
		await executor.verifyCandidate(directory,sha,base,draft,effects.distributionHash,withdraw);
		if (!withdraw) await validateMedia(draft,join(directory,"input"),this.jobs.mediaOrigins(),job.mediaPlan?.dependencies.map((item) => item.url));
		await this.state(job,withdraw ? "withdrawing" : "submitted");
		await withTransaction(this.pool, async (client) => {
			await this.assertIntent(client,job,true);
			const remote = await executor.remoteHead();
			if (remote === sha || (remote !== base && await executor.remoteContains(directory,sha,remote))) {
				effects.pushed = true;
				await stage("push","远端已包含本任务提交");
			} else {
				if (effects.pushed || remote !== base) throw new DraftError(409,"REMOTE_CONFLICT");
				await stage("push","同步候选提交，触发主站共享构建");
				await executor.push(directory,sha,base);
				effects.pushed = true;
				await stage("push","Git 推送已核对");
			}
		});
		await this.state(job,withdraw ? "withdrawing" : "deploying");
		await stage("shared_release","等待并校验 GitHub Actions 共享产物");
		const artifact = await this.artifact(job,directory,executor);
		effects.sharedVersion = assertSharedVersion(artifact.version,sha);
		await stage("shared_release","共享产物版本校验通过");
		await this.assertIntent(this.pool,job);
		await this.state(job,withdraw ? "withdrawing" : "verifying");
		const distribution = parsePublicMediaManifest(JSON.parse(await readFile(await safeFile(join(directory,"input"),distributionPath),"utf8")));
		const media = distribution.entries.filter((item) => ids(meta.snapshot).includes(item.id));
		await stage("verify","核验 Cloudflare 与 EdgeOne 动态内容");
		const receipts = await this.verifier({...artifact,sha,snapshot:meta.snapshot,withdraw,media});
		const sources = ["cloudflare","edgeone"] as const;
		const normalized: StudioSourceReceipt[] = sources.map((source) => {
			const matches = receipts?.filter((item) => item.source === source) || [];
			const item = matches.length === 1 ? matches[0] : undefined;
			return item && (!success(item,withdraw) || item.sha === sha) ? item :
				{source,label:source === "cloudflare" ? "Cloudflare" : "EdgeOne",state:"pending",detail:"VERIFICATION_RECEIPT_MISSING"};
		});
		effects.sourceReceipts = normalized;
		const passed = normalized.filter((item) => success(item,withdraw)).length;
		const state = passed === 2 ? (withdraw ? "withdrawn" : "live") :
			passed === 1 ? (withdraw ? "partial_withdrawn" : "partial_live") :
			normalized.some((item) => item.state === "failed") ? "failed" : "pending_verify";
		const lastError = passed === 2 ? null : normalized.map((item) => `${item.source}: ${item.detail}`).join("；") +
			(effects.publicMediaStarted ? "；公开媒体副本可能已经可以访问" : "");
		if (passed === 2) effects.verifiedCommit = sha;
		await stage(passed === 2 ? "complete" : "verify",state);
		const settled = await this.pool.query(
			`WITH settled AS (UPDATE dc_admin.dynamic_records r SET publish_state=$3,source_receipts=$4::jsonb,last_error=$5,
			 visibility=CASE WHEN $3='withdrawn' THEN 'private' ELSE r.visibility END,
			 verified_rev=CASE WHEN $3='live' THEN $6 ELSE verified_rev END,
			 verified_snapshot=CASE WHEN $3='live' THEN $7::jsonb ELSE verified_snapshot END,
			 edit_state=CASE WHEN $3='live' AND d.revision=$6 THEN 'clean' ELSE edit_state END,
			 pending_snapshot=CASE WHEN $3 IN ('live','withdrawn') THEN NULL ELSE pending_snapshot END,
			 pending_rev=CASE WHEN $3 IN ('live','withdrawn') THEN NULL ELSE pending_rev END,
			 scheduled_at=CASE WHEN $3 IN ('live','withdrawn') THEN NULL ELSE scheduled_at END,updated_at=now()
			 FROM dc_admin.drafts d WHERE r.draft_id=$1 AND r.owner_id=$2 AND d.id=r.draft_id
			 AND r.pending_snapshot->>'requestId'=$8 AND ($9 OR (r.visibility='public' AND r.management_state='normal')) RETURNING r.draft_id),
			 finished AS (UPDATE dc_admin.jobs SET status='succeeded',error=NULL,updated_at=now()
			 WHERE id=$10 AND status='running' AND $3 IN ('live','withdrawn') AND EXISTS(SELECT 1 FROM settled))
			 SELECT draft_id FROM settled`,
			[job.draftId,meta.ownerId,state,JSON.stringify(normalized),lastError,job.revision,
			 JSON.stringify({...meta.snapshot,markdown:draft.source}),meta.requestId,withdraw,job.id]);
		if (!settled.rows.length) throw new DraftError(409,"PUBLISH_INTENT_CANCELLED");
		if (passed !== 2) throw new DraftError(409,"DYNAMIC_VERIFICATION_INCOMPLETE");
	}
	async maintenance() {
		if (!this.cleanup) return;
		const rows = (await this.pool.query(
			`SELECT id,owner_id FROM dc_admin.jobs WHERE status='succeeded' AND studio_meta IS NOT NULL
			 AND effects->>'verifiedCommit' IS NOT NULL AND NOT(effects ? 'cleanupQueued') ORDER BY created_at LIMIT 20`)).rows;
		for (const row of rows) {
			const job = await this.jobs.get(Number(row.owner_id),String(row.id));
			await this.cleanup.enqueue(Number(row.owner_id),ids(job.studioMeta!.snapshot),
				job.kind === "withdraw" ? "public_variant" : "private_original",job.effects.cleanupTokens);
			await this.pool.query("UPDATE dc_admin.jobs SET effects=effects||'{\"cleanupQueued\":true}'::jsonb WHERE id=$1",[row.id]);
		}
		await this.cleanup.tick();
	}
}
