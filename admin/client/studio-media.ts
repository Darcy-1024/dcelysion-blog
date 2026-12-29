import type {
	StudioComposerDraft,
	StudioDuplicateGroup,
	StudioMediaItem,
	StudioMediaLeaveStatus,
} from "./studio-types";

const collator = new Intl.Collator("zh-CN", {
	numeric: true,
	sensitivity: "base",
});
let mediaSequence = 0;

function nextMediaId(): string {
	return `media-${Date.now().toString(36)}-${++mediaSequence}`;
}

export function makeLocalSvgThumb(
	label: string,
	subtitle: string,
	hue: number,
	width = 640,
	height = 480,
): string {
	const escapeXml = (value: string) =>
		value.replace(
			/[&<>"']/g,
			(char) =>
				({
					"&": "&amp;",
					"<": "&lt;",
					">": "&gt;",
					'"': "&quot;",
					"'": "&apos;",
				})[char]!,
		);
	const color = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 0;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 640 480" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${color}, 48%, 89%)"/><stop offset="1" stop-color="hsl(${(color + 35) % 360}, 45%, 72%)"/></linearGradient></defs>
<rect width="640" height="480" fill="url(#g)"/><circle cx="530" cy="90" r="155" fill="white" opacity=".22"/>
<path d="M0 390Q150 215 320 350T640 250V480H0Z" fill="white" opacity=".26"/>
<g fill="hsl(${color}, 35%, 24%)" font-family="sans-serif" text-anchor="middle"><text x="320" y="235" font-size="32" font-weight="600">${escapeXml(label)}</text><text x="320" y="272" font-size="18">${escapeXml(subtitle)}</text></g></svg>`;
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function naturalSortMedia(items: StudioMediaItem[]): StudioMediaItem[] {
	return [...items].sort((a, b) => collator.compare(a.fileName, b.fileName));
}

export function sortMediaByExif(items: StudioMediaItem[]): StudioMediaItem[] {
	return [...items].sort((a, b) => {
		const aTime = Date.parse(a.exifTime ?? "");
		const bTime = Date.parse(b.exifTime ?? "");
		const aValid = Number.isFinite(aTime);
		const bValid = Number.isFinite(bTime);
		if (aValid && bValid)
			return aTime - bTime || a.selectedIndex - b.selectedIndex;
		if (aValid !== bValid) return aValid ? -1 : 1;
		return a.selectedIndex - b.selectedIndex;
	});
}

export function sortMediaBySelection(
	items: StudioMediaItem[],
): StudioMediaItem[] {
	return [...items].sort((a, b) => a.selectedIndex - b.selectedIndex);
}

export function reverseMedia(items: StudioMediaItem[]): StudioMediaItem[] {
	return [...items].reverse();
}

export function restoreInitialOrder(
	items: StudioMediaItem[],
	initialIds: string[],
): StudioMediaItem[] {
	const positions = new Map(initialIds.map((id, index) => [id, index]));
	return [...items].sort(
		(a, b) =>
			(positions.get(a.id) ?? initialIds.length) -
			(positions.get(b.id) ?? initialIds.length),
	);
}

export function moveMediaItem(
	items: StudioMediaItem[],
	fromIndex: number,
	toIndex: number,
): StudioMediaItem[] {
	const result = [...items];
	if (
		!Number.isInteger(fromIndex) ||
		fromIndex < 0 ||
		fromIndex >= result.length ||
		!Number.isFinite(toIndex)
	)
		return result;
	const [item] = result.splice(fromIndex, 1);
	result.splice(
		Math.max(0, Math.min(result.length, Math.trunc(toIndex))),
		0,
		item,
	);
	return result;
}

export function moveSelectedMedia(
	items: StudioMediaItem[],
	selectedIds: Set<string> | string[],
	target: "start" | "end" | number,
): StudioMediaItem[] {
	const ids = new Set(selectedIds);
	const selected = items.filter((item) => ids.has(item.id));
	const remaining = items.filter((item) => !ids.has(item.id));
	const index =
		target === "start"
			? 0
			: target === "end"
				? remaining.length
				: Math.max(0, Math.min(remaining.length, Math.trunc(target) - 1));
	remaining.splice(index, 0, ...selected);
	return remaining;
}

export function toggleSelectRange(
	items: StudioMediaItem[],
	currentSelected: Set<string>,
	anchorId: string | null,
	targetId: string,
): Set<string> {
	const selected = new Set(currentSelected);
	const target = items.findIndex((item) => item.id === targetId);
	if (target < 0) return selected;
	const anchor = items.findIndex((item) => item.id === anchorId);
	if (anchor < 0) {
		if (selected.has(targetId)) selected.delete(targetId);
		else selected.add(targetId);
		return selected;
	}
	for (const item of items.slice(
		Math.min(anchor, target),
		Math.max(anchor, target) + 1,
	))
		selected.add(item.id);
	return selected;
}

export function invertSelection(
	items: StudioMediaItem[],
	currentSelected: Set<string>,
): Set<string> {
	return new Set(
		items
			.filter((item) => !currentSelected.has(item.id))
			.map((item) => item.id),
	);
}

export function findDuplicateGroups(items: StudioMediaItem[]): {
	groups: StudioDuplicateGroup[];
	duplicateIds: Set<string>;
	indexMap: Map<string, number[]>;
} {
	const byFingerprint = new Map<string, StudioDuplicateGroup>();
	for (const [index, item] of items.entries()) {
		if (!item.digest) continue;
		const key = JSON.stringify([item.digest, item.size]);
		let group = byFingerprint.get(key);
		if (!group) {
			group = {
				digest: item.digest,
				size: item.size,
				itemIds: [],
				indices: [],
			};
			byFingerprint.set(key, group);
		}
		group.itemIds.push(item.id);
		group.indices.push(index + 1);
	}
	const groups = [...byFingerprint.values()].filter(
		(group) => group.itemIds.length > 1,
	);
	const duplicateIds = new Set<string>();
	const indexMap = new Map<string, number[]>();
	for (const group of groups) {
		for (const id of group.itemIds) {
			duplicateIds.add(id);
			indexMap.set(id, [...group.indices]);
		}
	}
	return { groups, duplicateIds, indexMap };
}

export function getMediaLeaveStatus(
	items: StudioMediaItem[],
): StudioMediaLeaveStatus {
	const localOnlyCount = items.filter(
		(item) => item.uploadState === "local_only",
	).length;
	const uploadingCount = items.filter(
		(item) => item.uploadState === "uploading",
	).length;
	const failedCount = items.filter(
		(item) => item.uploadState === "failed",
	).length;
	const uploadedCount = items.filter(
		(item) => item.uploadState === "uploaded",
	).length;
	const blocking = localOnlyCount + uploadingCount + failedCount > 0;
	const statusLabel =
		localOnlyCount + uploadingCount > 0
			? "正在上传，请勿关闭页面"
			: failedCount > 0
				? "有附件上传失败，请重试"
				: "已接管，可离开";
	return {
		blocking,
		localOnlyCount,
		uploadingCount,
		failedCount,
		uploadedCount,
		statusLabel,
		detail: `已上传 ${uploadedCount}/${items.length}，待上传 ${localOnlyCount}，上传中 ${uploadingCount}，失败 ${failedCount}`,
	};
}

export function createSimulatedBatchItems(
	count = 32,
	startIndex = 0,
): StudioMediaItem[] {
	const takenAt = Date.now() - 86_400_000;
	return Array.from({ length: count }, (_, offset) => {
		const index = startIndex + offset;
		const fileName = `shot_${index + 1}.jpg`;
		const fingerprintIndex =
			count > 1 && offset === count - 1 ? startIndex : index;
		const width = 1200;
		const height = 900;
		return {
			id: nextMediaId(),
			fileName,
			alt: "",
			size: 180_000 + fingerprintIndex * 1024,
			digest: `simulated-${fingerprintIndex}`,
			width,
			height,
			mime: "image/jpeg",
			previewUrl: makeLocalSvgThumb(
				fileName,
				`${width} × ${height}`,
				fingerprintIndex * 37,
			),
			exifTime: new Date(takenAt + (count - 1 - offset) * 60_000).toISOString(),
			gpsStripped: true,
			selectedIndex: index,
			uploadState: "local_only",
			uploadProgress: 0,
			attemptId: 0,
		};
	});
}

export function createUploadSimulator(options: {
	concurrency?: number;
	onUpdate: (itemId: string, patch: Partial<StudioMediaItem>) => void;
	onCompleteOrder?: (itemId: string, order: number) => void;
	failIds?: Set<string>;
}): {
	enqueue(items: StudioMediaItem[]): void;
	retry(item: StudioMediaItem): void;
	cancel(): void;
} {
	type Task = { item: StudioMediaItem; attemptId: number; retry: boolean };
	const concurrency = Number.isFinite(options.concurrency)
		? Math.max(1, Math.trunc(options.concurrency!))
		: 4;
	const queue: Task[] = [];
	const active = new Map<
		string,
		{ task: Task; timer: ReturnType<typeof setTimeout> }
	>();
	const attempts = new Map<string, number>();
	const completed = new Set<string>();
	let completionOrder = 0;
	let sequence = 0;

	function pump(): void {
		while (active.size < concurrency && queue.length > 0) {
			const task = queue.shift()!;
			const { item, attemptId } = task;
			const id = item.id;
			const delay = [620, 240, 480, 340][sequence++ % 4];
			const isCurrent = () =>
				active.get(id)?.task === task && attempts.get(id) === attemptId;
			const timer = setTimeout(
				() => {
					if (!isCurrent()) return;
					const finish = setTimeout(
						() => {
							if (!isCurrent()) return;
							active.delete(id);
							if (!task.retry && options.failIds?.has(id)) {
								options.onUpdate(id, {
									attemptId,
									uploadState: "failed",
									uploadProgress: 50,
									uploadError: "模拟上传失败，请重试",
								});
							} else {
								completed.add(id);
								const order = ++completionOrder;
								options.onUpdate(id, {
									attemptId,
									uploadState: "uploaded",
									uploadProgress: 100,
									uploadError: undefined,
									thumbUrl: item.thumbUrl ?? item.previewUrl,
									fullUrl: item.fullUrl ?? item.previewUrl,
								});
								if (attempts.get(id) === attemptId)
									options.onCompleteOrder?.(id, order);
							}
							pump();
						},
						delay - Math.floor(delay / 2),
					);
					active.set(id, { task, timer: finish });
					options.onUpdate(id, { attemptId, uploadProgress: 50 });
				},
				Math.floor(delay / 2),
			);
			active.set(id, { task, timer });
			options.onUpdate(id, {
				attemptId,
				uploadState: "uploading",
				uploadProgress: 0,
				uploadError: undefined,
			});
		}
	}

	function add(item: StudioMediaItem, retry: boolean): void {
		if (item.uploadState === "uploaded" || completed.has(item.id)) return;
		const attemptId = Math.max(item.attemptId, attempts.get(item.id) ?? 0) + 1;
		attempts.set(item.id, attemptId);
		queue.push({ item, attemptId, retry });
	}

	return {
		enqueue(items) {
			for (const item of items) {
				if (
					!active.has(item.id) &&
					!queue.some((task) => task.item.id === item.id)
				)
					add(item, false);
			}
			pump();
		},
		retry(item) {
			if (item.uploadState === "uploaded" || completed.has(item.id)) return;
			const existing = active.get(item.id);
			if (existing) clearTimeout(existing.timer);
			active.delete(item.id);
			const queuedIndex = queue.findIndex((task) => task.item.id === item.id);
			if (queuedIndex >= 0) queue.splice(queuedIndex, 1);
			add(item, true);
			pump();
		},
		cancel() {
			queue.length = 0;
			for (const { timer } of active.values()) clearTimeout(timer);
			active.clear();
			attempts.clear();
		},
	};
}

export async function createLocalMediaFromFile(
	file: File,
	selectedIndex: number,
	previewUrl: string,
): Promise<StudioMediaItem> {
	let digest = `${file.size}:${file.name}:${file.lastModified}`;
	let animatedUnsupported =
		/\.(gif|apng)$/i.test(file.name) || /image\/(gif|apng)/i.test(file.type);
	try {
		const bytes = await file.arrayBuffer();
		const signature = new Uint8Array(bytes);
		const view = new DataView(bytes);
		// WebP animation is signalled by the VP8X animation bit; APNG by an acTL chunk.
		if (
			signature.length >= 21 &&
			String.fromCharCode(...signature.slice(0, 4)) === "RIFF" &&
			String.fromCharCode(...signature.slice(8, 16)) === "WEBPVP8X"
		) {
			animatedUnsupported ||= (signature[20] & 2) !== 0;
		}
		if (
			signature.length >= 8 &&
			signature[0] === 137 &&
			String.fromCharCode(...signature.slice(1, 4)) === "PNG"
		) {
			for (let offset = 8; offset + 12 <= bytes.byteLength; ) {
				const length = view.getUint32(offset);
				const type = String.fromCharCode(
					...signature.slice(offset + 4, offset + 8),
				);
				if (type === "acTL") {
					animatedUnsupported = true;
					break;
				}
				if (type === "IDAT" || type === "IEND") break;
				offset += 12 + length;
			}
		}
		if (globalThis.crypto?.subtle) {
			const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
			digest = Array.from(new Uint8Array(hash), (byte) =>
				byte.toString(16).padStart(2, "0"),
			).join("");
		}
	} catch {
		// Some local browser contexts lack SubtleCrypto or readable file bytes.
	}
	let width = 0;
	let height = 0;
	try {
		if (typeof createImageBitmap === "function") {
			const bitmap = await createImageBitmap(file);
			width = bitmap.width;
			height = bitmap.height;
			bitmap.close();
		}
	} catch {
		// Unsupported image formats can still be represented by their original file metadata.
	}
	return {
		id: nextMediaId(),
		fileName: file.name,
		alt: "",
		size: file.size,
		digest,
		width,
		height,
		mime: file.type,
		previewUrl,
		gpsStripped: true,
		selectedIndex,
		uploadState: "local_only",
		uploadProgress: 0,
		attemptId: 0,
		animatedUnsupported,
	};
}

export type StudioMediaFile = { item: StudioMediaItem; file: File };

export function createStudioPreviewUrls() {
	const urls = new Set<string>();
	return {
		create(blob: Blob) {
			const url = URL.createObjectURL(blob);
			urls.add(url);
			return url;
		},
		release() {
			for (const url of urls) URL.revokeObjectURL(url);
			urls.clear();
		},
	};
}

export async function collectComposerMedia(
	files: FileList | File[],
	startIndex: number,
	preview: (file: File) => string,
	current: () => boolean,
) {
	const created: StudioMediaFile[] = [];
	for (const [index, file] of Array.from(files).entries()) {
		const item = await createLocalMediaFromFile(
			file,
			startIndex + index,
			preview(file),
		);
		if (!current()) return null;
		created.push({ item, file });
	}
	return created;
}

export function appendComposerMedia(
	draft: StudioComposerDraft,
	items: StudioMediaItem[],
): StudioComposerDraft {
	const media = [...draft.media, ...items];
	const initialMediaOrder = draft.initialMediaOrder.length
		? [...draft.initialMediaOrder, ...items.map((item) => item.id)]
		: media.map((item) => item.id);
	return { ...draft, media, initialMediaOrder };
}

export function patchComposerMedia(
	draft: StudioComposerDraft,
	itemId: string,
	patch: Partial<StudioMediaItem>,
) {
	if (!draft.media.some((item) => item.id === itemId)) return null;
	return {
		...draft,
		media: draft.media.map((item) =>
			item.id === itemId ? { ...item, ...patch } : item,
		),
	};
}

export function recoverableMediaFiles(
	media: StudioMediaItem[],
	files: Map<string, File>,
): StudioMediaFile[] {
	const recoverable: StudioMediaFile[] = [];
	for (const item of media) {
		const file = files.get(item.id);
		if (!item.mediaId && !item.isHistoricalLocal && file)
			recoverable.push({ item, file });
	}
	return recoverable;
}
