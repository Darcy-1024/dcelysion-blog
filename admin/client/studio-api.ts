import type {
	BilibiliSnapshot,
	PublishPlan,
	StudioArticleDraftResult,
	StudioDynamic as ServerDynamic,
	StudioMediaSlot,
	StudioRevision as ServerRevision,
} from "../shared/dynamic-studio";
import type { Media } from "../shared/media";
import type { Job as ServerJob, StudioJobSummary } from "../shared/publishing";
import { ApiFailure, decode, request } from "./request";
import { createPublishStepsForState } from "./studio-state";
import type {
	BilibiliCardSnapshot,
	PublishState,
	StudioArticleDraftPreview,
	StudioComposerDraft,
	StudioDynamic,
	StudioMediaItem,
	StudioPublishJob,
	StudioRevision,
	StudioSourceReceipt,
} from "./studio-types";

export interface StudioSessionUser {
	id: number;
	name: string;
}

export interface StudioStatusInfo {
	configured: boolean;
	requireTotp?: boolean;
	missing?: string[];
	blogOrigin?: string;
}

export function isStudioMockMode(): boolean {
	return new URLSearchParams(location.search).get("mock") === "1";
}

function makeUuid(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
		const r = (Math.random() * 16) | 0;
		const v = c === "x" ? r : (r & 0x3) | 0x8;
		return v.toString(16);
	});
}

function normalizeHistoricalMediaUrl(raw?: string): string | undefined {
	if (!raw) return undefined;
	if (raw.startsWith("/api/content/dynamic-media?")) {
		try {
			const url = new URL(raw, "https://admin.local");
			const path = url.searchParams.get("path");
			if (path?.startsWith("src/content/dynamic/images/")) {
				return `/api/content/dynamic-media?${new URLSearchParams({
					path: path.slice("src/content/dynamic/images/".length),
				})}`;
			}
		} catch {
			return raw;
		}
		return raw;
	}
	if (raw.startsWith("./images/")) {
		const rel = raw.slice("./images/".length);
		return `/api/content/dynamic-media?${new URLSearchParams({ path: rel })}`;
	}
	return raw;
}

function mapSlotToMediaItem(slot: StudioMediaSlot, index: number): StudioMediaItem {
	const mediaId = slot.mediaId ?? null;
	const thumbUrl = mediaId
		? `/api/library/${mediaId}/preview`
		: normalizeHistoricalMediaUrl(slot.thumbUrl || slot.previewUrl || slot.url);
	const fullUrl = mediaId
		? `/api/library/${mediaId}/original`
		: normalizeHistoricalMediaUrl(slot.fullUrl || slot.url || thumbUrl);
	const previewUrl = thumbUrl || fullUrl || "";
	return {
		id: slot.slotId,
		mediaId,
		requestId: mediaId ?? undefined,
		fileName: slot.fileName || `${slot.slotId}.avif`,
		alt: slot.alt || "",
		size: slot.size ?? 0,
		digest: slot.digest || "",
		width: slot.width ?? 0,
		height: slot.height ?? 0,
		mime: slot.mime || "image/avif",
		previewUrl,
		thumbUrl,
		fullUrl,
		exifTime: slot.exifTime,
		gpsStripped: true,
		selectedIndex: index,
		uploadState: slot.uploadState ?? (mediaId || slot.isHistoricalLocal ? "uploaded" : "local_only"),
		uploadProgress: slot.uploadState === "failed" ? 0 : mediaId || slot.isHistoricalLocal ? 100 : 0,
		attemptId: 1,
		isHistoricalLocal: slot.isHistoricalLocal,
	};
}

function mapRevision(rev: ServerRevision): StudioRevision {
	return {
		rev: rev.rev,
		savedAt: rev.savedAt,
		summary: rev.summary,
		content: rev.content,
		mode: rev.mode,
		mediaCount: rev.mediaCount,
		visibility: rev.visibility,
		snapshotTag: rev.snapshotTag === "restore" ? "manual" : rev.snapshotTag,
	};
}

export function mapServerDynamic(dto: ServerDynamic): StudioDynamic {
	return {
		id: dto.id,
		slug: dto.slug,
		mode: dto.mode,
		isLegacyMixed: dto.isLegacyMixed,
		content: dto.content,
		markdown: dto.markdown,
		location: dto.location,
		pinned: dto.pinned,
		topics: dto.topics,
		refs: dto.refs,
		displayTime: dto.displayTime,
		displayTimeMode: dto.displayTimeMode,
		scheduledAt: dto.scheduledAt,
		createdAt: dto.createdAt,
		updatedAt: dto.updatedAt,
		media: dto.media.map(mapSlotToMediaItem),
		bilibili: dto.bilibili ? { ...dto.bilibili } : null,
		visibility: dto.visibility,
		managementState: dto.managementState,
		editState: dto.editState,
		publishState: dto.publishState,
		publishPlan: dto.publishPlan,
		deviceSync: dto.deviceSync,
		currentRev: dto.currentRev,
		pendingRev: dto.pendingRev,
	pendingRequestId: dto.pendingSnapshot?.requestId,
		verifiedSnapshot: dto.verifiedSnapshot
			? {
					rev: dto.verifiedSnapshot.rev,
					slug: dto.verifiedSnapshot.slug,
					publicUrl:
						dto.verifiedSnapshot.publicUrl || `/dynamic/${dto.verifiedSnapshot.slug}/`,
					publishedAt:
						dto.verifiedSnapshot.publishedAt || dto.verifiedSnapshot.displayTime,
					displayTime: dto.verifiedSnapshot.displayTime,
					content: dto.verifiedSnapshot.content,
					markdown: dto.verifiedSnapshot.markdown,
					topics: dto.verifiedSnapshot.topics,
					location: dto.verifiedSnapshot.location,
					pinned: dto.verifiedSnapshot.pinned,
					media: dto.verifiedSnapshot.media.map(mapSlotToMediaItem),
					bilibili: dto.verifiedSnapshot.bilibili
						? { ...dto.verifiedSnapshot.bilibili }
						: null,
				}
			: null,
		revisions: (dto.revisions || []).map(mapRevision),
		sourceReceipts: dto.sourceReceipts || [],
		lastError: dto.lastError,
		commentCount: dto.commentCount ?? 0,
		likeCount: dto.likeCount ?? 0,
	};
}

function toMediaSlots(items: StudioMediaItem[]): StudioMediaSlot[] {
	return items.map((item) => ({
		slotId: item.id,
		mediaId: item.mediaId ?? null,
		alt: item.alt,
		fileName: item.fileName,
		size: item.size,
		digest: item.digest,
		width: item.width,
		height: item.height,
		mime: item.mime,
		...(item.exifTime ? { exifTime: item.exifTime } : {}),
		uploadState: item.uploadState,
		...(item.isHistoricalLocal ? { isHistoricalLocal: true } : {}),
		...(item.isHistoricalLocal && item.fullUrl ? { url: item.fullUrl } : {}),
	}));
}

export async function fetchStudioStatus(): Promise<StudioStatusInfo> {
	return request<StudioStatusInfo>("/api/status");
}

export async function fetchStudioMe(): Promise<StudioSessionUser | null> {
	try {
		return await request<StudioSessionUser>("/api/me");
	} catch (cause) {
		if (cause instanceof ApiFailure && cause.code === "UNAUTHORIZED") return null;
		throw cause;
	}
}

export async function loginStudio(
	identity: string,
	password: string,
	code = "",
): Promise<StudioSessionUser> {
	return request<StudioSessionUser>("/api/login", { identity, password, code });
}

export async function logoutStudio(): Promise<void> {
	await request<null>("/api/logout", {});
}

export interface StudioCleanupItem {
	id: string | number;
	media_id: string;
	scope: "private_original" | "public_variant";
	object_key: string;
	bucket: string;
	reason: string;
	status: "pending" | "blocked" | "completed" | "cancelled";
	block_reason: string | null;
	eligible_after: string | null;
	last_checked_at: string | null;
}

function mapServerJobState(job: ServerJob | StudioJobSummary): PublishState {
	const withdraw = job.kind === "withdraw";
	const receipts = job.effects.sourceReceipts || [];
	const okCount = receipts.filter((r) =>
		withdraw ? r.state === "removed" : r.state === "synced",
	).length;
	if (job.status === "succeeded") return withdraw ? "withdrawn" : "live";
	if (job.status === "failed") {
		if (okCount === 1) return withdraw ? "partial_withdrawn" : "partial_live";
		if (
			receipts.length > 0 &&
			receipts.every((r) => r.state === "pending") &&
			job.error === "DYNAMIC_VERIFICATION_INCOMPLETE"
		)
			return "pending_verify";
		return "failed";
	}
	if (withdraw) return "withdrawing";
	if (job.stage === "push") return "submitted";
	if (job.stage === "shared_release") return "deploying";
	if (job.stage === "verify") return "verifying";
	return "queued";
}

export function mapServerJob(job: ServerJob | StudioJobSummary): StudioPublishJob {
	const state = mapServerJobState(job);
	const snap = "studioMeta" in job ? job.studioMeta?.snapshot : undefined;
	const hasMedia = "hasMedia" in job ? job.hasMedia : Boolean(snap?.media?.length);
	const receipts: StudioSourceReceipt[] =
		job.effects.sourceReceipts && job.effects.sourceReceipts.length > 0
			? job.effects.sourceReceipts
			: [
					{
						source: "cloudflare",
						label: "Cloudflare",
						state: "pending",
						detail: job.status === "queued" ? "等待串行队列" : "等待共享产物核验",
					},
					{
						source: "edgeone",
						label: "EdgeOne",
						state: "pending",
						detail: job.status === "queued" ? "等待串行队列" : "等待共享产物核验",
					},
				];
	const lastLogTime = "updatedAt" in job ? job.updatedAt : job.logs?.at(-1)?.created_at || job.createdAt;
	const draftId = job.draftId ?? "";
	return {
		id: job.id,
		status: job.status,
		dynamicId: draftId,
		title:
			(job.kind === "withdraw" ? "撤回：" : "") +
			("title" in job ? job.title : snap?.content?.slice(0, 26) || snap?.slug || draftId.slice(0, 8)),
		kind: job.kind === "withdraw" ? "withdraw" : "publish",
		state,
		createdAt: job.createdAt,
		updatedAt: lastLogTime,
		rev: job.revision,
		sha: job.effects.commit,
		error: job.error ?? undefined,
		sources: receipts,
		steps: createPublishStepsForState(state, hasMedia),
	};
}

export async function fetchStudioJobs(): Promise<StudioPublishJob[]> {
	const list = await request<StudioJobSummary[]>("/api/studio/jobs");
	return list.map(mapServerJob);
}

export async function fetchStudioJobLogs(id: string) {
	const job = await request<ServerJob>(`/api/jobs/${encodeURIComponent(id)}`);
	return job.logs;
}

export async function retryStudioJob(jobId: string): Promise<StudioPublishJob> {
	const job = await request<ServerJob>(`/api/studio/jobs/${jobId}/retry`, {});
	return mapServerJob(job);
}

export async function withdrawStudioDynamic(
	id: string,
	requestId?: string,
): Promise<StudioDynamic> {
	const dto = await request<ServerDynamic>(`/api/studio/dynamics/${id}/withdraw`, {
		requestId: requestId || makeUuid(),
	});
	return mapServerDynamic(dto);
}

export async function verifyStudioDynamic(id: string): Promise<StudioPublishJob> {
	const job = await request<ServerJob>(`/api/studio/dynamics/${id}/verify`, {});
	return mapServerJob(job);
}

export async function fetchStudioCleanup(): Promise<StudioCleanupItem[]> {
	return request<StudioCleanupItem[]>("/api/studio/cleanup");
}

export async function fetchAllStudioDynamics(): Promise<StudioDynamic[]> {
	const states = ["normal", "archived", "trash"] as const;
	const groups = await Promise.all(states.map(async (managementState) => {
		const items: ServerDynamic[] = [];
		for (let page = 1; ; page++) {
			const result = await request<{ items: ServerDynamic[]; total: number }>(
				`/api/studio/dynamics?managementState=${managementState}&pageSize=100&page=${page}`,
			);
			items.push(...result.items);
			if (!result.items.length || items.length >= result.total) return items;
		}
	}));
	// Items may move between groups while loading.
	return [...new Map(groups.flat().map(item => [item.id, mapServerDynamic(item)])).values()];
}

export async function fetchStudioDynamicDetail(id: string): Promise<StudioDynamic> {
	const dto = await request<ServerDynamic>(`/api/studio/dynamics/${id}`);
	return mapServerDynamic(dto);
}

export function prepareDraftWrite(
	draft: StudioComposerDraft,
	displayTime: string,
	baseRev: number | null,
	autosave: boolean,
) {
	const id = draft.editingId;
	if (id && baseRev == null) throw new Error("Missing draft revision");
	return {
		id,
		payload: {
			requestId: makeUuid(),
			...(id ? { revision: baseRev, autosave } : { visibility: draft.visibility }),
			mode: draft.mode,
			content: draft.content,
			...(draft.mode === "markdown" ? { markdown: draft.content } : {}),
			displayTime,
			displayTimeMode: draft.displayTimeMode,
			location: draft.location,
			pinned: draft.pinned,
			topics: draft.topics,
			refs: draft.refs,
			media: toMediaSlots(draft.media),
			bilibili: draft.bilibili,
		},
	};
}

export type DraftWrite = ReturnType<typeof prepareDraftWrite>;

export async function sendDraftWrite({ id, payload }: DraftWrite): Promise<StudioDynamic> {
	const dto = await request<ServerDynamic>(
		id ? `/api/studio/dynamics/${id}/save` : "/api/studio/dynamics", payload,
	);
	return mapServerDynamic(dto);
}

export async function fetchPublishReceipt(id: string, requestId: string) {
	const dto = await request<ServerDynamic | null>(
		`/api/studio/dynamics/${id}/publish-receipt?requestId=${encodeURIComponent(requestId)}`,
	);
	return dto && mapServerDynamic(dto);
}

export async function updateStudioDynamicState(
	id: string,
	body: Record<string, unknown>,
): Promise<StudioDynamic | { id: string; deleted: true }> {
	const res = await request<ServerDynamic | { id: string; deleted: true }>(
		`/api/studio/dynamics/${id}/state`,
		body,
	);
	if ("deleted" in res) return res;
	return mapServerDynamic(res);
}

export async function restoreStudioRevision(
	id: string,
	revision: number,
	targetRevision: number,
): Promise<StudioDynamic> {
	const dto = await request<ServerDynamic>(
		`/api/studio/dynamics/${id}/restore`,
		{
			requestId: makeUuid(),
			revision,
			targetRevision,
		},
	);
	return mapServerDynamic(dto);
}

export async function queueStudioPublishSnapshot(
	id: string,
	revision: number,
	publishPlan: PublishPlan,
	scheduledAt?: string,
	requestId?: string,
): Promise<StudioDynamic> {
	const dto = await request<ServerDynamic>(
		`/api/studio/dynamics/${id}/publish-snapshot`,
		{
			requestId: requestId || makeUuid(),
			revision,
			publishPlan,
			...(publishPlan === "scheduled" && scheduledAt ? { scheduledAt } : {}),
		},
	);
	return mapServerDynamic(dto);
}

export async function cancelStudioSchedule(id: string): Promise<StudioDynamic> {
	const dto = await request<ServerDynamic>(
		`/api/studio/dynamics/${id}/cancel-schedule`,
		{},
	);
	return mapServerDynamic(dto);
}

export async function createStudioArticleDraft(
	ids: string[],
	options: {
		title?: string;
		includePrivate?: boolean;
		confirmedPrivateIds?: string[];
	} = {},
): Promise<StudioArticleDraftPreview> {
	const res = await request<StudioArticleDraftResult>("/api/studio/to-article", {
		requestId: makeUuid(),
		ids,
		title: options.title || "动态精选",
		...(options.includePrivate ? { includePrivate: true } : {}),
		...(options.confirmedPrivateIds?.length
			? { confirmedPrivateIds: options.confirmedPrivateIds }
			: {}),
	});
	return {
		id: res.id,
		title: res.title,
		sourceIds: res.sourceIds,
		markdown: res.markdown,
		createdAt: res.createdAt,
		includesPrivate: res.includesPrivate,
	};
}

export async function fetchStudioBilibili(
	input: string,
): Promise<BilibiliCardSnapshot> {
	const snap = await request<BilibiliSnapshot>("/api/studio/bilibili/fetch", {
		bvid: input,
	});
	return { ...snap };
}

export async function saveStudioManualBilibili(
	card: BilibiliCardSnapshot,
): Promise<BilibiliCardSnapshot> {
	const snap = await request<BilibiliSnapshot>("/api/studio/bilibili/manual", {
		bvid: card.bvid,
		url: card.url,
		title: card.title,
		author: card.author,
		cover: card.cover,
		duration: card.duration,
		desc: card.desc,
		views: card.views,
		danmaku: card.danmaku,
	});
	return { ...snap };
}

function mediaErrorMessage(code: string): string {
	switch (code) {
		case "MEDIA_ANIMATED_UNSUPPORTED":
			return "暂不支持动图，请上传静态图片（不会静默取首帧）";
		case "MEDIA_SIZE":
			return "图片体积超过限制";
		case "MEDIA_PIXELS":
			return "图片像素超过限制";
		case "MEDIA_TYPE":
			return "不支持的图片格式或文件损坏";
		case "REQUEST_REUSE":
			return "上传标识与已有文件内容不一致，请重新选择";
		default:
			return `上传或转码失败（${code}），可单独重试`;
	}
}

export function createLiveMediaUploader(options: {
	concurrency?: number;
	onUpdate: (itemId: string, patch: Partial<StudioMediaItem>) => void;
	onDuplicate?: (
		itemId: string,
		matches: NonNullable<Media["duplicateMatches"]>,
	) => void;
	onCompleteOrder?: (itemId: string, order: number) => void;
}) {
	type Task = { itemId: string; file: File; requestId: string; attemptId: number };
	const concurrency = Math.max(1, options.concurrency ?? 4);
	const files = new Map<string, File>();
	const requestIds = new Map<string, string>();
	const queue: Task[] = [];
	const active = new Map<string, AbortController>();
	const attempts = new Map<string, number>();
	let completionOrder = 0;
	let cancelled = false;

	async function pollTranscode(
		mediaId: string,
		signal: AbortSignal,
	): Promise<Media> {
		for (let i = 0; i < 120; i++) {
			if (signal.aborted) throw new Error("aborted");
			const media = await request<Media>(`/api/library/${mediaId}`, undefined, signal);
			if (media.transcodeState === "ready") return media;
			if (media.transcodeState === "failed" || media.local === "failed") {
				throw new ApiFailure(media.error || "TRANSCODE_FAILED");
			}
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(resolve, 250);
				signal.addEventListener(
					"abort",
					() => {
						clearTimeout(timer);
						reject(new Error("aborted"));
					},
					{ once: true },
				);
			});
		}
		throw new ApiFailure("TRANSCODE_TIMEOUT");
	}

	async function runTask(task: Task): Promise<void> {
		const controller = new AbortController();
		active.set(task.itemId, controller);
		options.onUpdate(task.itemId, {
			requestId: task.requestId,
			attemptId: task.attemptId,
			uploadState: "uploading",
			uploadProgress: 20,
			uploadError: undefined,
		});
		try {
			const response = await fetch("/api/library/upload", {
				method: "POST",
				credentials: "same-origin",
				cache: "no-store",
				signal: controller.signal,
				headers: {
					"content-type": "application/octet-stream",
					"x-media-request": task.requestId,
					"x-media-name": encodeURIComponent(task.file.name),
					"x-media-purpose": "dynamic",
				},
				body: task.file,
			});
			const uploaded = await decode<Media>(response);
			if (cancelled || attempts.get(task.itemId) !== task.attemptId) return;
			if (uploaded.duplicateMatches?.length) {
				options.onDuplicate?.(task.itemId, uploaded.duplicateMatches);
			}
			options.onUpdate(task.itemId, {
				mediaId: uploaded.id,
				digest: uploaded.original.sha256,
				uploadProgress: 65,
				duplicateMatches: uploaded.duplicateMatches,
			});
			const ready =
				uploaded.transcodeState === "ready"
					? uploaded
					: await pollTranscode(uploaded.id, controller.signal);
			if (cancelled || attempts.get(task.itemId) !== task.attemptId) return;
			const hd = ready.dynamicVariants?.hd;
			const thumb = ready.dynamicVariants?.thumb;
			const order = ++completionOrder;
			options.onUpdate(task.itemId, {
				mediaId: ready.id,
				digest: ready.original.sha256,
				width: hd?.width ?? ready.width ?? 0,
				height: hd?.height ?? ready.height ?? 0,
				mime: hd?.mime ?? ready.original.mime,
				thumbUrl: `/api/library/${ready.id}/preview`,
				fullUrl: `/api/library/${ready.id}/original`,
				previewUrl: `/api/library/${ready.id}/preview`,
				uploadState: "uploaded",
				uploadProgress: 100,
				uploadError: undefined,
				animatedUnsupported: false,
				duplicateMatches: uploaded.duplicateMatches ?? ready.duplicateMatches,
				...(thumb ? {} : {}),
			});
			options.onCompleteOrder?.(task.itemId, order);
		} catch (cause) {
			if (cancelled || controller.signal.aborted) return;
			const code = cause instanceof ApiFailure ? cause.code : "UPLOAD_FAILED";
			options.onUpdate(task.itemId, {
				attemptId: task.attemptId,
				uploadState: "failed",
				uploadProgress: 0,
				uploadError: mediaErrorMessage(code),
				animatedUnsupported: code === "MEDIA_ANIMATED_UNSUPPORTED",
			});
		} finally {
			active.delete(task.itemId);
			pump();
		}
	}

	function pump(): void {
		while (!cancelled && active.size < concurrency && queue.length > 0) {
			const task = queue.shift()!;
			void runTask(task);
		}
	}

	function schedule(itemId: string, file: File): void {
		files.set(itemId, file);
		const requestId = requestIds.get(itemId) || makeUuid();
		requestIds.set(itemId, requestId);
		const attemptId = (attempts.get(itemId) ?? 0) + 1;
		attempts.set(itemId, attemptId);
		queue.push({ itemId, file, requestId, attemptId });
		pump();
	}

	return {
		enqueueFiles(entries: Array<{ item: StudioMediaItem; file: File }>) {
			for (const { item, file } of entries) {
				if (item.requestId) requestIds.set(item.id, item.requestId);
				schedule(item.id, file);
			}
		},
		retry(item: StudioMediaItem) {
			const file = files.get(item.id);
			if (!file) return;
			const running = active.get(item.id);
			if (running) running.abort();
			const idx = queue.findIndex((t) => t.itemId === item.id);
			if (idx >= 0) queue.splice(idx, 1);
			schedule(item.id, file);
		},
		cancel() {
			cancelled = true;
			queue.length = 0;
			for (const controller of active.values()) controller.abort();
			active.clear();
		},
	};
}

/** Generates real PNG files in browser for live 32-image queue upload verification. */
export async function createRealTestBatchFiles(count = 32): Promise<File[]> {
	const files: File[] = [];
	const canvas = document.createElement("canvas");
	canvas.width = 480;
	canvas.height = 320;
	const ctx = canvas.getContext("2d");
	let firstBlob: Blob | null = null;
	for (let i = 0; i < count; i++) {
		if (i === count - 1 && firstBlob) {
			// Intentionally duplicate image #1 bytes as image #32 to test server dedup reminder!
			files.push(
				new File([firstBlob], `shot_${i + 1}.png`, { type: "image/png" }),
			);
			continue;
		}
		if (ctx) {
			const hue = (i * 29) % 360;
			ctx.fillStyle = `hsl(${hue}, 55%, 78%)`;
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.fillStyle = `hsl(${hue}, 40%, 25%)`;
			ctx.font = "bold 36px sans-serif";
			ctx.fillText(`Dynamic #${String(i + 1).padStart(2, "0")}`, 110, 175);
		}
		const blob = await new Promise<Blob>((resolve) =>
			canvas.toBlob((b) => resolve(b || new Blob()), "image/png"),
		);
		if (i === 0) firstBlob = blob;
		files.push(new File([blob], `shot_${i + 1}.png`, { type: "image/png" }));
	}
	return files;
}
