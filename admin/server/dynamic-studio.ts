import { randomUUID } from "node:crypto";
import type { Draft } from "../shared/contracts.js";
import {
	type BilibiliSnapshot,
	displayTimeModes,
	editorModes,
	extractStudioTopics,
	isLegacyMixedDynamic,
	managementStates,
	mergeStudioTopics,
	publishPlans,
	publishStates,
	serializeDynamicDocument,
	type SnapshotTag,
	type StudioArticleDraftResult,
	type StudioDynamic,
	type StudioMediaSlot,
	type StudioPendingSnapshot,
	studioMediaIds,
	type StudioRecordSnapshot,
	type StudioRevision,
	type Visibility,
	visibilities,
} from "../shared/dynamic-studio.js";
import { frontmatter, inspect, patchField } from "../shared/editor.js";
import { contentIdentity, safeIdentity } from "../shared/identity.js";
import {
	type BilibiliFetcher,
	fetchBilibiliSnapshot,
	normalizeBilibiliSnapshot,
	saveManualBilibiliSnapshot,
} from "./bilibili-fetch.js";
import {
	controlledPath,
	DraftError,
	type DraftService,
	hash,
	type Queryable,
	uuid,
} from "./drafts.js";
import type { MediaService } from "./media.js";
import type { DynamicPublishCoordinator } from "./dynamic-publish.js";
import { syncLocalDynamics } from "./dynamic-local-sync.js";

type Input = Record<string, unknown>;
type Row = Record<string, unknown>;
type RecordRow = {
	record: Row;
	draft: Row;
	revision_snapshot: StudioRecordSnapshot | null;
};

const projection = `to_jsonb(r) AS record, to_jsonb(d) AS draft,
 (SELECT record_snapshot FROM dc_admin.dynamic_revision_meta m
  WHERE m.draft_id=d.id AND m.revision=d.revision AND m.owner_id=d.owner_id) AS revision_snapshot`;
const joined = `FROM dc_admin.dynamic_records r JOIN dc_admin.drafts d
 ON d.id=r.draft_id AND d.owner_id=r.owner_id AND d.kind='dynamic'`;

function invalid(field: string): never {
	throw new DraftError(400, "INPUT", { field });
}
function object(value: unknown, field: string): Input {
	if (!value || typeof value !== "object" || Array.isArray(value))
		return invalid(field);
	return value as Input;
}
function string(value: unknown, name: string, limit = 524288): string {
	if (
		typeof value !== "string" ||
		value.includes("\0") ||
		/[\uD800-\uDFFF]/u.test(value) ||
		Buffer.byteLength(value) > limit
	)
		return invalid(name);
	return value;
}
function choice<T extends string>(
	value: unknown,
	options: readonly T[],
	field: string,
): T {
	if (typeof value !== "string" || !options.includes(value as T))
		return invalid(field);
	return value as T;
}
function boolean(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") return invalid(field);
	return value;
}
function strings(value: unknown, field: string): string[] {
	if (!Array.isArray(value) || value.length > 500) return invalid(field);
	return value.map((item) => {
		const text = string(item, field, 4096);
		if (/[\r\n]/u.test(text)) return invalid(field);
		return text;
	});
}
function revision(value: unknown): number {
	if (
		typeof value !== "number" ||
		!Number.isSafeInteger(value) ||
		value < 1 ||
		value >= 2147483647
	)
		return invalid("revision");
	return value;
}
function iso(value: unknown, field = "displayTime"): string {
	if (
		typeof value !== "string" ||
		!value ||
		!Number.isFinite(Date.parse(value))
	)
		return invalid(field);
	return new Date(value).toISOString();
}
function date(value: unknown): string | undefined {
	return value == null ? undefined : new Date(String(value)).toISOString();
}
function markdownBody(source: string): string {
	return source.slice(frontmatter(source)?.bodyStart ?? 0);
}
function slots(value: unknown): StudioMediaSlot[] {
	if (!Array.isArray(value) || value.length > 500) return invalid("media");
	const seen = new Set<string>();
	return value.map((item) => {
		const data = object(item, "media");
		const slotId = string(data.slotId ?? data.id, "slotId", 200);
		if (!slotId || seen.has(slotId)) return invalid("slotId");
		seen.add(slotId);
		const mediaId = data.mediaId == null ? null : uuid(data.mediaId);
		const slot: StudioMediaSlot = {
			slotId,
			mediaId,
			alt: string(data.alt ?? "", "alt", 4096),
		};
		for (const name of [
			"fileName",
			"url",
			"previewUrl",
			"thumbUrl",
			"fullUrl",
			"mime",
			"digest",
		] as const) {
			if (data[name] !== undefined) slot[name] = string(data[name], name, 8192);
		}
		for (const name of ["size", "width", "height"] as const) {
			const value = data[name];
			if (value === undefined) continue;
			if (
				typeof value !== "number" ||
				!Number.isSafeInteger(value) ||
				value < 0
			)
				invalid(name);
			slot[name] = value;
		}
		if (data.exifTime) slot.exifTime = iso(data.exifTime, "exifTime");
		if (data.isHistoricalLocal !== undefined)
			slot.isHistoricalLocal = boolean(
				data.isHistoricalLocal,
				"isHistoricalLocal",
			);
		if (data.uploadState !== undefined)
			slot.uploadState = choice(
				data.uploadState,
				["local_only", "uploading", "uploaded", "failed"] as const,
				"uploadState",
			);
		// Device-local URLs cannot be stored as Markdown image references.
		for (const name of ["url", "previewUrl", "thumbUrl", "fullUrl"] as const) {
			if (
				slot[name] &&
				!/^(?:https?:\/\/|\.?\.?\/|\/)[^\r\n<>"']+$/u.test(slot[name])
			)
				delete slot[name];
		}
		if (mediaId) slot.url = `/__managed-media/${mediaId}/original`;
		return slot;
	});
}

function mapRecord(row: RecordRow): StudioDynamic {
	const r = row.record;
	const d = row.draft;
	const markdown = String(d.source);
	const snapshot = row.revision_snapshot;
	const media = r.media_items as StudioMediaSlot[];
	const matchesRevision = snapshot?.markdown === markdown;
	return {
		id: String(d.id),
		slug: String(r.slug),
		content: matchesRevision ? snapshot.content : markdownBody(markdown),
		markdown,
		mode: matchesRevision
			? (r.editor_mode as StudioDynamic["mode"])
			: "markdown",
		isLegacyMixed: matchesRevision
			? Boolean(r.is_legacy_mixed)
			: isLegacyMixedDynamic(markdown),
		visibility: r.visibility as Visibility,
		managementState: r.management_state as StudioDynamic["managementState"],
		editState: matchesRevision
			? (r.edit_state as StudioDynamic["editState"])
			: "dirty",
		publishState: r.publish_state as StudioDynamic["publishState"],
		publishPlan: r.publish_plan as StudioDynamic["publishPlan"],
		displayTime: date(r.display_time)!,
		displayTimeMode: r.display_time_mode as StudioDynamic["displayTimeMode"],
		location: String(r.location),
		pinned: Boolean(r.pinned),
		topics: r.topics as string[],
		refs: r.refs as string[],
		media,
		bilibili: r.bilibili as BilibiliSnapshot | null,
		currentRev: Number(d.revision),
		scheduledAt: date(r.scheduled_at),
		pendingRev: r.pending_rev == null ? undefined : Number(r.pending_rev),
		pendingSnapshot: r.pending_snapshot as StudioDynamic["pendingSnapshot"],
		verifiedRev: r.verified_rev == null ? undefined : Number(r.verified_rev),
		verifiedSnapshot: r.verified_snapshot as StudioDynamic["verifiedSnapshot"],
		sourceReceipts: r.source_receipts as StudioDynamic["sourceReceipts"],
		lastError: r.last_error == null ? undefined : String(r.last_error),
		createdAt: date(r.created_at)!,
		updatedAt: date(r.updated_at)!,
		deletedAt: date(r.deleted_at),
		deviceSync: media.some((slot) => !slot.mediaId && !slot.isHistoricalLocal)
			? "needs_reupload"
			: "synced",
		revisions: [],
		commentCount: 0,
		likeCount: 0,
	};
}

function snapshotOf(item: StudioDynamic): StudioRecordSnapshot {
	const {
		currentRev: rev,
		slug,
		content,
		markdown,
		mode,
		isLegacyMixed,
		visibility,
		displayTime,
		displayTimeMode,
		location,
		pinned,
		topics,
		refs,
		media,
		bilibili,
	} = item;
	return {
		rev,
		slug,
		content,
		markdown,
		mode,
		isLegacyMixed,
		visibility,
		displayTime,
		displayTimeMode,
		location,
		pinned,
		topics,
		refs,
		media,
		bilibili,
	};
}

function recordFields(snapshot: StudioRecordSnapshot) {
	return {
		display_time: snapshot.displayTime,
		display_time_mode: snapshot.displayTimeMode,
		editor_mode: snapshot.mode,
		is_legacy_mixed: snapshot.isLegacyMixed,
		location: snapshot.location,
		pinned: snapshot.pinned,
		topics: snapshot.topics,
		refs: snapshot.refs,
		media_items: snapshot.media,
		bilibili: snapshot.bilibili ?? null,
	};
}

function prepare(
	input: Input,
	slug: string,
	rev: number,
	current?: StudioDynamic,
): StudioRecordSnapshot {
	const rawSource = input.source ?? input.markdown;
	const suppliedContent = input.content ?? rawSource;
	const mode = choice(
		input.mode ??
			input.editorMode ??
			(rawSource !== undefined ||
			(typeof suppliedContent === "string" &&
				isLegacyMixedDynamic(suppliedContent))
				? "markdown"
				: (current?.mode ?? "structured")),
		editorModes,
		"mode",
	);
	const content = string(suppliedContent ?? current?.content ?? "", "content");
	const source =
		mode === "markdown"
			? string(
					rawSource ?? input.content ?? current?.markdown ?? "",
					"markdown",
				)
			: "";
	const rawDocument = mode === "markdown" && !!frontmatter(source);
	const metadata = rawDocument ? inspect(source, "dynamic").values : {};
	const media = slots(input.media ?? input.mediaItems ?? current?.media ?? []);
	const displayTimeMode = choice(
		input.displayTimeMode ?? current?.displayTimeMode ?? "now",
		displayTimeModes,
		"displayTimeMode",
	);
	let preferred =
		input.displayTime ?? input.customDisplayTime ?? metadata.published;
	if (displayTimeMode === "scheduled")
		preferred = input.scheduledAt ?? preferred;
	if (displayTimeMode === "first_photo")
		preferred = media[0]?.exifTime ?? preferred;
	if (displayTimeMode === "earliest_photo") {
		const first = media
			.flatMap((m) => (m.exifTime ? [m.exifTime] : []))
			.sort()[0];
		preferred = first ?? preferred;
	}
	const displayTime = iso(
		preferred ?? current?.displayTime ?? new Date().toISOString(),
	);
	const visibility = choice(
		input.visibility ?? current?.visibility ?? "public",
		visibilities,
		"visibility",
	);
	const location = string(
		input.location ??
			metadata.location ??
			(rawDocument ? "" : (current?.location ?? "")),
		"location",
		8192,
	);
	const pinned = boolean(
		input.pinned ??
			metadata.pinned ??
			(rawDocument ? false : (current?.pinned ?? false)),
		"pinned",
	);
	const topics = strings(
		input.topics ??
			metadata.topics ??
			(rawDocument ? [] : (current?.topics ?? [])),
		"topics",
	);
	const refs = strings(
		input.refs ?? metadata.refs ?? (rawDocument ? [] : (current?.refs ?? [])),
		"refs",
	);
	const video =
		input.bilibili === undefined ? current?.bilibili : input.bilibili;
	let bilibili: BilibiliSnapshot | null = null;
	if (video != null) {
		const data = object(video, "bilibili");
		bilibili = normalizeBilibiliSnapshot(data, data.manual === true, true);
	}
	const result: StudioRecordSnapshot = {
		rev,
		slug,
		visibility,
		content,
		markdown: source,
		mode,
		displayTime,
		displayTimeMode,
		location,
		pinned,
		topics,
		refs,
		media,
		bilibili,
		isLegacyMixed: mode === "markdown" && isLegacyMixedDynamic(source),
	};
	if (mode === "structured") {
		if (isLegacyMixedDynamic(content)) invalid("mode");
		result.markdown = serializeDynamicDocument({ ...result, draft: true });
	} else if (!frontmatter(source)) {
		// The client can supply the Markdown body alone.
		const header = serializeDynamicDocument({
			...result,
			mode: "structured",
			content: "",
			media: [],
			bilibili: null,
			draft: true,
		});
		result.markdown = header.slice(0, frontmatter(header)!.bodyStart) + source;
	} else {
		// Keep raw Markdown and unknown frontmatter; enforce local draft privacy.
		const changes = {
			draft: true,
			location,
			pinned,
			topics,
			refs,
			...(input.displayTime !== undefined ||
			input.customDisplayTime !== undefined ||
			input.displayTimeMode !== undefined
				? { published: displayTime }
				: {}),
		};
		for (const [field, value] of Object.entries(changes)) {
			if (
				field !== "draft" &&
				field !== "published" &&
				input[field] === undefined
			)
				continue;
			const info = inspect(result.markdown, "dynamic");
			if (JSON.stringify(info.values[field]) === JSON.stringify(value))
				continue;
			try {
				result.markdown = patchField(result.markdown, "dynamic", field, value);
			} catch {
				throw new DraftError(422, "MARKDOWN_METADATA", { field });
			}
		}
	}
	if (mode === "markdown") result.content = markdownBody(result.markdown);
	string(result.markdown, "source");
	return result;
}

function potentiallyPublic(item: StudioDynamic): boolean {
	if (item.publishState === "withdrawn" || item.publishState === "unpublished")
		return false;
	if (
		item.publishState === "queued" &&
		(
			item.pendingSnapshot as
				| (StudioRecordSnapshot & { previousPublishState?: string })
				| null
		)?.previousPublishState === "withdrawn"
	)
		return false;
	return (
		!!item.verifiedSnapshot ||
		item.sourceReceipts.some((receipt) => receipt.state === "synced") ||
		[
			"submitted",
			"deploying",
			"verifying",
			"pending_verify",
			"partial_live",
			"live",
			"withdrawing",
			"partial_withdrawn",
		].includes(item.publishState)
	);
}

export class DynamicStudioService {
	private autoLocalSync = false;
	private localSyncCooldownMs = 15_000;
	private lastLocalSyncAt = new Map<number, number>();
	private activeLocalSync = new Map<number, Promise<void>>();

	constructor(
		private drafts: DraftService,
		private db: Queryable,
		private media: MediaService | null = drafts.managedMedia,
		private fetcher?: BilibiliFetcher,
		private coordinator?: DynamicPublishCoordinator,
	) {}

	enableAutoLocalSync(cooldownMs = 15_000) {
		this.autoLocalSync = true;
		this.localSyncCooldownMs = Math.max(0, cooldownMs);
	}

	private async ensureLocalDynamicsSynced(owner: number) {
		if (!this.autoLocalSync) return;
		const existing = this.activeLocalSync.get(owner);
		if (existing) {
			await existing;
			return;
		}
		const last = this.lastLocalSyncAt.get(owner) ?? 0;
		if (Date.now() - last < this.localSyncCooldownMs) return;
		const task = syncLocalDynamics(this.db, this.drafts, owner)
			.then(() => {
				this.lastLocalSyncAt.set(owner, Date.now());
			})
			.catch((cause) => {
				console.error("studio local dynamic sync failed", cause instanceof Error ? cause.message : cause);
			})
			.finally(() => {
				this.activeLocalSync.delete(owner);
			});
		this.activeLocalSync.set(owner, task);
		await task;
	}

	private publishing() {
		if (!this.coordinator) throw new DraftError(503, "TARGET_NOT_CONFIGURED");
		return this.coordinator;
	}
	async publishReceipt(owner: number, id: string, requestId: string) {
		const found = await this.publishing().request(owner, uuid(requestId), uuid(id), "publish");
		return found ? this.get(owner, id) : null;
	}
	jobs(owner: number) { return this.publishing().list(owner); }
	retryJob(owner: number, id: string) { return this.publishing().retry(owner,id); }
	verify(owner: number, id: string) { return this.publishing().verify(owner,id); }
	cleanup(owner: number) {
		const cleanup = this.publishing().cleanup;
		if (!cleanup) throw new DraftError(503,"MEDIA_NOT_CONFIGURED");
		return cleanup.list(owner);
	}
	tickScheduled(now?: Date) { return this.coordinator?.tickScheduled(now); }
	async close() {
		await this.coordinator?.idle();
		if ("end" in this.db && typeof this.db.end === "function") await this.db.end();
	}

	private async row(owner: number, id: string): Promise<RecordRow> {
		const result = await this.db.query(
			`SELECT ${projection} ${joined} WHERE r.owner_id=$1 AND r.draft_id=$2`,
			[owner, uuid(id)],
		);
		if (!result.rows[0]) throw new DraftError(404, "NOT_FOUND");
		return result.rows[0] as RecordRow;
	}

	async list(owner: number, input: Input = {}) {
		await this.ensureLocalDynamicsSynced(owner);
		const management = choice(
			input.managementState ?? "normal",
			managementStates,
			"managementState",
		);
		const visibility =
			input.visibility === undefined
				? null
				: choice(input.visibility, visibilities, "visibility");
		const publishState =
			input.publishState === undefined
				? null
				: choice(input.publishState, publishStates, "publishState");
		const publishPlan =
			input.publishPlan === undefined
				? null
				: choice(input.publishPlan, publishPlans, "publishPlan");
		const search = string(input.search ?? "", "search", 600);
		const page = Number(input.page ?? 1);
		const pageSize = Number(input.pageSize ?? 30);
		if (
			!Number.isSafeInteger(page) ||
			page < 1 ||
			!Number.isSafeInteger(pageSize) ||
			pageSize < 1 ||
			pageSize > 100
		)
			invalid("page");
		const where = `WHERE r.owner_id=$1 AND r.management_state=$2 AND ($3::text IS NULL OR r.visibility=$3)
		 AND ($4='' OR strpos(lower(d.source || ' ' || r.slug || ' ' || r.location),lower($4))>0)
		 AND ($5::text IS NULL OR r.publish_state=$5) AND ($6::text IS NULL OR r.publish_plan=$6)`;
		const values = [
			owner,
			management,
			visibility,
			search,
			publishState,
			publishPlan,
		];
		const rows = await this.db.query(
			`SELECT ${projection} ${joined} ${where}
		 ORDER BY r.pinned DESC,r.display_time DESC,r.draft_id LIMIT $7 OFFSET $8`,
			[...values, pageSize, (page - 1) * pageSize],
		);
		const count = await this.db.query(
			`SELECT count(*)::int AS total ${joined} ${where}`,
			values,
		);
		return {
			items: rows.rows.map((r) => mapRecord(r as RecordRow)),
			total: Number(count.rows[0].total),
			page,
			pageSize,
		};
	}

	async get(owner: number, id: string): Promise<StudioDynamic> {
		const result = mapRecord(await this.row(owner, id));
		result.revisions = await this.revisions(owner, id);
		return result;
	}

	private async validateMedia(
		owner: number,
		snapshot: StudioRecordSnapshot,
		publishing = false,
	) {
		for (const slot of snapshot.media) {
			if (slot.mediaId) {
				const found = (
					await this.db.query(
						"SELECT document FROM dc_admin.media WHERE id=$1 AND owner_id=$2",
						[slot.mediaId, owner],
					)
				).rows[0];
				if (!found)
					throw new DraftError(422, "MEDIA_REFERENCE", { slotId: slot.slotId });
				const doc = found.document as Row;
				if (
					publishing &&
					(doc.local !== "ready" ||
						(doc.purpose === "dynamic" &&
							(doc.transcodeState !== "ready" || !doc.dynamicVariants)))
				)
					throw new DraftError(422, "MEDIA_NOT_READY", { slotId: slot.slotId });
			} else if (
				publishing &&
				(!slot.isHistoricalLocal ||
					!(slot.url || slot.fullUrl || slot.previewUrl))
			)
				throw new DraftError(422, "MEDIA_NOT_READY", { slotId: slot.slotId });
			if (publishing && slot.uploadState && slot.uploadState !== "uploaded")
				throw new DraftError(422, "MEDIA_NOT_READY", { slotId: slot.slotId });
		}
		if (this.media) await this.media.validateSource(owner, snapshot.markdown);
		// Also check managed references when running with only a Queryable adapter.
		for (const match of snapshot.markdown.matchAll(
			/\/__managed-media\/([0-9a-f-]{36})\/(original|preview)/giu,
		)) {
			const row = (
				await this.db.query(
					"SELECT document FROM dc_admin.media WHERE owner_id=$1 AND id=$2",
					[owner, uuid(match[1])],
				)
			).rows[0];
			if (!row) throw new DraftError(422, "MEDIA_REFERENCE");
			if (
				publishing &&
				((row.document as Row).local !== "ready" ||
					(match[2] === "preview" && !(row.document as Row).preview))
			)
				throw new DraftError(422, "MEDIA_NOT_READY");
		}
	}

	private async assertSource(draft: Draft, item: StudioDynamic) {
		if (draft.snapshot) return;
		const state = await this.drafts.sourceState(draft);
		if (!state.changed) return;
		// A published Studio draft may have acquired its source file since creation.
		// Only a source matching the last verified content can bypass that collision.
		let actual = state.current;
		if (item.verifiedSnapshot?.markdown) {
			actual ??= await this.drafts.readSource("dynamic", draft.sourceId ?? draft.path);
			if (actual === item.verifiedSnapshot.markdown) return;
		}
		if (draft.sourceId && state.reason === "deleted" && actual === null) {
			if (item.publishState === "withdrawn") return;
			if (["queued", "failed", "unpublished"].includes(item.publishState)) {
				// Completion order matters even when publish and withdraw share a revision.
				const latest = (await this.db.query(
					`SELECT kind,revision,updated_at FROM dc_admin.jobs
					 WHERE draft_id=$1 AND status='succeeded' AND kind IN ('publish','withdraw')
					 ORDER BY updated_at DESC, CASE WHEN kind='publish' THEN 0 ELSE 1 END LIMIT 1`,
					[draft.id],
				)).rows[0];
				const lastVerified = Date.parse(item.verifiedSnapshot?.publishedAt ?? "") || 0;
				if (latest?.kind === "withdraw" && Number(latest.revision) < (item.verifiedRev ?? 0))
					throw new DraftError(409, "SOURCE_CONFLICT");
				if (latest?.kind === "withdraw" && Number(latest.revision) >= (item.verifiedRev ?? 0) &&
					Date.parse(String(latest.updated_at)) >= lastVerified) return;
				const removed = ["cloudflare", "edgeone"].map((source) =>
					item.sourceReceipts.find((receipt) => receipt.source === source && receipt.state === "removed"));
				if (removed.every((receipt) => !!receipt && Number.isFinite(Date.parse(receipt.checkedAt ?? "")))) {
					const withdrawalTime = Math.min(...removed.map((receipt) => Date.parse(receipt!.checkedAt!)));
					const lastLive = Math.max(
						lastVerified,
						latest?.kind === "publish" ? Date.parse(String(latest.updated_at)) : 0,
					);
					if (withdrawalTime > lastLive) return;
				}
			}
		}
		throw new DraftError(409, "SOURCE_CONFLICT");
	}

	async create(owner: number, input: Input): Promise<StudioDynamic> {
		const id = uuid(input.requestId);
		const fingerprint = hash(JSON.stringify(input));
		const replay = async () => {
			const found = (
				await this.db.query(
					"SELECT creation_payload FROM dc_admin.drafts WHERE id=$1 AND owner_id=$2",
					[id, owner],
				)
			).rows[0];
			if (!found) return null;
			if (found.creation_payload !== fingerprint)
				throw new DraftError(409, "REQUEST_REUSE");
			return this.get(owner, id);
		};
		const existing = await replay();
		if (existing) return existing;
		const path = controlledPath(
			input.path ?? `${input.slug ?? id}.md`,
			"dynamic",
		);
		const prepared = prepare(input, "", 1);
		const slug = contentIdentity(path, prepared.markdown).id;
		if (
			!safeIdentity(slug) ||
			(input.slug !== undefined && input.slug !== slug)
		)
			invalid("slug");
		prepared.slug = slug;
		if (await this.drafts.collision("dynamic", path, slug))
			throw new DraftError(409, "PATH_COLLISION");
		await this.validateMedia(owner, prepared);
		try {
			await this.db.query(
				`WITH created AS (
				 INSERT INTO dc_admin.drafts(id,owner_id,kind,path,content_id,source,last_request,last_payload,creation_payload)
				 VALUES($1,$2,'dynamic',$3,$4,$5,$1,$6,$6) ON CONFLICT(id) DO NOTHING RETURNING *
				), record AS (
				 INSERT INTO dc_admin.dynamic_records(draft_id,owner_id,slug,visibility,display_time,display_time_mode,editor_mode,is_legacy_mixed,location,pinned,topics,refs,media_items,bilibili)
				 SELECT c.id,c.owner_id,c.content_id,$7,f.display_time,f.display_time_mode,f.editor_mode,f.is_legacy_mixed,f.location,f.pinned,f.topics,f.refs,f.media_items,f.bilibili
				 FROM created c CROSS JOIN jsonb_populate_record(NULL::dc_admin.dynamic_records,$8::jsonb) f RETURNING *
				)
				INSERT INTO dc_admin.dynamic_revision_meta(draft_id,revision,owner_id,summary,snapshot_tag,visibility,editor_mode,media_count,record_snapshot)
				SELECT r.draft_id,1,r.owner_id,$9,'manual',r.visibility,r.editor_mode,jsonb_array_length(r.media_items),$10::jsonb FROM record r`,
				[
					id,
					owner,
					path,
					slug,
					prepared.markdown,
					fingerprint,
					prepared.visibility,
					JSON.stringify(recordFields(prepared)),
					string(input.summary ?? "", "summary", 4096),
					JSON.stringify(prepared),
				],
			);
		} catch (cause) {
			if ((cause as { code?: string }).code === "23505")
				throw new DraftError(409, "PATH_COLLISION");
			throw cause;
		}
		const result = await replay();
		if (!result) throw new DraftError(409, "REQUEST_REUSE");
		return result;
	}

	private async replaySave(
		owner: number,
		id: string,
		requestId: string,
		fingerprint: string,
	) {
		const saved = (
			await this.db.query(
				`SELECT s.payload,s.result FROM dc_admin.draft_saves s JOIN dc_admin.dynamic_records r ON r.draft_id=s.draft_id
			 WHERE r.owner_id=$1 AND r.draft_id=$2 AND s.request_id=$3`,
				[owner, id, requestId],
			)
		).rows[0];
		if (!saved) return null;
		if (saved.payload !== fingerprint)
			throw new DraftError(409, "REQUEST_REUSE");
		const result = saved.result as Row;
		if (!result.studio || !result.studio_snapshot)
			throw new DraftError(409, "REQUEST_REUSE");
		return mapRecord({
			draft: result,
			record: result.studio as Row,
			revision_snapshot: result.studio_snapshot as StudioRecordSnapshot,
		});
	}

	async save(owner: number, id: string, input: Input): Promise<StudioDynamic> {
		return this.saveRevision(
			owner,
			uuid(id),
			input,
			input.autosave === true ? "autosave" : "manual",
		);
	}

	private async saveRevision(
		owner: number,
		id: string,
		input: Input,
		tag: SnapshotTag,
		historical?: StudioRecordSnapshot,
	): Promise<StudioDynamic> {
		const requestId = uuid(input.requestId);
		const rev = revision(input.revision);
		const fingerprint = hash(JSON.stringify({ input, tag }));
		const replay = () => this.replaySave(owner, id, requestId, fingerprint);
		const repeated = await replay();
		if (repeated) return repeated;
		const row = await this.row(owner, id);
		const current = mapRecord(row);
		if (current.currentRev !== rev)
			throw new DraftError(409, "REVISION_CONFLICT", { saved: current });
		if (current.managementState === "trash")
			throw new DraftError(409, "IN_TRASH");
		if (
			input.visibility !== undefined &&
			input.visibility !== current.visibility
		)
			throw new DraftError(422, "VISIBILITY_STATE_REQUIRED");
		const next = historical
			? {
					...historical,
					rev: rev + 1,
					slug: current.slug,
					visibility: current.visibility,
				}
			: prepare(input, current.slug, rev + 1, current);
		const draft = await this.drafts.get(id, owner);
		if (draft.revision !== rev) throw new DraftError(409, "REVISION_CONFLICT");
		if (contentIdentity(draft.path, next.markdown).id !== draft.contentId)
			throw new DraftError(422, "SLUG_CHANGED");
		await this.assertSource(draft, current);
		await this.validateMedia(owner, next);
		const summary = string(
			input.summary ?? (tag === "restore" ? `恢复修订 ${historical?.rev}` : ""),
			"summary",
			4096,
		);
		const result = await this.db.query(
			`WITH locked AS (
			 SELECT d.id ${joined} WHERE d.id=$1 AND d.owner_id=$2 AND d.revision=$3
			  AND r.updated_at=$4::timestamptz AND r.management_state<>'trash' FOR UPDATE OF d,r
			), updated AS (
			 UPDATE dc_admin.drafts d SET source=$5,revision=d.revision+1,last_request=$6,last_payload=$7,updated_at=now()
			 FROM locked WHERE d.id=locked.id RETURNING d.*
			), record AS (
			 UPDATE dc_admin.dynamic_records r SET display_time=f.display_time,display_time_mode=f.display_time_mode,
			  editor_mode=f.editor_mode,is_legacy_mixed=f.is_legacy_mixed,location=f.location,pinned=f.pinned,
			  topics=f.topics,refs=f.refs,media_items=f.media_items,bilibili=f.bilibili,edit_state='dirty',updated_at=now()
			 FROM updated d CROSS JOIN jsonb_populate_record(NULL::dc_admin.dynamic_records,$8::jsonb) f
			 WHERE r.draft_id=d.id RETURNING r.*
			), history AS (
			 INSERT INTO dc_admin.dynamic_revision_meta(draft_id,revision,owner_id,summary,snapshot_tag,visibility,editor_mode,media_count,record_snapshot)
			 SELECT d.id,d.revision,d.owner_id,$9,$10,r.visibility,r.editor_mode,jsonb_array_length(r.media_items),$11::jsonb
			 FROM updated d JOIN record r ON r.draft_id=d.id
			), receipt AS (
			 INSERT INTO dc_admin.draft_saves(draft_id,request_id,payload,result)
			 SELECT d.id,$6,$7,to_jsonb(d)||jsonb_build_object('studio',to_jsonb(r),'studio_snapshot',$11::jsonb)
			 FROM updated d JOIN record r ON r.draft_id=d.id RETURNING result
			)
			SELECT result FROM receipt`,
			[
				id,
				owner,
				rev,
				row.record.updated_at,
				next.markdown,
				requestId,
				fingerprint,
				JSON.stringify(recordFields(next)),
				summary,
				tag,
				JSON.stringify(next),
			],
		);
		if (!result.rows[0]) {
			const duplicate = await replay();
			if (duplicate) return duplicate;
			throw new DraftError(409, "REVISION_CONFLICT", {
				saved: await this.get(owner, id),
			});
		}
		return (await replay())!;
	}

	async revisions(owner: number, id: string): Promise<StudioRevision[]> {
		await this.row(owner, id);
		const rows = await this.db.query(
			`SELECT m.*, CASE WHEN m.revision=r.pending_rev THEN 'pending_publish'
			  WHEN m.revision=r.verified_rev THEN 'live_verified' ELSE m.snapshot_tag END AS effective_tag
			 FROM dc_admin.dynamic_revision_meta m JOIN dc_admin.dynamic_records r ON r.draft_id=m.draft_id AND r.owner_id=m.owner_id
			 WHERE m.draft_id=$1 AND m.owner_id=$2 ORDER BY revision DESC`,
			[uuid(id), owner],
		);
		return rows.rows.map((row) => {
			const recordSnapshot = row.record_snapshot as StudioRecordSnapshot;
			return {
				rev: Number(row.revision),
				savedAt: date(row.saved_at)!,
				summary: String(row.summary),
				content: recordSnapshot.content,
				mode: row.editor_mode as StudioRevision["mode"],
				mediaCount: Number(row.media_count),
				visibility: row.visibility as Visibility,
				snapshotTag: row.effective_tag as SnapshotTag | undefined,
				recordSnapshot,
			};
		});
	}

	async restoreRevision(
		owner: number,
		id: string,
		input: Input,
	): Promise<StudioDynamic> {
		id = uuid(id);
		const target = revision(
			input.targetRevision ?? input.restoreRevision ?? input.rev,
		);
		const row = (
			await this.db.query(
				`SELECT m.record_snapshot, CASE WHEN m.revision=1 THEN m.record_snapshot->>'markdown'
			  ELSE (SELECT s.result->>'source' FROM dc_admin.draft_saves s WHERE s.draft_id=m.draft_id AND (s.result->>'revision')::int=m.revision LIMIT 1) END AS source
			 FROM dc_admin.dynamic_revision_meta m WHERE m.draft_id=$1 AND m.owner_id=$2 AND m.revision=$3`,
				[id, owner, target],
			)
		).rows[0];
		if (!row || typeof row.source !== "string")
			throw new DraftError(404, "REVISION_NOT_FOUND");
		const historical = {
			...(row.record_snapshot as StudioRecordSnapshot),
			markdown: row.source,
		};
		return this.saveRevision(owner, id, input, "restore", historical);
	}

	private async mutate(
		owner: number,
		row: RecordRow,
		fields: Row,
	): Promise<StudioDynamic> {
		const id = String(row.draft.id);
		// Every state change also locks the draft, so snapshot selection and saves
		// cannot race past one another. The row timestamp guards concurrent state edits.
		const columns = Object.keys(fields);
		const allowed = new Set([
			"visibility",
			"management_state",
			"publish_state",
			"publish_plan",
			"scheduled_at",
			"pending_rev",
			"pending_snapshot",
			"deleted_at",
			"last_error",
		]);
		if (columns.some((key) => !allowed.has(key)))
			throw new Error("Invalid internal state field");
		const request = this.coordinator && fields.pending_snapshot ?
			(fields.pending_snapshot as StudioPendingSnapshot).requestId : undefined;
		const immediate = request && fields.publish_plan === "immediate" && this.coordinator ?
			this.coordinator.seed(owner,await this.drafts.get(id,owner),fields.pending_snapshot as StudioPendingSnapshot) : null;
		const result = await this.db.query(
			`WITH locked AS (
			 SELECT d.id ${joined} WHERE d.id=$1 AND d.owner_id=$2 AND d.revision=$3
			  AND r.updated_at=$4::timestamptz FOR UPDATE OF d,r
			), changed AS (UPDATE dc_admin.dynamic_records r SET ${columns.map((key) => `${key}=f.${key}`).join(",")},updated_at=now()
			 FROM locked CROSS JOIN jsonb_populate_record(NULL::dc_admin.dynamic_records,$5::jsonb) f
			 WHERE r.draft_id=locked.id RETURNING r.draft_id${request ? ",r.owner_id,r.pending_rev" : ""})
			 ${request ? ", receipt AS (INSERT INTO dc_admin.dynamic_publish_requests(request_id,owner_id,draft_id,revision,kind) SELECT $6,owner_id,draft_id,pending_rev,$7 FROM changed)" : ""}
			 ${immediate ? ", job AS (INSERT INTO dc_admin.jobs(id,owner_id,request_hash,draft_id,revision,snapshot,target,kind,studio_meta) SELECT $6,$2,$8,draft_id,pending_rev,$9::jsonb,$10::jsonb,$7,$11::jsonb FROM changed)" : ""}
			 SELECT draft_id FROM changed`,
			[
				id,
				owner,
				row.draft.revision,
				row.record.updated_at,
				JSON.stringify(fields),
				...(request ? [request,(fields.pending_snapshot as StudioPendingSnapshot).withdraw ? "withdraw" : "publish"] : []),
				...(immediate ? [immediate.requestHash,JSON.stringify(immediate.snapshot),JSON.stringify(immediate.target),JSON.stringify(immediate.meta)] : []),
			],
		);
		if (!result.rows.length) throw new DraftError(409, "STATE_CONFLICT");
		if (immediate) this.coordinator!.kick();
		return this.get(owner, id);
	}

	private async withdrawRecord(owner: number, row: RecordRow, current: StudioDynamic, input: Input, trash = false) {
		const coordinator = this.publishing();
		const requestId = input.requestId === undefined ? randomUUID() : uuid(input.requestId);
		if (await coordinator.request(owner,requestId,current.id,"withdraw")) {
			if (current.pendingSnapshot?.withdraw) await coordinator.tickScheduled();
			return this.get(owner,current.id);
		}
		if (current.pendingSnapshot?.withdraw) {
			if (trash && current.managementState !== "trash")
				await this.mutate(owner,row,{management_state:"trash",deleted_at:new Date().toISOString()});
			await coordinator.tickScheduled();
			return this.get(owner,current.id);
		}
		coordinator.target();
		const snapshot: StudioPendingSnapshot = {
			...(current.pendingSnapshot || current.verifiedSnapshot || snapshotOf(current)),
			requestId,withdraw:true,previousPublishState:current.publishState,
		};
		const media = [...current.media,...(current.pendingSnapshot?.media || []),...(current.verifiedSnapshot?.media || [])];
		snapshot.media = [...new Map(media.map((slot) => [slot.mediaId || slot.slotId,slot])).values()];
		const ids = [...new Set([
			...studioMediaIds(snapshot),
			...studioMediaIds(current),
			...(current.verifiedSnapshot ? studioMediaIds(current.verifiedSnapshot) : []),
		])];
		snapshot.archiveMediaIds = ids;
		try {
			if (ids.length && !this.media) throw new DraftError(422,"PRIVATE_ARCHIVE_FAILED");
			if (ids.length) await this.media?.archiveDynamic(owner,ids);
		} catch (cause) {
			await this.mutate(owner,row,{last_error:"PRIVATE_ARCHIVE_FAILED"});
			throw new DraftError(422,"PRIVATE_ARCHIVE_FAILED",cause instanceof DraftError ? cause.details : undefined);
		}
		await this.mutate(owner,row,{
			...this.cancelFields(current),publish_state:"withdrawing",
			pending_rev:snapshot.rev,pending_snapshot:snapshot,last_error:null,
			...(trash ? {management_state:"trash",deleted_at:new Date().toISOString()} : {}),
		});
		return this.get(owner,current.id);
	}

	private cancelFields(item: StudioDynamic) {
		const previous = (
			item.pendingSnapshot as
				| (StudioRecordSnapshot & { previousPublishState?: string })
				| null
		)?.previousPublishState;
		return {
			pending_rev: null,
			pending_snapshot: null,
			scheduled_at: null,
			publish_plan: "immediate",
			publish_state:
				previous &&
				["withdrawn", "live", "unpublished", "failed"].includes(previous)
					? previous
					: item.verifiedSnapshot
						? "live"
						: "unpublished",
		};
	}

	async updateState(
		owner: number,
		id: string,
		input: Input,
	): Promise<StudioDynamic | { id: string; deleted: true }> {
		const row = await this.row(owner, id);
		const current = mapRecord(row);
		const action =
			input.action ??
			(input.pinned !== undefined
				? "pin"
				: input.visibility !== undefined
					? "visibility"
					: input.managementState);
		if (action === "pin" || action === "unpin") {
			const pinned =
				input.pinned === undefined
					? action === "pin"
					: boolean(input.pinned, "pinned");
			const patch: Input = {
				requestId: input.requestId ?? randomUUID(),
				revision: input.revision ?? current.currentRev,
				pinned,
			};
			if (current.mode === "markdown") {
				try {
					patch.markdown = patchField(
						current.markdown,
						"dynamic",
						"pinned",
						pinned,
					);
				} catch {
					throw new DraftError(422, "MARKDOWN_METADATA", { field: "pinned" });
				}
			}
			return this.save(owner, id, patch);
		}
		if (action === "delete" || action === "permanent_delete") {
			if (input.confirm !== true || current.managementState !== "trash")
				throw new DraftError(422, "DELETE_CONFIRM_REQUIRED");
			if (potentiallyPublic(current) || current.pendingSnapshot)
				throw new DraftError(409, "WITHDRAWAL_REQUIRED");
			const result = await this.db.query(
				`WITH locked AS (
				 SELECT d.id ${joined} WHERE d.id=$1 AND d.owner_id=$2 AND d.revision=$3 AND r.updated_at=$4::timestamptz
				  AND NOT EXISTS (SELECT 1 FROM dc_admin.jobs j WHERE j.draft_id=d.id) FOR UPDATE OF d,r
				), refs AS (
				 DELETE FROM dc_admin.media_refs WHERE (kind='draft' AND ref_id=$1::text OR kind='draft_revision' AND ref_id LIKE $1::text||':%')
				  AND EXISTS(SELECT 1 FROM locked)
				), saves AS (
				 DELETE FROM dc_admin.draft_saves WHERE draft_id IN (SELECT id FROM locked)
				)
				DELETE FROM dc_admin.drafts WHERE id IN (SELECT id FROM locked) RETURNING id`,
				[uuid(id), owner, row.draft.revision, row.record.updated_at],
			);
			if (!result.rows.length)
				throw new DraftError(409, "STATE_CONFLICT_OR_JOB_HISTORY");
			return { id, deleted: true };
		}
		if (action === "visibility" || action === "withdraw") {
			if (current.managementState === "trash" && action !== "withdraw")
				throw new DraftError(409, "IN_TRASH");
			const visibility =
				action === "withdraw"
					? "private"
					: choice(input.visibility, visibilities, "visibility");
			if (visibility === "public") {
				if (["withdrawing", "partial_withdrawn"].includes(current.publishState))
					throw new DraftError(409, "WITHDRAWAL_PENDING");
				if (current.visibility === "private" && input.confirm !== true)
					throw new DraftError(422, "PUBLIC_CONFIRM_REQUIRED");
				return this.mutate(owner, row, { visibility });
			}
			if (this.coordinator && (potentiallyPublic(current) || (current.publishState === "failed" && current.pendingSnapshot)))
				return this.withdrawRecord(owner,row,current,input);
			if (potentiallyPublic(current))
				return this.mutate(owner, row, {
					...this.cancelFields(current),
					publish_state: "withdrawing",
				});
			return this.mutate(owner, row, {
				...(current.pendingSnapshot ? this.cancelFields(current) : {}),
				visibility: "private",
			});
		}
		if (action === "archive" || action === "archived") {
			if (current.managementState === "trash")
				throw new DraftError(409, "IN_TRASH");
			return this.mutate(owner, row, { management_state: "archived" });
		}
		if (action === "restore" || action === "unarchive" || action === "normal")
			return this.mutate(owner, row, {
				management_state: "normal",
				deleted_at: null,
			});
		if (action === "trash") {
			if (this.coordinator && (potentiallyPublic(current) || (current.publishState === "failed" && current.pendingSnapshot)))
				return this.withdrawRecord(owner,row,current,input,true);
			const cancel = current.pendingSnapshot ? this.cancelFields(current) : {};
			return this.mutate(owner, row, {
				...cancel,
				management_state: "trash",
				deleted_at: new Date().toISOString(),
				...(potentiallyPublic(current) ? { publish_state: "withdrawing" } : {}),
			});
		}
		return invalid("action");
	}

	async queuePublish(
		owner: number,
		id: string,
		input: Input,
	): Promise<StudioDynamic> {
		const row = await this.row(owner, id);
		const item = mapRecord(row);
		const rev = revision(input.revision ?? item.currentRev);
		const requestId = this.coordinator ? (input.requestId === undefined ? randomUUID() : uuid(input.requestId)) : undefined;
		if (requestId && await this.coordinator!.request(owner,requestId,id,"publish",input.revision === undefined ? undefined : rev)) {
			if (item.pendingSnapshot && item.publishPlan === "immediate") await this.coordinator!.tickScheduled();
			return this.get(owner,id);
		}
		const plan = choice(
			input.publishPlan ??
				input.plan ??
				(input.scheduledAt ? "scheduled" : "immediate"),
			publishPlans,
			"publishPlan",
		);
		const scheduledAt =
			plan === "scheduled" ? iso(input.scheduledAt, "scheduledAt") : null;
		if (scheduledAt && Date.parse(scheduledAt) <= Date.now())
			throw new DraftError(422, "INVALID_SCHEDULE");
		if (item.currentRev !== rev) throw new DraftError(409, "REVISION_CONFLICT");
		if (item.managementState !== "normal" || item.visibility !== "public")
			throw new DraftError(422, "NOT_PUBLIC");
		if (item.pendingSnapshot) {
			if (
				item.pendingRev === rev &&
				item.publishPlan === plan &&
				(item.scheduledAt ?? null) === scheduledAt
			) {
				if (this.coordinator && plan === "immediate") await this.coordinator.tickScheduled();
				return item;
			}
			throw new DraftError(409, "PUBLISH_PENDING");
		}
		if (this.coordinator && item.publishState === "live" && item.verifiedRev === rev)
			return item;
		if (
			!["unpublished", "withdrawn", "live", "failed"].includes(
				item.publishState,
			)
		)
			throw new DraftError(409, "PUBLISH_PENDING");
		const snapshot = snapshotOf(item);
		if (snapshot.bilibili && !snapshot.bilibili.title.trim())
			throw new DraftError(422, "BILIBILI_TITLE_REQUIRED");
		if (
			!snapshot.content.trim() &&
			!snapshot.media.length &&
			!snapshot.bilibili
		)
			throw new DraftError(422, "EMPTY_DYNAMIC");
		if (snapshot.displayTimeMode === "scheduled") {
			if (!scheduledAt) throw new DraftError(422, "INVALID_SCHEDULE");
			snapshot.displayTime = scheduledAt;
		}
		if (snapshot.mode === "structured")
			snapshot.markdown = serializeDynamicDocument({
				...snapshot,
				draft: false,
			});
		else {
			try {
				snapshot.markdown = patchField(
					snapshot.markdown,
					"dynamic",
					"draft",
					false,
				);
				if (snapshot.displayTimeMode === "scheduled")
					snapshot.markdown = patchField(
						snapshot.markdown,
						"dynamic",
						"published",
						snapshot.displayTime,
					);
			} catch {
				throw new DraftError(422, "MARKDOWN_METADATA");
			}
		}
		const metadata = inspect(snapshot.markdown, "dynamic");
		if (metadata.errors.length)
			throw new DraftError(422, "MARKDOWN_METADATA", metadata.errors);
		const draft: Draft = await this.drafts.get(uuid(id), owner);
		if (draft.revision !== rev) throw new DraftError(409, "REVISION_CONFLICT");
		await this.assertSource(draft, item);
		await this.validateMedia(owner, snapshot, true);
		if (this.coordinator && plan === "immediate") this.coordinator.target();
		const queued = await this.mutate(owner, row, {
			publish_state: "queued",
			publish_plan: plan,
			scheduled_at: scheduledAt,
			pending_rev: rev,
			pending_snapshot: {
				...snapshot,
				previousPublishState: item.publishState,
				...(requestId ? {requestId} : {}),
			},
			last_error: null,
		});
		return queued;
	}

	async cancelSchedule(owner: number, id: string): Promise<StudioDynamic> {
		const row = await this.row(owner, id);
		const item = mapRecord(row);
		if (item.publishPlan !== "scheduled" || item.publishState !== "queued")
			throw new DraftError(409, "NO_SCHEDULE");
		return this.mutate(owner, row, this.cancelFields(item));
	}

	async topics(owner: number) {
		const rows = await this.db.query(
			`SELECT d.source,r.topics ${joined} WHERE r.owner_id=$1 AND r.management_state<>'trash'`,
			[owner],
		);
		const stats = new Map<string, { topic: string; count: number }>();
		for (const row of rows.rows) {
			for (const topic of mergeStudioTopics([
				...extractStudioTopics(markdownBody(String(row.source))),
				...(row.topics as string[]),
			])) {
				const key = topic.normalize("NFC").toLowerCase();
				const stat = stats.get(key);
				if (stat) stat.count++;
				else stats.set(key, { topic, count: 1 });
			}
		}
		return [...stats.values()].sort(
			(a, b) => b.count - a.count || a.topic.localeCompare(b.topic),
		);
	}

	async searchRefs(owner: number, input: Input = {}) {
		const search = string(input.search ?? "", "search", 600);
		const exclude = input.excludeId == null ? null : uuid(input.excludeId);
		const rows = await this.db.query(
			`SELECT ${projection} ${joined}
		 WHERE r.owner_id=$1 AND r.management_state<>'trash' AND ($2::uuid IS NULL OR d.id<>$2)
		  AND strpos(lower(d.source || ' ' || r.slug),lower($3))>0
		 ORDER BY r.display_time DESC,d.id LIMIT 50`,
			[owner, exclude, search],
		);
		return rows.rows.map((row) => {
			const { id, slug, content, displayTime, visibility } = mapRecord(
				row as RecordRow,
			);
			return { id, slug, content, displayTime, visibility };
		});
	}

	async createArticleDraft(
		owner: number,
		input: Input,
	): Promise<StudioArticleDraftResult> {
		const ids = [
			...new Set(
				strings(input.ids ?? input.sourceIds ?? input.dynamicIds, "ids").map(
					uuid,
				),
			),
		];
		if (!ids.length || ids.length > 100) invalid("ids");
		const items = await Promise.all(
			ids.map(async (id) => mapRecord(await this.row(owner, id))),
		);
		if (items.some((item) => item.managementState === "trash"))
			throw new DraftError(422, "IN_TRASH");
		const privateIds = items
			.filter((item) => item.visibility === "private")
			.map((item) => item.id);
		const confirmed =
			input.confirmedPrivateIds === undefined
				? []
				: strings(input.confirmedPrivateIds, "confirmedPrivateIds").map(uuid);
		if (
			privateIds.length &&
			(input.includePrivate !== true ||
				privateIds.some((id) => !confirmed.includes(id)))
		)
			throw new DraftError(422, "PRIVATE_CONFIRM_REQUIRED", { privateIds });
		const requestId = uuid(input.requestId);
		const title = string(input.title ?? "动态精选", "title", 4096);
		const path = controlledPath(
			input.path ?? `dynamic-selection-${requestId}.md`,
			"posts",
		);
		const source = [
			"---",
			`title: ${JSON.stringify(title)}`,
			`published: ${new Date().toISOString().slice(0, 10)}`,
			"draft: true",
			`sourceDynamics: ${JSON.stringify(items.map((item) => item.slug))}`,
			"---",
			"",
			items
				.map(
					(item) => `## ${item.displayTime}\n\n${markdownBody(item.markdown)}`,
				)
				.join("\n\n---\n\n"),
		].join("\n");
		const result = await this.drafts.create(owner, {
			requestId,
			kind: "posts",
			path,
			source,
		});
		return {
			id: result.draft.id,
			title,
			sourceIds: ids,
			markdown: result.draft.source,
			createdAt: result.draft.createdAt,
			revision: result.draft.revision,
			includesPrivate: privateIds.length > 0,
		};
	}

	fetchBilibili(owner: number, input: Input) {
		return fetchBilibiliSnapshot(
			this.db,
			owner,
			input.bvid ?? input.url,
			this.fetcher,
		);
	}
	saveManualBilibili(owner: number, input: Input) {
		return saveManualBilibiliSnapshot(this.db, owner, input);
	}
}
