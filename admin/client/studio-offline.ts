import type { PendingWrite } from "./draft-session";
import type { PublishIntent } from "./publish-controller";
import { recoverableMediaFiles } from "./studio-media";
/**
 * Offline & weak-network draft recovery with strict site + account + draft isolation (Plan §2.6).
 *
 * Key invariants:
 * - Every record is namespaced by `${origin}::${accountId}::${draftKey}`.
 * - Local un-uploaded media blobs are stored alongside ordered slot metadata.
 * - If a media slot is not uploaded and its local blob cannot be restored, the slot stays
 *   in its exact original position marked `needs_reupload` (never silently dropped).
 * - Logout or account switch wipes the old account's locally readable private records.
 * - Reconnect resumes draft sync & pending media uploads ONLY; it NEVER auto-publishes.
 */
import type {
	DeviceSyncState,
	StudioComposerDraft,
	StudioMediaItem,
} from "./studio-types";

export interface OfflineMediaBlobRecord {
	slotId: string;
	fileName: string;
	mime: string;
	size: number;
	blob?: Blob;
}

export interface OfflineDraftRecord {
	key: string;
	origin: string;
	accountId: string;
	draftId: string;
	updatedAt: string;
	deviceSync: DeviceSyncState;
	editingBaseRev?: number | null;
	pendingPublishRequestId?: string;
	pendingWrite?: PendingWrite;
	publishIntent?: PublishIntent;
	draft: Omit<StudioComposerDraft, "media"> & {
		media: StudioMediaItem[];
	};
	blobs: Record<string, OfflineMediaBlobRecord>;
}

export interface OfflineDraftStore {
	get(key: string): Promise<OfflineDraftRecord | null>;
	put(record: OfflineDraftRecord): Promise<void>;
	delete(key: string): Promise<void>;
	listByPrefix(prefix: string): Promise<OfflineDraftRecord[]>;
	deleteByPrefix(prefix: string): Promise<number>;
}

export function buildDraftNamespace(
	origin: string,
	accountId: string | number,
): string {
	return `${origin}::${String(accountId)}::`;
}

export function buildDraftRecordKey(
	origin: string,
	accountId: string | number,
	draftId: string,
): string {
	return `${buildDraftNamespace(origin, accountId)}${draftId}`;
}

const accountWrites = new Map<string, Promise<void>>();

function queueAccountWrite<T>(
	namespace: string,
	write: () => Promise<T>,
): Promise<T> {
	const result = (accountWrites.get(namespace) ?? Promise.resolve()).then(
		write,
	);
	const done = result.then(
		() => {},
		() => {},
	);
	accountWrites.set(namespace, done);
	void done.then(() => {
		if (accountWrites.get(namespace) === done) accountWrites.delete(namespace);
	});
	return result;
}

export function createMemoryOfflineStore(): OfflineDraftStore {
	const map = new Map<string, OfflineDraftRecord>();
	return {
		async get(key) {
			const hit = map.get(key);
			return hit ? cloneRecord(hit) : null;
		},
		async put(record) {
			map.set(record.key, cloneRecord(record));
		},
		async delete(key) {
			map.delete(key);
		},
		async listByPrefix(prefix) {
			const out: OfflineDraftRecord[] = [];
			for (const [k, v] of map.entries()) {
				if (k.startsWith(prefix)) out.push(cloneRecord(v));
			}
			return out.sort(
				(a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
			);
		},
		async deleteByPrefix(prefix) {
			let removed = 0;
			for (const k of [...map.keys()]) {
				if (k.startsWith(prefix)) {
					map.delete(k);
					removed++;
				}
			}
			return removed;
		},
	};
}

function cloneRecord(record: OfflineDraftRecord): OfflineDraftRecord {
	const blobs: Record<string, OfflineMediaBlobRecord> = {};
	for (const [k, v] of Object.entries(record.blobs || {})) {
		blobs[k] = { ...v };
	}
	return {
		...record,
		draft: structuredClone(record.draft),
		blobs,
	};
}

export { createIndexedDbOfflineStore } from "./draft-persistence";

export function sanitizeDraftForStorage(
	draft: StudioComposerDraft,
): StudioComposerDraft {
	return {
		...structuredClone(draft),
		media: draft.media.map((m) => ({
			...m,
			// Never persist transient blob: URLs across reloads; they are recreated from stored blobs.
			previewUrl: m.previewUrl.startsWith("blob:") ? "" : m.previewUrl,
		})),
	};
}

export async function saveOfflineDraft(
	store: OfflineDraftStore,
	params: {
		origin: string;
		accountId: string | number;
		draftId: string;
		draft: StudioComposerDraft;
		deviceSync: DeviceSyncState;
		editingBaseRev?: number | null;
		files?: Map<string, File>;
		pendingPublishRequestId?: string;
		pendingWrite?: PendingWrite;
		publishIntent?: PublishIntent;
	},
): Promise<OfflineDraftRecord> {
	return queueAccountWrite(
		buildDraftNamespace(params.origin, params.accountId),
		async () => {
			const key = buildDraftRecordKey(
				params.origin,
				params.accountId,
				params.draftId,
			);
			const needsFiles = params.draft.media.some(
				(slot) =>
					!slot.mediaId &&
					!slot.isHistoricalLocal &&
					!params.files?.has(slot.id),
			);
			const existing = needsFiles ? await store.get(key) : null;
			const blobs: Record<string, OfflineMediaBlobRecord> = {};
			for (const slot of params.draft.media) {
				if (slot.mediaId || slot.isHistoricalLocal) continue;
				const file = params.files?.get(slot.id);
				if (file) {
					blobs[slot.id] = {
						slotId: slot.id,
						fileName: file.name,
						mime: file.type || slot.mime || "application/octet-stream",
						size: file.size,
						blob: file,
					};
				} else if (existing?.blobs?.[slot.id]) {
					blobs[slot.id] = existing.blobs[slot.id];
				}
			}
			const record: OfflineDraftRecord = {
				key,
				origin: params.origin,
				accountId: String(params.accountId),
				draftId: params.draftId,
				updatedAt: new Date().toISOString(),
				deviceSync: params.deviceSync,
				...(params.editingBaseRev !== undefined
					? { editingBaseRev: params.editingBaseRev }
					: {}),
				pendingPublishRequestId: params.pendingPublishRequestId,
				pendingWrite: params.pendingWrite,
				publishIntent: params.publishIntent,
				draft: sanitizeDraftForStorage(params.draft),
				blobs,
			};
			await store.put(record);
			return record;
		},
	);
}

export interface RestoredDraftResult {
	draft: StudioComposerDraft;
	recoveredFiles: Array<{ item: StudioMediaItem; file: File }>;
	missingSlots: StudioMediaItem[];
	deviceSync: DeviceSyncState;
	editingBaseRev?: number | null;
	pendingPublishRequestId?: string;
	pendingWrite?: PendingWrite;
	publishIntent?: PublishIntent;
	updatedAt: string;
}

export async function restoreOfflineDraft(
	store: OfflineDraftStore,
	origin: string,
	accountId: string | number,
	draftId: string,
	createUrl: (blob: Blob) => string = (b) =>
		typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
			? URL.createObjectURL(b)
			: "",
): Promise<RestoredDraftResult | null> {
	await accountWrites.get(buildDraftNamespace(origin, accountId));
	const key = buildDraftRecordKey(origin, accountId, draftId);
	const record = await store.get(key);
	if (!record) return null;
	const recoveredFiles: Array<{ item: StudioMediaItem; file: File }> = [];
	const missingSlots: StudioMediaItem[] = [];

	const restoredMedia: StudioMediaItem[] = record.draft.media.map((slot) => {
		if (slot.mediaId || slot.isHistoricalLocal) {
			return { ...slot };
		}
		const stored = record.blobs?.[slot.id];
		if (stored?.blob) {
			const file =
				typeof File !== "undefined"
					? new File([stored.blob], stored.fileName || slot.fileName, {
							type: stored.mime || slot.mime || "application/octet-stream",
						})
					: (stored.blob as unknown as File);
			const next: StudioMediaItem = {
				...slot,
				previewUrl: createUrl(stored.blob) || slot.previewUrl,
				uploadState: "local_only",
				uploadProgress: 0,
				uploadError: undefined,
			};
			recoveredFiles.push({ item: next, file });
			return next;
		}
		// Never silently drop unrecoverable images: keep exact slot position and prompt re-selection.
		const missing: StudioMediaItem = {
			...slot,
			uploadState: "failed",
			uploadProgress: 0,
			uploadError: "本机无法恢复原图，请原位重新选择图片",
		};
		missingSlots.push(missing);
		return missing;
	});

	const deviceSync: DeviceSyncState =
		missingSlots.length > 0
			? "needs_reupload"
			: recoveredFiles.length > 0 || record.deviceSync === "local_only"
				? "local_only"
				: "synced";

	return {
		draft: {
			...structuredClone(record.draft),
			media: restoredMedia,
			deviceSync,
		},
		recoveredFiles,
		missingSlots,
		deviceSync,
		...(record.editingBaseRev !== undefined
			? { editingBaseRev: record.editingBaseRev }
			: {}),
		pendingPublishRequestId: record.pendingPublishRequestId,
		pendingWrite: record.pendingWrite,
		publishIntent: record.publishIntent,
		updatedAt: record.updatedAt,
	};
}

export async function clearAccountOfflineDrafts(
	store: OfflineDraftStore,
	origin: string,
	accountId: string | number,
): Promise<number> {
	const namespace = buildDraftNamespace(origin, accountId);
	return queueAccountWrite(namespace, () => store.deleteByPrefix(namespace));
}

export interface ReconnectSyncOutcome {
	resumedUploads: number;
	syncedDraft: boolean;
	autoPublished: false;
	reconciledRequestId?: string;
}

/**
 * Reconnect handler (Plan §2.6):
 * - Resumes pending local uploads and draft save ONLY.
 * - NEVER auto-publishes.
 * - If a previous publish submission lost its HTTP receipt, reconciles via original requestId.
 */
export async function runReconnectDraftSync(options: {
	draft: StudioComposerDraft;
	recoveredFiles: Array<{ item: StudioMediaItem; file: File }>;
	pendingPublishRequestId?: string;
	resumeUploads: (
		entries: Array<{ item: StudioMediaItem; file: File }>,
	) => void;
	syncDraft: () => Promise<boolean>;
	reconcilePublish?: (requestId: string) => Promise<boolean>;
}): Promise<ReconnectSyncOutcome> {
	const pending = options.pendingPublishRequestId;
	const reconciled = pending && (await options.reconcilePublish?.(pending));
	let resumedUploads = 0;
	if (options.recoveredFiles.length > 0) {
		options.resumeUploads(options.recoveredFiles);
		resumedUploads = options.recoveredFiles.length;
	}
	let syncedDraft = false;
	if (
		(!pending || reconciled) &&
		options.draft.deviceSync === "local_only" &&
		(options.draft.content.trim() ||
			options.draft.media.length > 0 ||
			options.draft.bilibili)
	) {
		syncedDraft = await options.syncDraft();
	}
	return {
		resumedUploads,
		syncedDraft,
		autoPublished: false,
		...(reconciled ? { reconciledRequestId: pending } : {}),
	};
}

export function registerStudioServiceWorker(): void {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
		return;
	void navigator.serviceWorker
		.register("/sw.js", { scope: "/" })
		.catch(() => {});
}

export function notifyServiceWorkerSessionCleared(): void {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator))
		return;
	navigator.serviceWorker.controller?.postMessage({
		type: "STUDIO_CLEAR_SESSION",
	});
}

export function createStudioOfflineDrafts(store: OfflineDraftStore) {
	const draftId = "active";
	let version = 0;
	let pending = Promise.resolve();

	return {
		checkpoint(
			capture: () => Omit<
				Parameters<typeof saveOfflineDraft>[1],
				"origin" | "draftId"
			>,
			onSaved: (record: OfflineDraftRecord) => void,
			onFailure: () => void,
		) {
			const current = ++version;
			pending = saveOfflineDraft(store, {
				...capture(),
				origin: location.origin,
				draftId,
			}).then(
				(record) => {
					if (current === version) onSaved(record);
				},
				() => {
					if (current === version) onFailure();
				},
			);
			return pending;
		},
		invalidate() {
			version++;
		},
		wait() {
			return pending;
		},
		restore(accountId: number, preview: (blob: Blob) => string) {
			return restoreOfflineDraft(
				store,
				location.origin,
				accountId,
				draftId,
				preview,
			);
		},
		clear(accountId: number | string) {
			return clearAccountOfflineDrafts(store, location.origin, accountId);
		},
		reconnect({
			files,
			...options
		}: Omit<Parameters<typeof runReconnectDraftSync>[0], "recoveredFiles"> & {
			files: Map<string, File>;
		}) {
			return runReconnectDraftSync({
				...options,
				recoveredFiles: recoverableMediaFiles(options.draft.media, files),
			});
		},
	};
}
