import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	buildDraftNamespace,
	clearAccountOfflineDrafts,
	createMemoryOfflineStore,
	restoreOfflineDraft,
	runReconnectDraftSync,
	saveOfflineDraft,
} from "../client/studio-offline.js";
import type {
	StudioComposerDraft,
	StudioMediaItem,
} from "../client/studio-types.js";
import {
	isCacheableStaticRequest,
	isCacheableStaticResponse,
} from "../client/sw-policy.js";

const ORIGIN_A = "https://studio.example.test";
const ORIGIN_B = "https://other.example.test";

function mediaItem(
	overrides: Partial<StudioMediaItem> & { id: string },
): StudioMediaItem {
	return {
		fileName: `${overrides.id}.png`,
		alt: `alt-${overrides.id}`,
		size: 13,
		digest: "d".repeat(64),
		width: 10,
		height: 10,
		mime: "image/png",
		previewUrl: `blob:local/${overrides.id}`,
		gpsStripped: true,
		selectedIndex: 0,
		uploadState: "uploaded",
		uploadProgress: 100,
		attemptId: 1,
		...overrides,
	} as StudioMediaItem;
}

function composerDraft(
	media: StudioMediaItem[],
	overrides: Partial<StudioComposerDraft> = {},
): StudioComposerDraft {
	return {
		editingId: null,
		mode: "structured",
		isLegacyMixed: false,
		content: "草稿正文",
		location: "广州",
		pinned: false,
		topics: ["旅行"],
		refs: ["ref-1"],
		visibility: "public",
		displayTimeMode: "now",
		customDisplayTime: "",
		scheduledAt: "",
		media,
		bilibili: null,
		initialMediaOrder: media.map((item) => item.id),
		sortHistory: [],
		undoStack: [],
		redoStack: [],
		deviceSync: "local_only",
		lastSavedAt: null,
		autosaving: false,
		activeJobId: null,
		hasLiveVerifiedBase: false,
		...overrides,
	} as StudioComposerDraft;
}

test("断网/刷新恢复草稿：文字与图片顺序保持，Blob 恢复文件，缺失 Blob 原位 failed 与 needs_reupload", async () => {
	const store = createMemoryOfflineStore();
	const uploaded = mediaItem({
		id: "m-uploaded",
		mediaId: randomUUID(),
		previewUrl: "/__managed-media/abc/original",
		uploadState: "uploaded",
	});
	const pending = mediaItem({
		id: "m-pending",
		fileName: "pending.png",
		mime: "image/png",
		previewUrl: "blob:pending",
		uploadState: "local_only",
		uploadProgress: 0,
	});
	const missing = mediaItem({
		id: "m-missing",
		fileName: "missing.png",
		previewUrl: "blob:missing",
		uploadState: "local_only",
		uploadProgress: 0,
	});
	const draft = composerDraft([uploaded, pending, missing], {
		content: "断网草稿文字",
		location: "深圳",
		topics: ["恢复", "离线"],
		refs: ["ref-a", "ref-b"],
		visibility: "private",
		deviceSync: "local_only",
	});
	const files = new Map<string, File>([
		[
			"m-pending",
			new File(["pending-bytes"], "pending.png", { type: "image/png" }),
		],
	]);
	const saved = await saveOfflineDraft(store, {
		origin: ORIGIN_A,
		accountId: 7,
		draftId: "draft-1",
		draft,
		deviceSync: "local_only",
		files,
	});
	assert.ok(saved.blobs["m-pending"]);
	assert.equal(saved.blobs["m-missing"], undefined);
	assert.ok(!saved.blobs["m-uploaded"]);

	const previewCalls: Blob[] = [];
	const restored = await restoreOfflineDraft(
		store,
		ORIGIN_A,
		7,
		"draft-1",
		(blob) => {
			previewCalls.push(blob);
			return `blob:restored:${previewCalls.length}`;
		},
	);
	assert.ok(restored);
	assert.equal(restored!.draft.content, "断网草稿文字");
	assert.equal(restored!.draft.location, "深圳");
	assert.deepEqual(restored!.draft.topics, ["恢复", "离线"]);
	assert.deepEqual(restored!.draft.refs, ["ref-a", "ref-b"]);
	assert.equal(restored!.draft.visibility, "private");
	assert.deepEqual(
		restored!.draft.media.map((item) => item.id),
		["m-uploaded", "m-pending", "m-missing"],
	);
	const byId = new Map(restored!.draft.media.map((item) => [item.id, item]));
	assert.equal(byId.get("m-uploaded")!.mediaId, uploaded.mediaId);
	assert.equal(byId.get("m-uploaded")!.uploadState, "uploaded");

	const restoredPending = byId.get("m-pending")!;
	assert.equal(restoredPending.uploadState, "local_only");
	assert.equal(restoredPending.uploadProgress, 0);
	assert.equal(restoredPending.previewUrl, "blob:restored:1");
	assert.equal(restored!.recoveredFiles.length, 1);
	assert.equal(restored!.recoveredFiles[0].item.id, "m-pending");
	assert.equal(restored!.recoveredFiles[0].item.previewUrl, "blob:restored:1");
	assert.equal(restored!.recoveredFiles[0].file.name, "pending.png");
	assert.equal(restored!.recoveredFiles[0].file.type, "image/png");
	assert.equal(
		await restored!.recoveredFiles[0].file.text(),
		"pending-bytes",
	);

	const restoredMissing = byId.get("m-missing")!;
	assert.equal(restoredMissing.uploadState, "failed");
	assert.equal(restoredMissing.uploadProgress, 0);
	assert.ok(restoredMissing.uploadError);
	assert.equal(restored!.missingSlots.length, 1);
	assert.equal(restored!.missingSlots[0].id, "m-missing");
	assert.equal(restored!.draft.media[2].id, "m-missing");
	assert.equal(restored!.deviceSync, "needs_reupload");
	assert.equal(restored!.draft.deviceSync, "needs_reupload");
	assert.ok(!restored!.missingSlots.some((item) => item.id === "m-pending"));
});

test("离线草稿按站点、账号与草稿隔离，退出/换号彻底清除旧账号数据", async () => {
	const store = createMemoryOfflineStore();
	const save = (
		origin: string,
		accountId: number,
		draftId: string,
		content: string,
	) =>
		saveOfflineDraft(store, {
			origin,
			accountId,
			draftId,
			draft: composerDraft([mediaItem({ id: `m-${origin}-${accountId}-${draftId}` })], {
				content,
				deviceSync: "synced",
			}),
			deviceSync: "synced",
		});
	await save(ORIGIN_A, 7, "d1", "A-7-d1");
	await save(ORIGIN_A, 7, "d2", "A-7-d2");
	await save(ORIGIN_B, 7, "d1", "B-7-d1");
	await save(ORIGIN_A, 8, "d1", "A-8-d1");

	assert.equal((await restoreOfflineDraft(store, ORIGIN_A, 7, "d1"))!.draft.content, "A-7-d1");
	assert.equal((await restoreOfflineDraft(store, ORIGIN_A, 7, "d2"))!.draft.content, "A-7-d2");
	assert.equal((await restoreOfflineDraft(store, ORIGIN_B, 7, "d1"))!.draft.content, "B-7-d1");
	assert.equal((await restoreOfflineDraft(store, ORIGIN_A, 8, "d1"))!.draft.content, "A-8-d1");
	assert.equal(await restoreOfflineDraft(store, ORIGIN_B, 8, "d1"), null);
	assert.equal(await restoreOfflineDraft(store, ORIGIN_A, 7, "d-other"), null);
	assert.equal(await store.get(`${ORIGIN_B}::7::d1`) !== null, true);

	const removed = await clearAccountOfflineDrafts(store, ORIGIN_A, 7);
	assert.equal(removed, 2);
	assert.equal(await restoreOfflineDraft(store, ORIGIN_A, 7, "d1"), null);
	assert.equal(await restoreOfflineDraft(store, ORIGIN_A, 7, "d2"), null);
	assert.equal(
		(await store.listByPrefix(buildDraftNamespace(ORIGIN_A, 7))).length,
		0,
	);
	assert.equal((await restoreOfflineDraft(store, ORIGIN_B, 7, "d1"))!.draft.content, "B-7-d1");
	assert.equal((await restoreOfflineDraft(store, ORIGIN_A, 8, "d1"))!.draft.content, "A-8-d1");
});

test("恢复联网只续传草稿、同步草稿并核对丢失回执，autoPublished 恒为 false", async () => {
	const store = createMemoryOfflineStore();
	const uploaded = mediaItem({
		id: "m-uploaded",
		mediaId: randomUUID(),
		previewUrl: "/__managed-media/done/original",
		uploadState: "uploaded",
	});
	const pending = mediaItem({
		id: "m-pending",
		fileName: "recover.png",
		mime: "image/png",
		previewUrl: "blob:recover",
		uploadState: "local_only",
		uploadProgress: 0,
	});
	const requestId = randomUUID();
	const draft = composerDraft([uploaded, pending], {
		content: "待续传草稿",
		deviceSync: "local_only",
	});
	await saveOfflineDraft(store, {
		origin: ORIGIN_A,
		accountId: 7,
		draftId: "draft-reconnect",
		draft,
		deviceSync: "local_only",
		files: new Map<string, File>([
			[
				"m-pending",
				new File(["recover-bytes"], "recover.png", { type: "image/png" }),
			],
		]),
		pendingPublishRequestId: requestId,
	});
	const restored = await restoreOfflineDraft(store, ORIGIN_A, 7, "draft-reconnect");
	assert.ok(restored);
	assert.equal(restored!.deviceSync, "local_only");
	assert.equal(restored!.missingSlots.length, 0);
	assert.equal(restored!.pendingPublishRequestId, requestId);

	const resumed: Array<{ item: StudioMediaItem; file: File }> = [];
	let resumeCalls = 0;
	let syncCalls = 0;
	const reconciled: string[] = [];
	const outcome = await runReconnectDraftSync({
		draft: restored!.draft,
		recoveredFiles: restored!.recoveredFiles,
		pendingPublishRequestId: restored!.pendingPublishRequestId,
		resumeUploads(entries) {
			resumeCalls++;
			resumed.push(...entries);
		},
		async syncDraft() {
			syncCalls++;
			return true;
		},
		async reconcilePublish(id) {
			reconciled.push(id);
			return true;
		},
	});
	assert.equal(resumeCalls, 1);
	assert.equal(resumed.length, 1);
	assert.equal(resumed[0].item.id, "m-pending");
	assert.equal(await resumed[0].file.text(), "recover-bytes");
	assert.equal(syncCalls, 1);
	assert.deepEqual(reconciled, [requestId]);
	assert.equal(outcome.resumedUploads, 1);
	assert.equal(outcome.syncedDraft, true);
	assert.strictEqual(outcome.autoPublished, false);
	assert.equal(outcome.reconciledRequestId, requestId);
});

test("PWA SW 缓存白名单：仅同源 GET 静态资源，拒绝私有接口/凭据/敏感查询/危险响应", () => {
	const allowed = [
		"/assets/app-abc.js",
		"/assets/style.css",
		"/assets/misans.woff2",
		"/studio.webmanifest",
		"/studio-icon.svg",
	];
	const contentType = (path: string) =>
		path.endsWith(".webmanifest")
			? "application/manifest+json; charset=utf-8"
			: path.endsWith(".js")
				? "text/javascript; charset=utf-8"
				: path.endsWith(".css")
					? "text/css; charset=utf-8"
					: path.endsWith(".woff2")
						? "font/woff2"
						: "image/svg+xml";
	for (const path of allowed) {
		const request = {
			url: new URL(path, ORIGIN_A).href,
			method: "GET",
			headers: new Headers(),
		};
		assert.equal(isCacheableStaticRequest(request, ORIGIN_A), true, path);
		const response = {
			status: 200,
			type: "basic",
			headers: new Headers({
				"content-type": contentType(path),
				"cache-control": "public, max-age=31536000, immutable",
			}),
		};
		assert.equal(
			isCacheableStaticResponse(request, response, ORIGIN_A),
			true,
			`${path} response`,
		);
	}

	const rejected = [
		"/api/studio/dynamics",
		"/api/me",
		"/api/library/123/original",
		"/api/previews/1/index.html",
		"/__managed-media/123/original",
		"/__admin_media/123/hd.avif",
	];
	for (const path of rejected) {
		const request = {
			url: `${ORIGIN_A}${path}`,
			method: "GET",
			headers: new Headers(),
		};
		assert.equal(isCacheableStaticRequest(request, ORIGIN_A), false, path);
		assert.equal(
			isCacheableStaticResponse(
				request,
				{
					status: 200,
					type: "basic",
					headers: new Headers({ "content-type": "text/javascript" }),
				},
				ORIGIN_A,
			),
			false,
			`${path} response`,
		);
	}

	const allowedUrl = `${ORIGIN_A}/assets/app-abc.js`;
	assert.equal(
		isCacheableStaticRequest(
			{
				url: allowedUrl,
				method: "GET",
				headers: new Headers({ authorization: "Bearer secret" }),
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticRequest(
			{
				url: allowedUrl,
				method: "GET",
				headers: { Authorization: "Bearer secret" },
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticRequest(
			{
				url: `${allowedUrl}?token=secret`,
				method: "GET",
				headers: new Headers(),
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticRequest(
			{
				url: "https://other.example.test/assets/app-abc.js",
				method: "GET",
				headers: new Headers(),
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticRequest(
			{
				url: allowedUrl,
				method: "POST",
				headers: new Headers(),
			},
			ORIGIN_A,
		),
		false,
	);

	const request = {
		url: allowedUrl,
		method: "GET",
		headers: new Headers(),
	};
	assert.equal(
		isCacheableStaticResponse(
			request,
			{
				status: 200,
				type: "basic",
				headers: new Headers({
					"content-type": "text/javascript",
					"set-cookie": "session=secret",
				}),
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticResponse(
			request,
			{
				status: 200,
				type: "basic",
				headers: new Headers({
					"content-type": "text/javascript",
					"cache-control": "private, max-age=60",
				}),
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticResponse(
			request,
			{
				status: 200,
				type: "basic",
				headers: new Headers({
					"content-type": "text/html; charset=utf-8",
					"cache-control": "public",
				}),
			},
			ORIGIN_A,
		),
		false,
	);
	assert.equal(
		isCacheableStaticResponse(
			request,
			{
				status: 404,
				type: "basic",
				headers: new Headers({ "content-type": "text/javascript" }),
			},
			ORIGIN_A,
		),
		false,
	);
});
