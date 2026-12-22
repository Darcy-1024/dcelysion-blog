<script lang="ts">
import { onDestroy, onMount, tick } from "svelte";
import logoDark from "../../cache/admin-assets/logo-dark.webp";
import logoLight from "../../cache/admin-assets/logo-light.webp";
import "./desk.css";
import "./workspace.css";
import "./DynamicStudio.css";
import Icon from "./Icon.svelte";
import StudioCard from "./StudioCard.svelte";
import StudioComposer from "./StudioComposer.svelte";
import StudioMediaOrganizer from "./StudioMediaOrganizer.svelte";
import StudioDialogs from "./StudioDialogs.svelte";
import {
	createLocalMediaFromFile,
	createSimulatedBatchItems,
	createUploadSimulator,
	getMediaLeaveStatus,
	makeLocalSvgThumb,
} from "./studio-media";
import {
	buildArticleDraftPreview,
	collectTopicStats,
	createDraftFromDynamic,
	createEmptyDraft,
	createPublishStepsForState,
	deviceSyncMeta,
	extractTopicsFromText,
	filterStudioDynamics,
	formatFullTime,
	hasUnpublishedChanges,
	isDynamicShareable,
	publishMeta,
	pushSortSnapshot,
	resolveDisplayTime,
	serializeComposerMarkdown,
	sourceHealthMeta,
	undoLastSort,
	validateComposerForPublish,
} from "./studio-state";
import { createMockDynamics, createMockPublishJobs } from "./studio-mock";
import {
	cancelStudioSchedule,
	createLiveMediaUploader,
	createRealTestBatchFiles,
	createStudioArticleDraft,
	createStudioDynamic,
	fetchAllStudioDynamics,
	fetchStudioBilibili,
	fetchStudioCleanup,
	fetchStudioDynamicDetail,
	fetchStudioJobs,
	fetchStudioMe,
	fetchStudioStatus,
	isStudioMockMode,
	loginStudio,
	logoutStudio,
	queueStudioPublishSnapshot,
	restoreStudioRevision,
	retryStudioJob,
	saveStudioDynamic,
	saveStudioManualBilibili,
	updateStudioDynamicState,
	verifyStudioDynamic,
	withdrawStudioDynamic,
	type StudioCleanupItem,
	type StudioSessionUser,
} from "./studio-api";
import {
	clearAccountOfflineDrafts,
	createIndexedDbOfflineStore,
	notifyServiceWorkerSessionCleared,
	registerStudioServiceWorker,
	restoreOfflineDraft,
	runReconnectDraftSync,
	saveOfflineDraft,
} from "./studio-offline";
import { ApiFailure } from "./request";
import { beginNavigationProgress } from "./workspace-state";
import type {
	BilibiliCardSnapshot,
	PublishPlan,
	StudioArticleDraftPreview,
	StudioComposerDraft,
	StudioDynamic,
	StudioFeedFilter,
	StudioMediaItem,
	StudioMoreTab,
	StudioNavSection,
	StudioPublishJob,
} from "./studio-types";

export let embedded = false;
export let embeddedUser: StudioSessionUser | null = null;
export let embeddedDark: boolean | undefined = undefined;
export let onexpired: () => void = () => {};

const initialDark =
	(localStorage.getItem("desk-theme") ||
		(matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light")) === "dark";
let localDark = initialDark;
let dark = embedded ? (embeddedDark ?? localDark) : localDark;
$: logo = dark ? logoDark : logoLight;
$: if (embedded) dark = embeddedDark ?? localDark;
$: if (!embedded && typeof document !== "undefined") {
	document.documentElement.classList.toggle("dark", dark);
	document.documentElement.dataset.theme = dark ? "dark" : "light";
}

function toggleTheme() {
	if (embedded) return;
	localDark = !localDark;
	dark = localDark;
	localStorage.setItem("desk-theme", localDark ? "dark" : "light");
}

let section: StudioNavSection = "feed";
let feedFilter: StudioFeedFilter = "all";
let moreTab: StudioMoreTab = "archived";
let moreExpanded = false;
let drawerOpen = false;
let mobileViewport = false;
let selectedTopic = "";
let searchQuery = "";
let searchOpen = false;
let listMenuOpen = false;
let demoOpen = false;
let searchInput: HTMLInputElement;
let searchTrigger: HTMLButtonElement;
let menuTrigger: HTMLButtonElement;
let previousSection: StudioNavSection = "feed";
let previousScroll = 0;
let toastUndo: (() => void) | null = null;
let demoBiliFailure = false;
let demoTrace = false;
async function toggleSearch(open: boolean) {
	searchOpen = open;
	if (!open) searchQuery = "";
	await tick();
	if (open) searchInput?.focus();
	else searchTrigger?.focus();
}
function handleShellClick(event: MouseEvent) {
	if (!listMenuOpen) return;
	const target = event.target as HTMLElement | null;
	if (!target) return;
	if (menuTrigger?.contains(target) || target.closest(".ds-more-menu")) return;
	listMenuOpen = false;
}

function handleShellKey(event: KeyboardEvent) {
	if (event.key !== "Escape" || dialogKind !== "none" || organizerOpen) return;
	if (searchOpen) void toggleSearch(false);
	else if (listMenuOpen) { listMenuOpen = false; menuTrigger?.focus(); }
	else if (drawerOpen) drawerOpen = false;
	else if (demoOpen) demoOpen = false;
}
function toggleBatch() {
	batchMode = !batchMode;
	listMenuOpen = false;
	if (!batchMode) selectedIds = new Set();
}


const mockMode = !embedded && isStudioMockMode();
const offlineStore = createIndexedDbOfflineStore();
const localFiles = new Map<string, File>();
let isOnline = typeof navigator === "undefined" ? true : navigator.onLine;
let sessionLocked = false;
let lockedAccountId: number | null = null;
let pendingPublishRequestId: string | undefined = undefined;
let cleanupItems: StudioCleanupItem[] = [];
let jobPollTimer: ReturnType<typeof setInterval> | undefined;
let liveUser: StudioSessionUser | null = null;
let liveAuthChecked = mockMode || embedded;
let liveLoading = !mockMode && !embedded;
let hasLoadedDynamics = mockMode;
let dynamicsLoadError = "";
const lastJobStates = new Map<string, string>();
let liveRequireTotp = false;
let loginIdentity = "";
let loginPassword = "";
let loginCode = "";
let loginError = "";
let loginBusy = false;
let editingBaseRev: number | null = null;
let composerDirty = false;
let editSessionId = 0;
let draftRevisionSeq = 0;
let accountEpoch = 0;
let inFlightSaveCount = 0;
let saveFailed = false;
let offlineWrites = Promise.resolve();
let liveOperationCount = 0;
let syncedEmbeddedUserId: number | null = null;

let composerExpanded = false;
let quickFocused = false;
let organizerOpen = false;
let draft: StudioComposerDraft = createEmptyDraft();
let dynamics: StudioDynamic[] = mockMode ? createMockDynamics() : [];
let jobs: StudioPublishJob[] = mockMode
	? createMockPublishJobs().map((job) => {
			const item = dynamics.find((entry) => entry.id === job.dynamicId && entry.currentRev === job.rev);
			return { ...job, snapshot: item ? structuredClone(item) : undefined };
		})
	: [];

let batchMode = false;
let selectedIds = new Set<string>();

let dialogKind:
	| "none"
	| "detail"
	| "revisions"
	| "confirm"
	| "publish"
	| "poster"
	| "article"
	| "comments" = "none";
let dialogTarget: StudioDynamic | null = null;
let dialogJob: StudioPublishJob | null = null;
let dialogArticle: StudioArticleDraftPreview | null = null;
let confirmTitle = "";
let confirmBody = "";
let confirmHint = "";
let confirmLabel = "确认";
let confirmDanger = false;
let confirmAction: (() => void) | null = null;

let toastText = "";
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let publishTimers: ReturnType<typeof setTimeout>[] = [];
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastCompletionTrace: string[] = [];
let failIds = new Set<string>();
const objectUrls = new Set<string>();

const uploader = createUploadSimulator({
	concurrency: 4,
	failIds,
	onUpdate: (itemId, patch) => {
		if (!draft.media.some((m) => m.id === itemId)) return;
		draft = {
			...draft,
			media: draft.media.map((m) => (m.id === itemId ? { ...m, ...patch } : m)),
		};
		if (patch.uploadState === "uploaded" || patch.uploadState === "failed") handleDraftChange(draft);
	},
	onCompleteOrder: (itemId, order) => {
		const hit = draft.media.find((m) => m.id === itemId);
		if (hit) lastCompletionTrace = [...lastCompletionTrace, `#${order}:${hit.fileName}`].slice(-8);
	},
});

function createLiveUploader() {
	const epoch = accountEpoch;
	return createLiveMediaUploader({
		concurrency: 4,
		onUpdate: (itemId, patch) => {
			if (epoch !== accountEpoch || !draft.media.some((m) => m.id === itemId)) return;
			draft = {
				...draft,
				media: draft.media.map((m) => (m.id === itemId ? { ...m, ...patch } : m)),
			};
			if (patch.uploadState === "uploaded" || patch.uploadState === "failed") {
				handleDraftChange(draft);
			}
		},
		onDuplicate: (itemId, matches) => {
			if (epoch !== accountEpoch) return;
			const hit = draft.media.find((m) => m.id === itemId);
			if (hit) {
				toast(`检测到重复图片「${hit.fileName}」（已有 ${matches.length} 条相同文件记录，可保留并分别编辑描述）`);
			}
		},
		onCompleteOrder: (itemId, order) => {
			if (epoch !== accountEpoch) return;
			const hit = draft.media.find((m) => m.id === itemId);
			if (hit) lastCompletionTrace = [...lastCompletionTrace, `#${order}:${hit.fileName}`].slice(-8);
		},
	});
}
let liveUploader = createLiveUploader();

function upsertLocalRecord(record: StudioDynamic) {
	const exists = dynamics.some((d) => d.id === record.id);
	dynamics = exists
		? dynamics.map((d) => (d.id === record.id ? record : d))
		: [record, ...dynamics];
	if (dialogTarget?.id === record.id) dialogTarget = record;
}

async function refreshLiveDynamics() {
	const epoch = accountEpoch;
	const endProgress = beginNavigationProgress();
	liveLoading = true;
	try {
		const records = await fetchAllStudioDynamics();
		if (epoch !== accountEpoch) return;
		dynamics = records;
		hasLoadedDynamics = true;
		dynamicsLoadError = "";
	} catch (cause) {
		if (epoch !== accountEpoch) return;
		const message = cause instanceof ApiFailure ? `加载动态失败（${cause.code}）` : "加载动态失败";
		if (!hasLoadedDynamics) dynamicsLoadError = message;
		toast(message);
	} finally {
		if (epoch === accountEpoch) liveLoading = false;
		endProgress();
	}
}

let jobsRefreshSeq = 0;
let jobsRefreshCount = 0;
async function refreshLiveJobsAndCleanup() {
	if (mockMode || !liveUser) return;
	const epoch = accountEpoch;
	const refreshSeq = ++jobsRefreshSeq;
	jobsRefreshCount++;
	try {
		const [jobList, cleanup] = await Promise.all([
			fetchStudioJobs(),
			fetchStudioCleanup().catch(() => [] as StudioCleanupItem[]),
		]);
		if (epoch !== accountEpoch || refreshSeq !== jobsRefreshSeq) return;
		const changedIds = new Set<string>();
		for (const job of jobList) {
			const previous = lastJobStates.get(job.id);
			if (previous !== undefined && previous !== job.state) changedIds.add(job.dynamicId);
		}
		lastJobStates.clear();
		for (const job of jobList) lastJobStates.set(job.id, job.state);
		jobs = jobList;
		cleanupItems = cleanup;
		if (dialogJob) {
			const freshJob = jobs.find((j) => j.id === dialogJob!.id);
			if (freshJob) dialogJob = freshJob;
		}
		const hasActive = jobs.some((j) =>
			["queued", "submitted", "deploying", "verifying", "withdrawing"].includes(j.state),
		);
		if (hasActive && !jobPollTimer) {
			jobPollTimer = setInterval(() => {
				if (!jobsRefreshCount) void refreshLiveJobsAndCleanup();
			}, 2500);
		} else if (!hasActive && jobPollTimer) {
			clearInterval(jobPollTimer);
			jobPollTimer = undefined;
		}
		await Promise.all([...changedIds].map(async (id) => {
			try {
				const record = await fetchStudioDynamicDetail(id);
				if (epoch === accountEpoch) upsertLocalRecord(record);
			} catch {
				// A single unavailable detail must not interrupt job polling.
			}
		}));
	} catch {
		// Ignore transient polling failures; user can retry or refresh.
	} finally {
		jobsRefreshCount--;
	}
}

function persistOfflineSnapshot(nextDraft = draft, syncState = nextDraft.deviceSync, baseRev = editingBaseRev) {
	if (mockMode || !liveUser) return;
	const params = {
		origin: location.origin,
		accountId: liveUser.id,
		draftId: "active",
		draft: structuredClone(nextDraft),
		deviceSync: syncState,
		editingBaseRev: baseRev,
		files: new Map(localFiles),
		pendingPublishRequestId,
	};
	offlineWrites = saveOfflineDraft(offlineStore, params).then(() => {}, () => {});
	return offlineWrites;
}

async function restoreAccountOfflineDraft(accountId: number) {
	if (mockMode) return;
	const epochBefore = accountEpoch;
	const sessionBefore = editSessionId;
	const seqBefore = draftRevisionSeq;
	const restored = await restoreOfflineDraft(
		offlineStore,
		location.origin,
		accountId,
		"active",
		(blob) => {
			const url = URL.createObjectURL(blob);
			objectUrls.add(url);
			return url;
		},
	);
	if (!restored) return;
	if (epochBefore !== accountEpoch || sessionBefore !== editSessionId || seqBefore !== draftRevisionSeq) return;
	if (!hasComposerPayload(restored.draft) && !restored.draft.editingId) return;
	resetDraftSession(
		restored.draft,
		restored.draft.editingId ? restored.editingBaseRev ?? null : null,
		restored.deviceSync !== "synced",
	);
	pendingPublishRequestId = restored.pendingPublishRequestId;
	for (const entry of restored.recoveredFiles) {
		localFiles.set(entry.item.id, entry.file);
	}
	if (restored.missingSlots.length > 0) {
		toast(`已恢复本地草稿，${restored.missingSlots.length} 张未传完图片需原位重新选择`);
	} else if (restored.deviceSync === "local_only") {
		toast("已从本机恢复未同步草稿（仅保存在此设备）");
	}
}

async function completeLiveAuth(user: StudioSessionUser) {
	const lastKey = "dc-studio-last-account";
	const prevAccount = localStorage.getItem(lastKey);
	if (liveUser?.id !== user.id) {
		resetEmbeddedSession();
	}
	const epoch = accountEpoch;
	await offlineWrites;
	if (epoch !== accountEpoch) return;
	if (prevAccount && prevAccount !== String(user.id)) {
		await clearAccountOfflineDrafts(offlineStore, location.origin, prevAccount);
		notifyServiceWorkerSessionCleared();
	}
	if (lockedAccountId !== null && lockedAccountId !== user.id) {
		await clearAccountOfflineDrafts(offlineStore, location.origin, lockedAccountId);
		notifyServiceWorkerSessionCleared();
	}
	if (epoch !== accountEpoch) return;
	localStorage.setItem(lastKey, String(user.id));
	liveUser = user;
	sessionLocked = false;
	lockedAccountId = null;
	await Promise.all([
		refreshLiveDynamics(),
		refreshLiveJobsAndCleanup(),
		restoreAccountOfflineDraft(user.id),
	]);
}

async function executeLiveLogout() {
	const oldId = liveUser?.id ?? lockedAccountId;
	resetEmbeddedSession();
	loginBusy = true;
	sessionLocked = false;
	lockedAccountId = null;
	try {
		await logoutStudio();
	} catch {
		// Always clear local readable private state even if logout request fails.
	}
	await offlineWrites;
	if (oldId !== null) {
		await clearAccountOfflineDrafts(offlineStore, location.origin, oldId);
	}
	notifyServiceWorkerSessionCleared();
	localStorage.removeItem("dc-studio-last-account");
	loginBusy = false;
	toast("已安全退出并清除本机私有草稿缓存");
}

function resetEmbeddedSession() {
	accountEpoch++;
	liveUploader.cancel();
	liveUploader = createLiveUploader();
	localFiles.clear();
	liveUser = null;
	dynamics = [];
	jobs = [];
	lastJobStates.clear();
	hasLoadedDynamics = mockMode;
	dynamicsLoadError = "";
	liveLoading = false;
	cleanupItems = [];
	resetDraftSession(createEmptyDraft(), null);
	dialogKind = "none";
	dialogTarget = null;
	dialogJob = null;
	dialogArticle = null;
	organizerOpen = false;
	selectedIds = new Set();
	toastUndo = null;
	clearInterval(jobPollTimer);
	jobPollTimer = undefined;
}

function requestLiveLogout() {
	const hasUnsynced =
		draft.deviceSync !== "synced" &&
		(Boolean(draft.content.trim()) || draft.media.length > 0 || Boolean(draft.bilibili));
	if (hasUnsynced || leaveStatus.blocking) {
		openConfirm({
			title: "退出前存在未同步内容",
			body: "当前设备上仍有未同步到服务端的草稿或未上传完成的图片。退出登录将清除本机可读取的私有草稿数据。",
			hint: "如需保留，请先取消退出并等待草稿同步完成。",
			label: "确认退出并清除本机数据",
			danger: true,
			action: () => void executeLiveLogout(),
		});
		return;
	}
	void executeLiveLogout();
}

async function handleLiveLogin(event: SubmitEvent) {
	event.preventDefault();
	if (loginBusy) return;
	loginBusy = true;
	loginError = "";
	try {
		const user = await loginStudio(loginIdentity.trim(), loginPassword, loginCode.trim());
		loginPassword = "";
		loginCode = "";
		await completeLiveAuth(user);
	} catch (cause) {
		loginError = cause instanceof ApiFailure ? cause.message : "登录失败，请检查账号或密码";
	} finally {
		loginBusy = false;
	}
}

async function handleLiveBilibiliFetch(bvid: string): Promise<BilibiliCardSnapshot> {
	if (demoBiliFailure) {
		return {
			bvid,
			url: `https://www.bilibili.com/video/${bvid}/`,
			title: "",
			author: "",
			cover: "",
			duration: "",
			fetchState: "failed",
			fetchError: "已开启抓取失败演示，请手动填写标题或关闭演示开关后重试",
			manual: true,
		};
	}
	try {
		return await fetchStudioBilibili(bvid);
	} catch {
		return {
			bvid,
			url: `https://www.bilibili.com/video/${bvid}/`,
			title: "",
			author: "",
			cover: "",
			duration: "",
			fetchState: "failed",
			fetchError: "服务端抓取失败，请重试或手动填写卡片信息",
			manual: true,
		};
	}
}

$: if (embedded) {
	const nextEmbeddedId = embeddedUser?.id ?? null;
	if (nextEmbeddedId !== syncedEmbeddedUserId) {
		syncedEmbeddedUserId = nextEmbeddedId;
		if (embeddedUser) void completeLiveAuth(embeddedUser);
		else resetEmbeddedSession();
	}
}

$: topicStats = collectTopicStats(dynamics);
$: topicNames = topicStats.map((t) => t.topic);
$: draftCount = dynamics.filter(
	(d) => d.managementState === "normal" && (d.publishState === "unpublished" || hasUnpublishedChanges(d)),
).length;
$: scheduledCount = dynamics.filter(
	(d) => d.managementState === "normal" && d.publishPlan === "scheduled" && d.publishState === "queued" && Boolean(d.scheduledAt),
).length;
$: archivedCount = dynamics.filter((d) => d.managementState === "archived").length;
$: trashCount = dynamics.filter((d) => d.managementState === "trash").length;
$: filteredDynamics = filterStudioDynamics(dynamics, {
	section: section === "topics" ? "feed" : section,
	feedFilter,
	moreTab,
	topic: selectedTopic,
	search: searchQuery,
}).sort((a, b) => {
	if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
	return Date.parse(b.displayTime) - Date.parse(a.displayTime);
});
$: leaveStatus = getMediaLeaveStatus(draft.media);
$: pageTitle =
	section === "compose"
		? "写动态"
		: section === "drafts"
			? "草稿箱"
			: section === "topics"
				? "话题"
				: section === "more"
					? moreTab === "archived"
						? "已归档"
						: moreTab === "trash"
							? "回收站"
							: "发布记录"
					: "我的动态";
$: syncMeta = deviceSyncMeta(draft.deviceSync);
$: composerSaveState = (
	inFlightSaveCount > 0 || draft.autosaving ? "saving"
		: saveFailed ? "failed"
		: !hasComposerPayload(draft) && !composerDirty && !draft.editingId ? "idle"
		: draft.deviceSync === "synced" && !composerDirty ? "saved"
		: "local"
) as "idle" | "saving" | "saved" | "local" | "failed";

function toast(text: string, undo: (() => void) | null = null) {
	toastText = text;
	toastUndo = undo;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => { toastText = ""; toastUndo = null; }, undo ? 8000 : 2800);
}

function navigate(next: StudioNavSection) {
	drawerOpen = false;
	if (next === "compose") { expandComposer(); return; }
	if (next === "more") {
		moreExpanded = true;
	}
	if (section === "compose") {
		// Keep all in-progress composer state intact when switching back to timeline!
		composerExpanded = false;
	}
	section = next;
	if (next !== "feed") batchMode = false;
	window.scrollTo(0, 0);
}

function openMore(tab: StudioMoreTab) {
	drawerOpen = false;
	moreExpanded = true;
	moreTab = tab;
	section = "more";
	composerExpanded = false;
	batchMode = false;
	window.scrollTo(0, 0);
}

function expandComposer() {
	if (section !== "compose") {
		previousSection = section;
		previousScroll = window.scrollY;
	}
	composerExpanded = true;
	section = "compose";
	window.scrollTo(0, 0);
}

function collapseComposer() {
	composerExpanded = false;
	if (section === "compose") {
		section = previousSection;
		void tick().then(() => window.scrollTo(0, previousScroll));
	}
}

function resetDraftSession(nextDraft: StudioComposerDraft, nextBaseRev: number | null, dirty = false) {
	clearTimeout(autosaveTimer);
	saveFailed = false;
	pendingPublishRequestId = undefined;
	editSessionId++;
	draftRevisionSeq++;
	draft = { ...nextDraft, autosaving: false };
	editingBaseRev = nextBaseRev;
	composerDirty = dirty;
}

function handleDraftChange(next: StudioComposerDraft) {
	draftRevisionSeq++;
	composerDirty = true;
	saveFailed = false;
	draft = { ...next, deviceSync: "local_only", autosaving: true };
	clearTimeout(autosaveTimer);
	void persistOfflineSnapshot(draft, "local_only", editingBaseRev);
	const sid = editSessionId;
	const seq = draftRevisionSeq;
	const epoch = accountEpoch;
	autosaveTimer = setTimeout(() => {
		if (sid !== editSessionId || seq !== draftRevisionSeq || epoch !== accountEpoch) return;
		const nextSync = mockMode && isOnline && !getMediaLeaveStatus(draft.media).blocking ? "synced" : "local_only";
		draft = {
			...draft,
			autosaving: false,
			deviceSync: nextSync,
			lastSavedAt: new Date().toISOString(),
		};
		void persistOfflineSnapshot(draft, nextSync, editingBaseRev);
	}, 450);
}

function handleBilibiliResult(loading: BilibiliCardSnapshot, result: BilibiliCardSnapshot) {
	if (draft.bilibili === loading) handleDraftChange({ ...draft, bilibili: result });
}

async function handleAddFiles(files: FileList | File[]) {
	const session = editSessionId;
	const epoch = accountEpoch;
	const list = Array.from(files);
	const startIndex = draft.media.length;
	const created: Array<{ item: StudioMediaItem; file: File }> = [];
	for (let i = 0; i < list.length; i++) {
		const file = list[i];
		const url = URL.createObjectURL(file);
		objectUrls.add(url);
		const item = await createLocalMediaFromFile(file, startIndex + i, url);
		created.push({ item, file });
	}
	if (session !== editSessionId || epoch !== accountEpoch || !created.length) return;
	const items = created.map((c) => c.item);
	const nextMedia = [...draft.media, ...items];
	const nextInitial = draft.initialMediaOrder.length
		? [...draft.initialMediaOrder, ...items.map((c) => c.id)]
		: nextMedia.map((m) => m.id);
	if (!mockMode) for (const entry of created) localFiles.set(entry.item.id, entry.file);
	handleDraftChange({ ...draft, media: nextMedia, initialMediaOrder: nextInitial });
	if (mockMode) {
		uploader.enqueue(items);
		toast(`已添加 ${items.length} 张图片，本地缩略图已就绪，后台乱序模拟上传中`);
	} else {
		if (isOnline) {
			liveUploader.enqueueFiles(created);
			toast(`已添加 ${items.length} 张图片，正在排队上传并异步转码双档 AVIF`);
		} else {
			toast(`当前离线：${items.length} 张图片已暂存本机，恢复联网后将自动续传`);
		}
	}
}

async function handleAddSimulatedBatch() {
	if (!mockMode) {
		const session = editSessionId;
		const epoch = accountEpoch;
		const files = await createRealTestBatchFiles(32);
		if (session !== editSessionId || epoch !== accountEpoch) return;
		lastCompletionTrace = [];
		await handleAddFiles(files);
		return;
	}
	const batch = createSimulatedBatchItems(32, draft.media.length);
	// Force one deterministic upload failure (item #10) to demonstrate per-item retry.
	if (batch[9]) failIds.add(batch[9].id);
	// Mark one item as animated warning demo.
	if (batch[14]) batch[14].animatedUnsupported = true;
	const nextMedia = [...draft.media, ...batch];
	const nextInitial = draft.initialMediaOrder.length
		? [...draft.initialMediaOrder, ...batch.map((c) => c.id)]
		: nextMedia.map((m) => m.id);
	handleDraftChange({ ...draft, media: nextMedia, initialMediaOrder: nextInitial });
	lastCompletionTrace = [];
	uploader.enqueue(batch);
	toast("已注入 32 张模拟图（含 1 组重复图、1 张待重试失败图、乱序上传完成中）");
}

function handleRetryMedia(item: StudioMediaItem) {
	failIds.delete(item.id);
	if (mockMode) uploader.retry(item);
	else liveUploader.retry(item);
	toast(`正在重试上传 ${item.fileName}`);
}

async function handleReplaceItem(itemId: string, file?: File) {
	const session = editSessionId;
	const epoch = accountEpoch;
	let idx = draft.media.findIndex((m) => m.id === itemId);
	if (idx < 0) return;
	const prev = draft.media[idx];
	let replacement: StudioMediaItem;
	if (file) {
		const url = URL.createObjectURL(file);
		objectUrls.add(url);
		replacement = await createLocalMediaFromFile(file, prev.selectedIndex, url);
		if (session !== editSessionId || epoch !== accountEpoch) return;
		idx = draft.media.findIndex((m) => m.id === itemId);
		if (idx < 0) return;
		replacement.alt = draft.media[idx].alt;
	} else {
		replacement = {
			...prev,
			id: `media-replace-${Date.now().toString(36)}`,
			fileName: `${prev.fileName.replace(/\.[^.]+$/, "")}-v2.jpg`,
			previewUrl: makeLocalSvgThumb("已替换", `#${idx + 1}`, 210),
			uploadState: "local_only",
			uploadProgress: 0,
			uploadError: undefined,
			attemptId: 0,
		};
	}
	const nextMedia = [...draft.media];
	nextMedia[idx] = replacement;
	if (!mockMode && file) localFiles.set(replacement.id, file);
	handleDraftChange({
		...draft,
		media: nextMedia,
		initialMediaOrder: draft.initialMediaOrder.map((id) => (id === itemId ? replacement.id : id)),
	});
	if (mockMode) uploader.enqueue([replacement]);
	else if (file) {
		if (isOnline) liveUploader.enqueueFiles([{ item: replacement, file }]);
	}
	toast(`已原位替换第 ${idx + 1} 张图片，位置顺序保持不变`);
}

function handleCommitOrder(next: StudioMediaItem[], label: string) {
	const withSnapshot = pushSortSnapshot(draft, label);
	const current = new Map(draft.media.map((item) => [item.id, item]));
	handleDraftChange({ ...withSnapshot, media: next.map((item) => current.get(item.id) ?? item) });
	toast(`已执行：${label}`);
}

function handleUndoSort() {
	handleDraftChange(undoLastSort(draft));
	toast("已撤销上一次排序");
}

function handleUpdateAlt(itemId: string, alt: string) {
	handleDraftChange({
		...draft,
		media: draft.media.map((m) => (m.id === itemId ? { ...m, alt } : m)),
	});
}

function handleRemoveMedia(itemId: string) {
	handleRemoveSelectedMedia(new Set([itemId]));
}

function handleRemoveSelectedMedia(ids: Set<string>) {
	const before = draft.media;
	const capturedSessionId = editSessionId;
	const capturedEpoch = accountEpoch;
	handleDraftChange({ ...draft, media: before.filter((item) => !ids.has(item.id)) });
	toast("已移除 " + ids.size + " 张图片", () => {
		if (capturedSessionId !== editSessionId || capturedEpoch !== accountEpoch) return;
		const current = new Map(draft.media.map((item) => [item.id, item]));
		const restored = before.filter((item) => ids.has(item.id) || current.has(item.id)).map((item) => current.get(item.id) ?? item);
		const originalIds = new Set(before.map((item) => item.id));
		handleDraftChange({ ...draft, media: [...restored, ...draft.media.filter((item) => !originalIds.has(item.id))] });
		for (const item of restored) {
			if (!ids.has(item.id) || item.uploadState === "uploaded") continue;
			if (mockMode) uploader.retry(item);
			else if (isOnline && !item.mediaId && !item.isHistoricalLocal && localFiles.has(item.id)) {
				liveUploader.enqueueFiles([{ item, file: localFiles.get(item.id)! }]);
			}
		}
		toast("已恢复移除的图片");
	});
}

function upsertDynamicFromDraft(
	plan: PublishPlan,
	nextPublishState: StudioDynamic["publishState"],
): StudioDynamic {
	const now = new Date().toISOString();
	const mergedTopics = Array.from(new Set([...draft.topics, ...extractTopicsFromText(draft.content)]));
	const displayTime = resolveDisplayTime(draft);
	const markdown = serializeComposerMarkdown({ ...draft, topics: mergedTopics });
	const existing = draft.editingId ? dynamics.find((d) => d.id === draft.editingId) : undefined;
	if (existing) {
		const updated: StudioDynamic = {
			...existing,
			mode: draft.mode,
			isLegacyMixed: draft.isLegacyMixed,
			content: draft.content,
			markdown,
			location: draft.location,
			pinned: draft.pinned,
			topics: mergedTopics,
			refs: [...draft.refs],
			displayTime,
			displayTimeMode: draft.displayTimeMode,
			scheduledAt: nextPublishState === "unpublished" && existing.pendingRev ? existing.scheduledAt : plan === "scheduled" ? draft.scheduledAt : undefined,
			updatedAt: now,
			media: draft.media.map((m) => ({ ...m })),
			bilibili: draft.bilibili ? { ...draft.bilibili } : null,
			visibility: nextPublishState === "unpublished" && existing.publishState !== "unpublished" ? existing.visibility : draft.visibility,
			editState: nextPublishState === "unpublished" ? "dirty" : "clean",
			publishState: nextPublishState === "unpublished" ? existing.publishState : nextPublishState,
			publishPlan: nextPublishState === "unpublished" && existing.pendingRev ? existing.publishPlan : plan,
			deviceSync: "synced",
			currentRev: existing.currentRev + 1,
			pendingRev: nextPublishState === "unpublished" ? existing.pendingRev : existing.currentRev + 1,
			revisions: [
				{
					rev: existing.currentRev + 1,
					savedAt: now,
					summary: draft.content.slice(0, 60) || "更新动态",
					content: draft.content,
					mode: draft.mode,
					mediaCount: draft.media.length,
					visibility: draft.visibility,
					snapshotTag: nextPublishState === "unpublished" ? "manual" : "pending_publish",
				},
				...existing.revisions,
			],
		};
		dynamics = dynamics.map((d) => (d.id === existing.id ? updated : d));
		return updated;
	}
	const id = `dyn-${Date.now().toString(36)}`;
	const slug = `${now.slice(0, 10).replaceAll("-", "")}-${id.slice(-5)}`;
	const created: StudioDynamic = {
		id,
		slug,
		mode: draft.mode,
		isLegacyMixed: false,
		content: draft.content,
		markdown,
		location: draft.location,
		pinned: draft.pinned,
		topics: mergedTopics,
		refs: [...draft.refs],
		displayTime,
		displayTimeMode: draft.displayTimeMode,
		scheduledAt: plan === "scheduled" ? draft.scheduledAt : undefined,
		createdAt: now,
		updatedAt: now,
		media: draft.media.map((m) => ({ ...m })),
		bilibili: draft.bilibili ? { ...draft.bilibili } : null,
		visibility: draft.visibility,
		managementState: "normal",
		editState: nextPublishState === "unpublished" ? "dirty" : "clean",
		publishState: nextPublishState,
		publishPlan: plan,
		deviceSync: "synced",
		currentRev: 1,
		pendingRev: nextPublishState === "unpublished" ? undefined : 1,
		verifiedSnapshot: null,
		revisions: [
			{
				rev: 1,
				savedAt: now,
				summary: draft.content.slice(0, 60) || "新建动态",
				content: draft.content,
				mode: draft.mode,
				mediaCount: draft.media.length,
				visibility: draft.visibility,
				snapshotTag: nextPublishState === "unpublished" ? "manual" : "pending_publish",
			},
		],
		sourceReceipts: [],
		commentCount: 0,
		likeCount: 0,
	};
	dynamics = [created, ...dynamics];
	return created;
}

async function persistLiveDraft(autosave = false): Promise<StudioDynamic | null> {
	if (!liveUser || inFlightSaveCount > 0) return null;
	const sessionAtStart = editSessionId;
	const seqAtStart = draftRevisionSeq;
	const epochAtStart = accountEpoch;
	const snapshotDraft = structuredClone(draft);
	const cardAtStart = draft.bilibili;
	const baseRevAtStart = editingBaseRev;
	inFlightSaveCount++;
	saveFailed = false;
	liveOperationCount++;
	try {
		if (snapshotDraft.bilibili?.manual && snapshotDraft.bilibili.title.trim() && /^BV[0-9A-Za-z]{10}$/.test(snapshotDraft.bilibili.bvid)) {
			const savedCard = await saveStudioManualBilibili(snapshotDraft.bilibili);
			if (epochAtStart !== accountEpoch || sessionAtStart !== editSessionId) return null;
			if (draft.bilibili?.bvid === snapshotDraft.bilibili.bvid && draft.bilibili === cardAtStart) {
				draft = { ...draft, bilibili: savedCard };
			}
			snapshotDraft.bilibili = savedCard;
		}
		const displayTime = resolveDisplayTime(snapshotDraft);
		let existing = snapshotDraft.editingId ? dynamics.find((d) => d.id === snapshotDraft.editingId) : undefined;
		if (snapshotDraft.editingId && !existing) {
			existing = await fetchStudioDynamicDetail(snapshotDraft.editingId);
			if (epochAtStart !== accountEpoch) return null;
			upsertLocalRecord(existing);
		}
		if (epochAtStart !== accountEpoch || sessionAtStart !== editSessionId) return null;
		const saved = existing
			? await saveStudioDynamic(existing.id, baseRevAtStart ?? existing.currentRev, snapshotDraft, displayTime, autosave)
			: await createStudioDynamic(snapshotDraft, displayTime);
		if (epochAtStart !== accountEpoch) return null;
		upsertLocalRecord(saved);
		if (sessionAtStart !== editSessionId) return null;
		editingBaseRev = saved.currentRev;
		const unchanged = seqAtStart === draftRevisionSeq;
		if (unchanged) {
			clearTimeout(autosaveTimer);
			composerDirty = false;
			saveFailed = false;
		} else {
			composerDirty = true;
		}
		draft = {
			...draft,
			editingId: draft.editingId ?? saved.id,
			autosaving: unchanged ? false : draft.autosaving,
			deviceSync: unchanged && !getMediaLeaveStatus(draft.media).blocking ? "synced" : "local_only",
			lastSavedAt: saved.updatedAt,
		};
		void persistOfflineSnapshot(draft, draft.deviceSync, editingBaseRev);
		return saved;
	} catch (cause) {
		if (epochAtStart === accountEpoch && sessionAtStart === editSessionId) {
			saveFailed = true;
			toast(cause instanceof ApiFailure && cause.code.includes("CONFLICT")
				? "保存冲突：服务器上的动态已更新，请核对最新修订后重试"
				: cause instanceof ApiFailure ? `保存失败（${cause.code}），可重试` : "保存草稿失败，可重试");
		}
		return null;
	} finally {
		inFlightSaveCount--;
		liveOperationCount--;
	}
}

async function handleSaveDraft() {
	const sessionAtStart = editSessionId;
	const seqAtStart = draftRevisionSeq;
	if (!mockMode) {
		const saved = await persistLiveDraft(false);
		if (saved && sessionAtStart === editSessionId && seqAtStart === draftRevisionSeq) toast("已保存至服务器");
		return;
	}
	const saved = upsertDynamicFromDraft(
		draft.displayTimeMode === "scheduled" ? "scheduled" : "immediate",
		"unpublished",
	);
	if (sessionAtStart === editSessionId && seqAtStart === draftRevisionSeq) {
		editingBaseRev = saved.currentRev;
		clearTimeout(autosaveTimer);
		composerDirty = false;
		saveFailed = false;
		draft = { ...draft, editingId: saved.id, autosaving: false, deviceSync: getMediaLeaveStatus(draft.media).blocking ? "local_only" : "synced", lastSavedAt: saved.updatedAt };
		toast("已保存至服务器");
	}
}

async function handlePublish(plan: PublishPlan) {
	liveOperationCount++;
	try {
		const validation = validateComposerForPublish(draft, plan);
		if (!validation.ok) { toast(validation.blockers[0].message); return; }
		if (!draft.content.trim() && !draft.media.length && !draft.bilibili) {
			toast("请输入正文或添加图片、B 站视频");
			return;
		}
		if (leaveStatus.blocking) {
			toast(`${leaveStatus.statusLabel}，请等待传完或重试失败图片`);
			return;
		}
		const existing = draft.editingId ? dynamics.find((d) => d.id === draft.editingId) : undefined;
		if (!mockMode) {
			if (draft.visibility === "private") {
				const session = editSessionId;
				const seq = draftRevisionSeq;
				const epoch = accountEpoch;
				const saved = await persistLiveDraft(false);
				if (!saved || session !== editSessionId || seq !== draftRevisionSeq || epoch !== accountEpoch) return;
				let stateResult: StudioDynamic | null = null;
				if (saved.visibility === "public") {
					try {
						const res = await updateStudioDynamicState(saved.id, { action: "visibility", visibility: "private" });
						if (epoch !== accountEpoch) return;
						if (!("deleted" in res)) {
							upsertLocalRecord(res);
							stateResult = res;
						}
					} catch (cause) {
						if (epoch !== accountEpoch || session !== editSessionId) return;
						toast(cause instanceof ApiFailure ? `转为仅自己可见失败（${cause.code}）` : "转为仅自己可见失败");
						return;
					}
				}
				if (session !== editSessionId || seq !== draftRevisionSeq || epoch !== accountEpoch) return;
				resetDraftSession(createEmptyDraft(), null);
				void persistOfflineSnapshot();
				collapseComposer();
				toast(
					stateResult && ["withdrawing", "partial_withdrawn"].includes(stateResult.publishState)
						? "已发起撤回，双源确认下线后转为仅自己可见"
						: "已保存为仅自己可见",
				);
				return;
			}
			if (existing && ["withdrawing", "partial_withdrawn"].includes(existing.publishState)) {
				toast("请等待撤回核验完成");
				return;
			}
			if (existing && existing.visibility === "private" && draft.visibility === "public") {
				openConfirm({
					title: "确认从私密转为公开？",
					body: "该动态将改为公开并锁定待发布快照，进入发布队列后将推送主仓库并执行双源核验。",
					hint: "请确认正文与附件不含私有信息。",
					label: "确认公开并入队",
					danger: false,
					action: () => void executeLivePublish(plan, true),
				});
				return;
			}
			await executeLivePublish(plan, false);
			return;
		}
		if (draft.visibility === "private") {
			if (existing && (existing.verifiedSnapshot || ["partial_live", "deploying", "verifying", "pending_verify", "withdrawing", "partial_withdrawn"].includes(existing.publishState))) {
				openConfirm({ title: "转为仅自己可见？", body: "保存修改并撤回公开版本，双源确认下线后才转为私密。", label: "确认撤回", danger: true, action: () => {
					const saved = upsertDynamicFromDraft(plan, "unpublished");
					startWithdrawal(saved);
					resetDraftSession(createEmptyDraft(), null);
					collapseComposer();
				} });
			} else {
				const saved = upsertDynamicFromDraft(plan, "unpublished");
				cancelJobs(saved.id);
				dynamics = dynamics.map((item) => item.id === saved.id ? { ...item, visibility: "private", publishState: "unpublished", pendingRev: undefined } : item);
				resetDraftSession(createEmptyDraft(), null);
				collapseComposer();
				toast("已保存为仅自己可见");
			}
			return;
		}
		if (existing && ["withdrawing", "partial_withdrawn"].includes(existing.publishState)) { toast("请等待撤回核验完成"); return; }
		if (existing && existing.visibility === "private" && draft.visibility === "public") {
			openConfirm({
				title: "确认从私密转为公开？",
				body: "该动态将进入公开构建并同步至 Cloudflare 与 EdgeOne。",
				hint: "公开后所有访问者均可见正文、附件与时间；请确认不含私有信息。",
				label: "确认公开并发布",
				danger: false,
				action: () => executePublish(plan),
			});
			return;
		}
		executePublish(plan);
	} finally {
		liveOperationCount--;
	}
}

async function executeLivePublish(plan: PublishPlan, confirmPublic: boolean) {
	const session = editSessionId;
	const seq = draftRevisionSeq;
	const epoch = accountEpoch;
	const scheduledAt = draft.scheduledAt;
	liveOperationCount++;
	try {
		const saved = await persistLiveDraft(false);
		if (!saved || session !== editSessionId || seq !== draftRevisionSeq || epoch !== accountEpoch) return;
		let current = saved;
		const requestId = pendingPublishRequestId || crypto.randomUUID();
		pendingPublishRequestId = requestId;
		void persistOfflineSnapshot(draft, "local_only");
		try {
			if (confirmPublic && current.visibility === "private") {
				const res = await updateStudioDynamicState(current.id, {
					action: "visibility",
					visibility: "public",
					confirm: true,
				});
				if (epoch !== accountEpoch) return;
				if (!("deleted" in res)) {
					current = res;
					upsertLocalRecord(res);
				}
			}
			if (session !== editSessionId || seq !== draftRevisionSeq || epoch !== accountEpoch) return;
			const queued = await queueStudioPublishSnapshot(
				current.id,
				current.currentRev,
				plan,
				plan === "scheduled" ? scheduledAt : undefined,
				requestId,
			);
			if (epoch !== accountEpoch) return;
			if (session === editSessionId) pendingPublishRequestId = undefined;
			upsertLocalRecord(queued);
			await refreshLiveJobsAndCleanup();
			if (epoch !== accountEpoch || session !== editSessionId) return;
			if (seq !== draftRevisionSeq) {
				editingBaseRev = queued.currentRev;
				void persistOfflineSnapshot(draft, "local_only", editingBaseRev);
				toast("已入队，编辑器中的新修改仍保留在本机");
				return;
			}
			const matchedJob = jobs.find((j) => j.dynamicId === queued.id);
			const now = new Date().toISOString();
			const job: StudioPublishJob = matchedJob || {
				id: requestId,
				dynamicId: queued.id,
				title: queued.content.slice(0, 26) || queued.slug,
				kind: plan === "scheduled" ? "schedule" : "publish",
				state: queued.publishState,
				createdAt: now,
				updatedAt: now,
				scheduledFor: plan === "scheduled" ? queued.scheduledAt : undefined,
				rev: queued.currentRev,
				sources: queued.sourceReceipts.length
					? queued.sourceReceipts
					: [
							{ source: "cloudflare", label: "Cloudflare", state: "pending", detail: plan === "scheduled" ? "等待定时触发" : "等待串行发布与双源核验" },
							{ source: "edgeone", label: "EdgeOne", state: "pending", detail: plan === "scheduled" ? "等待定时触发" : "等待串行发布与双源核验" },
						],
				steps: createPublishStepsForState(queued.publishState, queued.media.length > 0),
			};
			if (!matchedJob) jobs = [job, ...jobs];
			dialogTarget = queued;
			dialogJob = job;
			dialogKind = "publish";
			resetDraftSession(createEmptyDraft(), null);
			localFiles.clear();
			void persistOfflineSnapshot();
			lastCompletionTrace = [];
			composerExpanded = false;
			section = "feed";
			toast(plan === "scheduled" ? "定时发布已预约并锁定快照" : "已接管并入队，可安全离开本页");
		} catch (cause) {
			if (epoch !== accountEpoch || session !== editSessionId) return;
			if (!(cause instanceof ApiFailure)) {
				toast("提交回执丢失：已保留请求标识，恢复网络后将按原标识核对，不会重复发布");
			} else {
				pendingPublishRequestId = undefined;
				toast(`入队失败（${cause.code}）`);
			}
		}
	} finally {
		liveOperationCount--;
	}
}

function executePublish(plan: PublishPlan) {
	const saved = upsertDynamicFromDraft(plan, "queued");
	cancelJobs(saved.id);
	const now = new Date().toISOString();
	const sha = Array.from({ length: 40 }, (_, i) => ((i * 7 + Date.now()) % 16).toString(16)).join("");
	const job: StudioPublishJob = {
		id: `job-${Date.now().toString(36)}`,
		dynamicId: saved.id,
		title: saved.content.slice(0, 26) || saved.slug,
		kind: plan === "scheduled" ? "schedule" : "publish",
		state: "queued",
		createdAt: now,
		updatedAt: now,
		scheduledFor: plan === "scheduled" ? saved.scheduledAt : undefined,
		rev: saved.currentRev,
		snapshot: structuredClone(saved),
		sha,
		sources: [
			{ source: "cloudflare", label: "Cloudflare", state: "pending", detail: "等待共享产物" },
			{ source: "edgeone", label: "EdgeOne", state: "pending", detail: "等待共享产物" },
		],
		steps: createPublishStepsForState("queued", saved.media.length > 0),
	};
	jobs = [job, ...jobs];
	dialogTarget = saved;
	dialogJob = job;
	dialogKind = "publish";
	resetDraftSession(createEmptyDraft(), null);
	lastCompletionTrace = [];
	composerExpanded = false;
	section = "feed";

	if (plan === "immediate") {
		const t1 = setTimeout(() => applyJobTransition(job.id, "deploying"), 700);
		const t2 = setTimeout(() => applyJobTransition(job.id, "live"), 1800);
		publishTimers.push(t1, t2);
	}
}

function applyJobTransition(
	jobId: string,
	state: "deploying" | "live" | "partial_live" | "failed" | "withdrawing" | "partial_withdrawn" | "withdrawn",
) {
	const targetJob = jobs.find((j) => j.id === jobId);
	if (!targetJob || targetJob.cancelled) return;
	const item = dynamics.find((d) => d.id === targetJob.dynamicId);
	if (!item) return;
	const snapshot = targetJob.snapshot;
	const withdrawing = ["withdrawing", "partial_withdrawn", "withdrawn"].includes(state);
	if (withdrawing !== (targetJob.kind === "withdraw")) return;
	if (!withdrawing && (!snapshot || snapshot.currentRev !== targetJob.rev || snapshot.visibility !== "public"
		|| item.visibility !== "public" || item.managementState !== "normal"
		|| ["withdrawing", "partial_withdrawn", "withdrawn"].includes(item.publishState))) return;
	if (jobs.find((job) => job.dynamicId === item.id && !job.cancelled)?.id !== jobId) return;
	const now = new Date().toISOString();
	const sources =
		state === "live"
			? [
					{ source: "cloudflare" as const, label: "Cloudflare", state: "synced" as const, detail: `已核验 ${targetJob.sha?.slice(0, 7) || "sha"}`, checkedAt: now },
					{ source: "edgeone" as const, label: "EdgeOne", state: "synced" as const, detail: `已核验 ${targetJob.sha?.slice(0, 7) || "sha"}`, checkedAt: now },
				]
			: state === "partial_live"
				? [
						{ source: "cloudflare" as const, label: "Cloudflare", state: "synced" as const, detail: "版本与图片一致", checkedAt: now },
						{ source: "edgeone" as const, label: "EdgeOne", state: "failed" as const, detail: "模拟核验超时", checkedAt: now },
					]
				: state === "partial_withdrawn"
					? [
							{ source: "cloudflare" as const, label: "Cloudflare", state: "removed" as const, detail: "列表已移除", checkedAt: now },
							{ source: "edgeone" as const, label: "EdgeOne", state: "pending" as const, detail: "等待重建下线", checkedAt: now },
						]
					: state === "withdrawn"
						? [
								{ source: "cloudflare" as const, label: "Cloudflare", state: "removed" as const, detail: "已下线", checkedAt: now },
								{ source: "edgeone" as const, label: "EdgeOne", state: "removed" as const, detail: "已下线", checkedAt: now },
							]
						: state === "failed"
							? [
									{ source: "cloudflare" as const, label: "Cloudflare", state: "failed" as const, detail: "构建门禁未通过", checkedAt: now },
									{ source: "edgeone" as const, label: "EdgeOne", state: "pending" as const, detail: "未执行部署", checkedAt: now },
								]
							: targetJob.sources;

	const updatedJob: StudioPublishJob = {
		...targetJob,
		state,
		updatedAt: now,
		error: state === "failed" ? "模拟远端基线检查冲突，草稿与所有附件已完整保留，可重试。" : undefined,
		sources,
		steps: createPublishStepsForState(state, (snapshot ?? item).media.length > 0),
	};
	jobs = jobs.map((j) => (j.id === jobId ? updatedJob : j));
	if (dialogJob?.id === jobId) dialogJob = updatedJob;

	const updatedDynamic: StudioDynamic = {
		...item,
		publishState: state,
		editState: state === "live" ? (item.currentRev === targetJob.rev ? "clean" : "dirty") : item.editState,
		pendingRev: state === "live" || state === "withdrawn" ? undefined : item.pendingRev,
		revisions: state === "live" ? item.revisions.map((rev) => rev.rev === targetJob.rev ? { ...rev, snapshotTag: "live_verified" } : rev) : item.revisions,
		lastError: state === "failed" ? updatedJob.error : undefined,
		sourceReceipts: sources,
		visibility: state === "withdrawn" ? "private" : item.visibility,
		verifiedSnapshot:
			state === "live" && snapshot
				? {
						rev: targetJob.rev,
						slug: snapshot.slug,
						publicUrl: `https://dcelysion.example/dynamic/${snapshot.slug}/`,
						publishedAt: now,
						displayTime: snapshot.displayTime,
						content: snapshot.content,
						markdown: snapshot.markdown,
						topics: [...snapshot.topics],
						location: snapshot.location,
						pinned: snapshot.pinned,
						media: snapshot.media.map((m) => ({ ...m })),
						bilibili: snapshot.bilibili ? { ...snapshot.bilibili } : null,
					}
				: state === "withdrawn"
					? null
					: item.verifiedSnapshot,
	};
	dynamics = dynamics.map((d) => (d.id === item.id ? updatedDynamic : d));
	if (dialogTarget?.id === item.id) dialogTarget = updatedDynamic;
}

function handleSimulateJobState(
	jobId: string,
	state: "live" | "partial_live" | "failed" | "withdrawing" | "partial_withdrawn" | "withdrawn",
) {
	const job = jobs.find((entry) => entry.id === jobId);
	if (!job || job.cancelled) return;
	if (state === "withdrawing" && job.kind !== "withdraw") {
		const item = dynamics.find((entry) => entry.id === job.dynamicId);
		if (item && item.verifiedSnapshot) startWithdrawal(item);
	} else applyJobTransition(jobId, state);
}

function cancelJobs(dynamicId: string) {
	jobs = jobs.map((job) => job.dynamicId === dynamicId && !["live", "withdrawn"].includes(job.state) ? { ...job, cancelled: true } : job);
}

function startWithdrawal(item: StudioDynamic) {
	const current = dynamics.find((entry) => entry.id === item.id);
	if (!current) return;
	cancelJobs(current.id);
	const now = new Date().toISOString();
	const job: StudioPublishJob = {
		id: "job-wd-" + crypto.randomUUID(), dynamicId: current.id, title: "撤回：" + current.slug,
		kind: "withdraw", state: "withdrawing", createdAt: now, updatedAt: now,
		rev: current.verifiedSnapshot?.rev ?? current.pendingRev ?? current.currentRev,
		sources: [
			{ source: "cloudflare", label: "Cloudflare", state: "pending", detail: "等待下线核验" },
			{ source: "edgeone", label: "EdgeOne", state: "pending", detail: "等待下线核验" },
		],
		steps: createPublishStepsForState("withdrawing", false),
	};
	jobs = [job, ...jobs];
	if (dialogKind === "publish" && dialogTarget?.id === current.id) dialogJob = job;
	applyJobTransition(job.id, "withdrawing");
	publishTimers.push(setTimeout(() => applyJobTransition(job.id, "partial_withdrawn"), 700));
	publishTimers.push(setTimeout(() => {
		applyJobTransition(job.id, "withdrawn");
		if (dynamics.find((entry) => entry.id === current.id)?.publishState === "withdrawn") toast("双源已确认下线，仅自己可见");
	}, 1800));
	toast("撤回中，等待双源确认");
}

function openConfirm(opts: {
	title: string;
	body: string;
	hint?: string;
	label: string;
	danger: boolean;
	action: () => void;
}) {
	confirmTitle = opts.title;
	confirmBody = opts.body;
	confirmHint = opts.hint ?? "";
	confirmLabel = opts.label;
	confirmDanger = opts.danger;
	confirmAction = opts.action;
	dialogKind = "confirm";
}

function handleEditItem(item: StudioDynamic) {
	resetDraftSession(createDraftFromDynamic(item), item.currentRev);
	void persistOfflineSnapshot();
	expandComposer();
	if (item.isLegacyMixed) toast("图文混排历史动态已默认以 Markdown 模式打开");
}

async function runLiveStateAction(id: string, body: Record<string, unknown>, successText: string) {
	try {
		const res = await updateStudioDynamicState(id, body);
		if ("deleted" in res) {
			dynamics = dynamics.filter((d) => d.id !== id);
		} else {
			upsertLocalRecord(res);
		}
		toast(successText);
	} catch (cause) {
		toast(cause instanceof ApiFailure ? `操作失败（${cause.code}）` : "操作失败");
	}
}

async function openLiveArticleDraft(chosen: StudioDynamic[], confirmPrivate = false) {
	const privateIds = chosen.filter((d) => d.visibility === "private").map((d) => d.id);
	if (privateIds.length > 0 && !confirmPrivate) {
		openConfirm({
			title: "所选动态包含私密记录",
			body: `选中的 ${chosen.length} 条动态中包含 ${privateIds.length} 条「仅自己可见」记录。确认要将其正文带入文章草稿吗？`,
			hint: "生成的文章默认为草稿状态（draft: true），但带入后请注意检查隐私内容。",
			label: `确认带入 ${privateIds.length} 条私密动态`,
			danger: false,
			action: () => void openLiveArticleDraft(chosen, true),
		});
		return;
	}
	try {
		dialogArticle = await createStudioArticleDraft(
			chosen.map((d) => d.id),
			{
				title: chosen.length === 1 ? chosen[0].content.slice(0, 24) || "动态转文章" : "动态精选",
				includePrivate: privateIds.length > 0,
				confirmedPrivateIds: privateIds,
			},
		);
		dialogKind = "article";
		toast("已生成文章草稿并保存至后台草稿箱");
	} catch (cause) {
		toast(cause instanceof ApiFailure ? `生成文章草稿失败（${cause.code}）` : "生成文章草稿失败");
	}
}

async function openDynamicDialog(item: StudioDynamic, kind: "detail" | "revisions") {
	dialogTarget = item;
	dialogKind = kind;
	if (!mockMode) {
		try {
			const fresh = await fetchStudioDynamicDetail(item.id);
			upsertLocalRecord(fresh);
			if (dialogTarget?.id === fresh.id) dialogTarget = fresh;
		} catch {
			// Keep already loaded summary if detail fetch fails.
		}
	}
}

function handleCardAction(action: string, item: StudioDynamic) {
	if (action === "copyLink") {
		if (!isDynamicShareable(item) || !item.verifiedSnapshot) return;
		void copyText(item.verifiedSnapshot.publicUrl, "已复制已核验公开链接");
		return;
	}
	if (action === "pin") {
		if (!mockMode) {
			void runLiveStateAction(item.id, { action: item.pinned ? "unpin" : "pin", pinned: !item.pinned }, item.pinned ? "已取消置顶" : "已置顶动态");
			return;
		}
		dynamics = dynamics.map((d) => (d.id === item.id ? { ...d, pinned: !d.pinned } : d));
		toast(item.pinned ? "已取消置顶" : "已置顶动态");
		return;
	}
	if (action === "comments") {
		dialogTarget = item;
		dialogKind = "comments";
		return;
	}
	if (action === "toArticle") {
		if (!mockMode) {
			void openLiveArticleDraft([item]);
			return;
		}
		dialogArticle = buildArticleDraftPreview([item]);
		dialogKind = "article";
		return;
	}
	if (action === "revisions") {
		void openDynamicDialog(item, "revisions");
		return;
	}
	if (action === "toggleVisibility") {
		if (item.visibility === "private") {
			openConfirm({
				title: "确认将私密动态设为公开？",
				body: `即将把「${item.content.slice(0, 24) || item.slug}」改为公开可见。`,
				hint: "正式上线前仍需通过发布与双源核验，不会自动泄露草稿修改。",
				label: "确认改为公开",
				danger: false,
				action: () => {
					if (!mockMode) {
						void runLiveStateAction(item.id, { action: "visibility", visibility: "public", confirm: true }, "已改为公开（待发布上线）");
						return;
					}
					dynamics = dynamics.map((d) => (d.id === item.id ? { ...d, visibility: "public", editState: "dirty" } : d));
					toast("已改为公开（待发布上线）");
				},
			});
		} else {
			openConfirm({
				title: "转为仅自己可见？",
				body: `「${item.content.slice(0, 24) || item.slug}」将转为私密状态。`,
				hint: "如临时原件已清理，后端需先将公开 AVIF 归档回私有存储再撤回公开副本。",
				label: "确认转私密",
				danger: false,
				action: () => {
					if (!mockMode) {
						void runLiveStateAction(
							item.id,
							{ action: "visibility", visibility: "private" },
							item.verifiedSnapshot ? "已发起撤回（双源核验前保持撤回中）" : "已转为仅自己可见",
						);
						return;
					}
					if (item.verifiedSnapshot || ["partial_live", "deploying", "verifying", "withdrawing", "partial_withdrawn", "pending_verify"].includes(item.publishState)) startWithdrawal(item);
					else {
						cancelJobs(item.id);
						dynamics = dynamics.map((d) => d.id === item.id ? { ...d, visibility: "private", publishState: "unpublished", pendingRev: undefined } : d);
						toast("已保存为仅自己可见");
					}
				},
			});
		}
		return;
	}
	if (action === "archive") {
		openConfirm({
			title: "归档这条动态？",
			body: "归档后将从「我的动态」移入「更多 → 已归档」。",
			hint: "归档仅改变后台分类，不会自动下线已公开动态；如需下线请另行撤回。",
			label: "确认归档",
			danger: false,
			action: () => {
				if (!mockMode) {
					void runLiveStateAction(item.id, { action: "archive" }, "已归档");
					return;
				}
				dynamics = dynamics.map((d) => (d.id === item.id ? { ...d, managementState: "archived" } : d));
				toast("已归档", () => { dynamics = dynamics.map((d) => d.id === item.id && d.managementState === "archived" ? { ...d, managementState: item.managementState } : d); toast("已撤销归档"); });
			},
		});
		return;
	}
	if (action === "restore") {
		if (!mockMode) {
			void runLiveStateAction(item.id, { action: "restore" }, "已恢复至我的动态");
			return;
		}
		dynamics = dynamics.map((d) => (d.id === item.id ? { ...d, managementState: "normal" } : d));
		toast("已恢复至我的动态");
		return;
	}
	if (action === "withdraw") {
		openConfirm({
			title: "撤回已上线版本？",
			body: `将下线「${item.content.slice(0, 24) || item.slug}」的线上公开页面。`,
			hint: "前台下线不等于旧图片直链立即失效，也不会抹除 Git 历史或已分发缓存；双源核验前状态显示为「撤回中」。",
			label: "确认撤回",
			danger: true,
			action: () => {
				if (!mockMode) {
					if (item.publishPlan === "scheduled" && item.publishState === "queued") {
						void cancelStudioSchedule(item.id).then((updated) => {
							upsertLocalRecord(updated);
							toast("已撤销定时预约");
						});
					} else {
						void withdrawStudioDynamic(item.id)
							.then((updated) => {
								upsertLocalRecord(updated);
								void refreshLiveJobsAndCleanup();
								toast("已发起撤回并校验私有备份，等待双源下线核验");
							})
							.catch((cause) => {
								toast(
									cause instanceof ApiFailure && cause.code === "PRIVATE_ARCHIVE_FAILED"
										? "公开转私密失败：公开图片归档回私有存储失败，已阻断撤回以保护图片"
										: cause instanceof ApiFailure
											? `撤回失败（${cause.code}）`
											: "撤回失败",
								);
							});
					}
					return;
				}
				startWithdrawal(item);
			},
		});
		return;
	}
	if (action === "trash") {
		openConfirm({
			title: "移入回收站？",
			body: `「${item.content.slice(0, 24) || item.slug}」将移入回收站，可在回收站内恢复。`,
			label: "移入回收站",
			danger: true,
			action: () => {
				if (!mockMode) {
					void runLiveStateAction(item.id, { action: "trash" }, "已移入回收站");
					return;
				}
				dynamics = dynamics.map((d) => (d.id === item.id ? { ...d, managementState: "trash" } : d));
				toast("已移入回收站", () => { dynamics = dynamics.map((d) => d.id === item.id && d.managementState === "trash" ? { ...d, managementState: item.managementState } : d); toast("已撤销移入回收站"); });
			},
		});
		return;
	}
	if (action === "deleteForever") {
		openConfirm({
			title: "彻底删除这条动态？",
			body: "彻底删除后无法在工作台恢复，仅保留未被其他内容引用的延迟清理记录。",
			hint: mockMode ? "共 1 条动态；此操作仅作用于本地模拟预览。" : "共 1 条动态；将从数据库永久移除此记录。",
			label: "确认彻底删除",
			danger: true,
			action: () => {
				if (!mockMode) {
					void runLiveStateAction(item.id, { action: "permanent_delete", confirm: true }, "已彻底删除");
					return;
				}
				dynamics = dynamics.filter((d) => d.id !== item.id);
				toast("已彻底删除");
			},
		});
		return;
	}
	if (action === "retry") {
		const hit = jobs.find((j) => j.dynamicId === item.id && !j.cancelled);
		if (hit) {
			dialogTarget = item;
			dialogJob = hit;
			dialogKind = "publish";
			if (mockMode) {
				applyJobTransition(hit.id, "live");
				toast("已重新入队并模拟双源上线成功");
			} else {
				void handleLiveRetryJob(hit.id);
			}
		}
		return;
	}
	if (action === "jobs") {
		openMore("jobs");
	}
}

function toggleBatchSelect(id: string) {
	const next = new Set(selectedIds);
	if (next.has(id)) next.delete(id);
	else next.add(id);
	selectedIds = next;
}

function batchToArticle() {
	const chosen = dynamics.filter((d) => selectedIds.has(d.id));
	if (!chosen.length) return;
	if (!mockMode) {
		void openLiveArticleDraft(chosen);
		return;
	}
	dialogArticle = buildArticleDraftPreview(chosen);
	dialogKind = "article";
}

function batchArchive() {
	const chosen = dynamics.filter((d) => selectedIds.has(d.id));
	if (!chosen.length) return;
	openConfirm({
		title: `批量归档 ${chosen.length} 条动态？`,
		body: `选中的 ${chosen.length} 条动态将移入「更多 → 已归档」，可随时恢复。`,
		hint: "归档仅改变后台分类，不会自动下线已公开动态；如需下线请另行撤回。",
		label: `确认归档 ${chosen.length} 条`,
		danger: false,
		action: () => {
			if (!mockMode) {
				void Promise.all(chosen.map((c) => updateStudioDynamicState(c.id, { action: "archive" }))).then((results) => {
					for (const res of results) if (!("deleted" in res)) upsertLocalRecord(res);
					selectedIds = new Set();
					batchMode = false;
					toast(`已批量归档 ${chosen.length} 条动态`);
				});
				return;
			}
			dynamics = dynamics.map((d) => (selectedIds.has(d.id) ? { ...d, managementState: "archived" } : d));
			selectedIds = new Set();
			batchMode = false;
			toast(`已批量归档 ${chosen.length} 条动态`, () => { dynamics = dynamics.map((d) => d.managementState === "archived" && chosen.some((entry) => entry.id === d.id) ? { ...d, managementState: chosen.find((entry) => entry.id === d.id)!.managementState } : d); toast("已撤销批量归档"); });
		},
	});
}

async function copyText(text: string, msg: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast(msg);
	} catch {
		toast("浏览器剪贴板不可用，请手动复制");
	}
}

async function handleLiveRetryJob(jobId: string) {
	if (mockMode) return;
	try {
		const updated = await retryStudioJob(jobId);
		jobs = jobs.map((j) => (j.id === updated.id ? updated : j));
		if (dialogJob?.id === updated.id) dialogJob = updated;
		await refreshLiveJobsAndCleanup();
		toast("已重新入队（将先核对远端与已有提交，不重复推送）");
	} catch (cause) {
		toast(cause instanceof ApiFailure ? `重试失败（${cause.code}）` : "重试任务失败");
	}
}

async function handleLiveVerifyDynamic(dynamicId: string) {
	if (mockMode) return;
	try {
		const updated = await verifyStudioDynamic(dynamicId);
		jobs = jobs.some((j) => j.id === updated.id)
			? jobs.map((j) => (j.id === updated.id ? updated : j))
			: [updated, ...jobs];
		if (dialogJob?.id === updated.id) dialogJob = updated;
		await refreshLiveDynamics();
		await refreshLiveJobsAndCleanup();
		toast("已触发双源核验复查");
	} catch (cause) {
		toast(cause instanceof ApiFailure ? `核验失败（${cause.code}）` : "双源核验失败");
	}
}

function handleBeforeUnload(event: BeforeUnloadEvent) {
	if (leaveStatus.blocking) {
		event.preventDefault();
		event.returnValue = "仍有附件正在上传，确定离开吗？";
	}
}

function hasComposerPayload(nextDraft = draft): boolean {
	return Boolean(
		nextDraft.content.trim() ||
			nextDraft.media.length > 0 ||
			nextDraft.bilibili ||
			nextDraft.location.trim() ||
			nextDraft.pinned ||
			nextDraft.topics.length > 0 ||
			nextDraft.refs.length > 0 ||
			nextDraft.customDisplayTime ||
			nextDraft.scheduledAt,
	);
}

export function canLeave(): boolean {
	if (liveOperationCount > 0) return false;
	const mediaStatus = getMediaLeaveStatus(draft.media);
	const mediaBlocking = mediaStatus.blocking;
	const composerBlocking =
		(composerDirty ||
			draft.autosaving ||
			draft.deviceSync === "local_only" ||
			draft.deviceSync === "needs_reupload") &&
		hasComposerPayload();
	if (!mediaBlocking && !composerBlocking) return true;
	const message = mediaBlocking
		? `${mediaStatus.statusLabel}，仍有图片正在上传或上传失败，确定离开吗？`
		: "编辑器中有尚未保存的内容，确定离开吗？";
	if (typeof window !== "undefined" && typeof window.confirm === "function") {
		return window.confirm(message);
	}
	return false;
}

export function afterLogin(): void {
	if (mockMode) return;
	if (!liveUser) {
		if (embedded && embeddedUser) void completeLiveAuth(embeddedUser);
		return;
	}
	void Promise.all([refreshLiveDynamics(), refreshLiveJobsAndCleanup()]);
}

onMount(() => {
	const mq = matchMedia("(max-width: 850px)");
	const scheduleTimer = setInterval(() => {
		if (!mockMode) return;
		for (const job of jobs) {
			if (job.kind !== "schedule" || job.cancelled || job.state !== "queued" || !job.scheduledFor || Date.parse(job.scheduledFor) > Date.now()) continue;
			applyJobTransition(job.id, "deploying");
			if (jobs.find((entry) => entry.id === job.id)?.state === "deploying") publishTimers.push(setTimeout(() => applyJobTransition(job.id, "live"), 1100));
		}
	}, 1000);
	const sync = () => (mobileViewport = mq.matches);
	sync();
	mq.addEventListener("change", sync);
	const onOnline = () => {
		isOnline = true;
		if (mockMode || !liveUser) return;
		const recoverable = draft.media
			.filter((m) => !m.mediaId && !m.isHistoricalLocal && localFiles.has(m.id))
			.map((item) => ({ item, file: localFiles.get(item.id)! }));
		void runReconnectDraftSync({
			draft,
			recoveredFiles: recoverable,
			pendingPublishRequestId,
			resumeUploads: (entries) => liveUploader.enqueueFiles(entries),
			syncDraft: async () => Boolean(await persistLiveDraft(true)),
			reconcilePublish: async () => {
				await refreshLiveJobsAndCleanup();
				await refreshLiveDynamics();
			},
		}).then((res) => {
			if (res.resumedUploads > 0 || res.syncedDraft) {
				toast("已恢复联网：仅续传与同步草稿，不会自动公开动态");
			}
		});
	};
	const onOffline = () => {
		isOnline = false;
		if (!mockMode && liveUser) {
			void persistOfflineSnapshot(draft, "local_only");
			toast("当前处于离线状态：草稿与图片顺序仅保存在此设备");
		}
	};
	const onSessionExpired = () => {
		if (mockMode) return;
		if (embedded) {
			resetEmbeddedSession();
			onexpired();
			return;
		}
		lockedAccountId = liveUser?.id ?? lockedAccountId;
		sessionLocked = true;
		resetEmbeddedSession();
	};
	window.addEventListener("beforeunload", handleBeforeUnload);
	window.addEventListener("online", onOnline);
	window.addEventListener("offline", onOffline);
	window.addEventListener("admin:expired", onSessionExpired);
	if (!mockMode && !embedded) {
		registerStudioServiceWorker();
		void (async () => {
			try {
				const status = await fetchStudioStatus();
				liveRequireTotp = Boolean(status.requireTotp);
				const user = await fetchStudioMe();
				if (user) await completeLiveAuth(user);
			} catch {
				toast("无法连接动态工作台后端，可附加 &mock=1 查看阶段 1 模拟预览");
			} finally {
				liveAuthChecked = true;
				liveLoading = false;
			}
		})();
	}
	return () => {
		clearInterval(scheduleTimer);
		clearInterval(jobPollTimer);
		mq.removeEventListener("change", sync);
		window.removeEventListener("beforeunload", handleBeforeUnload);
		window.removeEventListener("online", onOnline);
		window.removeEventListener("offline", onOffline);
		window.removeEventListener("admin:expired", onSessionExpired);
	};
});

onDestroy(() => {
	accountEpoch++;
	editSessionId++;
	uploader.cancel();
	liveUploader.cancel();
	clearTimeout(toastTimer);
	clearTimeout(autosaveTimer);
	publishTimers.forEach(clearTimeout);
	for (const url of objectUrls) URL.revokeObjectURL(url);
});
</script>

<svelte:window onclick={handleShellClick} onkeydown={handleShellKey} />
<div class="ds-root" class:composing={section === "compose"} class:selecting={batchMode} class:embedded>
	{#if drawerOpen && !embedded}
		<button type="button" class="ds-scrim" aria-label="关闭导航" onclick={() => (drawerOpen = false)}></button>
	{/if}

	{#if !embedded}
	<!-- 5-Group Converged Sidebar Rail -->
	<aside class="ds-rail" class:open={drawerOpen} aria-label="动态工作台导航">
		<button type="button" class="ds-brand" onclick={() => navigate("feed")}>
			<img src={logo} alt="DcElysion" />
			<span class="ds-brand-pill">动态</span>
		</button>

		<nav class="ds-nav" aria-label="工作台功能">
			<button type="button" class="ds-nav-item" class:active={section === "compose"} onclick={() => navigate("compose")}>
				<Icon name="quill-pen" size={19} /><span>写动态</span>
			</button>

			<button type="button" class="ds-nav-item" class:active={section === "feed"} onclick={() => navigate("feed")}>
				<Icon name="messages-square" size={19} /><span>我的动态</span>
			</button>

			<button type="button" class="ds-nav-item" class:active={section === "drafts"} onclick={() => navigate("drafts")}>
				<Icon name="edit-4" size={19} /><span>草稿箱</span>
				{#if draftCount > 0}<span class="ds-nav-count">{draftCount}</span>{/if}
			</button>

			<button type="button" class="ds-nav-item" class:active={section === "topics"} onclick={() => navigate("topics")}>
				<Icon name="tag" size={19} /><span>话题</span>
			</button>

			<hr class="ds-nav-hr" />

			<button type="button" class="ds-nav-item" aria-expanded={moreExpanded} onclick={() => (moreExpanded = !moreExpanded)}>
				<Icon name="more-3" size={19} /><span>更多</span>
				{#if dynamics.some((item) => item.publishState === "failed")}<i class="ds-attention" aria-label="有失败任务"></i>{/if}<Icon name={moreExpanded ? "up" : "down"} size={15} />
			</button>

			{#if moreExpanded}
				<div class="ds-nav-sub">
					<button type="button" class="ds-nav-item" class:active={section === "more" && moreTab === "archived"} onclick={() => openMore("archived")}>
						<Icon name="folder" size={16} /><span>已归档</span>
					</button>
					<button type="button" class="ds-nav-item" class:active={section === "more" && moreTab === "trash"} onclick={() => openMore("trash")}>
						<Icon name="delete-2" size={16} /><span>回收站</span>
					</button>
					<button type="button" class="ds-nav-item" class:active={section === "more" && moreTab === "jobs"} onclick={() => openMore("jobs")}>
						<Icon name="history" size={16} /><span>发布记录</span>
					</button>
				</div>
			{/if}
		</nav>

		<div class="ds-rail-footer">
			<button type="button" class="ds-btn ds-btn-ghost" onclick={() => (demoOpen = !demoOpen)}>{mockMode ? "演示场景" : "联调工具"}</button>
			{#if !mockMode && liveUser}
				<button type="button" class="ds-btn ds-btn-ghost" onclick={requestLiveLogout}>退出登录</button>
			{/if}
			<a class="ds-back-link" href={location.pathname}><Icon name="arrow-left" size={15} />返回正式后台</a>
			<small class="ds-preview-label">{mockMode ? "本地模拟预览" : liveUser ? `已连接 · ${liveUser.name}${isOnline ? "" : "（离线）"}` : "阶段 3 实时联调"}</small>
		</div>
	</aside>
	{/if}

	{#if embedded}
		<nav class="ds-embed-nav" aria-label="动态工作台分区导航">
			<div class="ds-embed-group" role="group" aria-label="主要分区">
				<button type="button" class="ds-embed-btn" class:active={section === "compose"} aria-current={section === "compose" ? "page" : undefined} onclick={() => navigate("compose")}>
					<Icon name="quill-pen" size={16} /><span>写动态</span>
				</button>
				<button type="button" class="ds-embed-btn" class:active={section === "feed"} aria-current={section === "feed" ? "page" : undefined} onclick={() => navigate("feed")}>
					<Icon name="messages-square" size={16} /><span>我的动态</span>
				</button>
				<button type="button" class="ds-embed-btn" class:active={section === "drafts"} aria-current={section === "drafts" ? "page" : undefined} onclick={() => navigate("drafts")}>
					<Icon name="edit-4" size={16} /><span>草稿箱</span>
					{#if draftCount > 0}<span class="ds-nav-count">{draftCount}</span>{/if}
				</button>
				<button type="button" class="ds-embed-btn" class:active={section === "topics"} aria-current={section === "topics" ? "page" : undefined} onclick={() => navigate("topics")}>
					<Icon name="tag" size={16} /><span>话题</span>
				</button>
			</div>
			<div class="ds-embed-group ds-embed-more" role="group" aria-label="更多：已归档、回收站、发布记录">
				<span class="ds-embed-label">更多</span>
				<button type="button" class="ds-embed-btn" class:active={section === "more" && moreTab === "archived"} onclick={() => openMore("archived")}>
					<Icon name="folder" size={15} /><span>已归档</span>
				</button>
				<button type="button" class="ds-embed-btn" class:active={section === "more" && moreTab === "trash"} onclick={() => openMore("trash")}>
					<Icon name="delete-2" size={15} /><span>回收站</span>
				</button>
				<button type="button" class="ds-embed-btn" class:active={section === "more" && moreTab === "jobs"} onclick={() => openMore("jobs")}>
					<Icon name="history" size={15} /><span>发布记录</span>
					{#if dynamics.some((item) => item.publishState === "failed")}<i class="ds-attention" aria-label="有失败任务"></i>{/if}
				</button>
			</div>
		</nav>
	{/if}

	<main class="ds-main">
		<header class="ds-topbar">
			{#if mobileViewport && searchOpen && section !== "compose"}
				<div class="ds-search"><Icon name="search" size={18} /><input bind:this={searchInput} bind:value={searchQuery} placeholder="搜索动态…" aria-label="搜索动态" /><button type="button" class="ds-btn-icon" aria-label="收起搜索" onclick={() => void toggleSearch(false)}><Icon name="close" size={18} /></button></div>
			{:else}
				<div class="ds-topbar-left">
					{#if section === "compose"}<button type="button" class="ds-btn ds-btn-ghost" onclick={collapseComposer}><Icon name="left" size={18} />返回</button>{/if}
					<h1>{pageTitle}</h1>
				</div>
				<div class="ds-topbar-right">
					{#if section === "compose" && mobileViewport}
						<button type="button" class="ds-btn ds-btn-primary" disabled={!validateComposerForPublish(draft, draft.displayTimeMode === "scheduled" ? "scheduled" : "immediate").ok} onclick={() => handlePublish(draft.displayTimeMode === "scheduled" ? "scheduled" : "immediate")}>发布</button>
					{:else if mobileViewport}
						<button type="button" class="ds-btn-icon" bind:this={searchTrigger} aria-label="搜索动态" onclick={() => void toggleSearch(true)}><Icon name="search" size={20} /></button>
						<button type="button" class="ds-btn-icon" class:active={listMenuOpen} bind:this={menuTrigger} aria-label="更多操作" aria-expanded={listMenuOpen} onclick={() => (listMenuOpen = !listMenuOpen)}><Icon name="more-3" size={20} /></button>
						{#if listMenuOpen}
							<div class="ds-more-menu">
								<button type="button" onclick={toggleBatch}>{batchMode ? "退出批量" : "批量"}</button>
								{#if !embedded}
									<button type="button" onclick={() => { listMenuOpen = false; demoOpen = true; }}>演示场景</button>
									<button type="button" onclick={() => { listMenuOpen = false; toggleTheme(); }}>切换主题</button>
								{/if}
							</div>
						{/if}
					{:else if !embedded}
						<button type="button" class="ds-btn-icon" aria-label={dark ? "切换到浅色" : "切换到深色"} onclick={toggleTheme}><Icon name={dark ? "sun" : "moon"} size={19} /></button>
					{/if}
				</div>
			{/if}
		</header>
		{#if demoOpen && !embedded}
			<section class="ds-demo ds-surface" aria-label="演示场景">
				<strong>演示场景</strong>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={() => { expandComposer(); handleAddSimulatedBatch(); organizerOpen = true; }}>32 图整理演示</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={handleAddSimulatedBatch}>+32 张模拟图</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => { demoBiliFailure = !demoBiliFailure; expandComposer(); }}>模拟抓取失败 {demoBiliFailure ? "已开启" : ""}</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => (demoTrace = !demoTrace)}>乱序上传记录</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => { const job = jobs.find((entry) => !entry.cancelled); if (job) { dialogJob = job; dialogTarget = dynamics.find((entry) => entry.id === job.dynamicId) ?? null; dialogKind = "publish"; } }}>发布弹窗</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => (demoOpen = false)}>关闭</button>
				{#if demoTrace}<small>{lastCompletionTrace.join(" → ") || "等待图片上传"}</small>{/if}
			</section>
		{/if}

		<div class="ds-content" class:wide={composerExpanded || section === "compose"}>
			{#if !mockMode && !isOnline && liveUser}
				<div class="ds-banner ds-banner-amber" style="margin-bottom: 12px;">
					<Icon name="warning" size={16} />
					<div class="ds-banner-body">当前离线（{syncMeta.label}）：草稿与图片顺序仅保存在此设备，恢复联网后仅续传同步草稿，不会自动公开。</div>
				</div>
			{/if}
			{#if !mockMode && !liveAuthChecked}
				<div class="ds-surface ds-empty"><strong>正在连接动态工作台…</strong></div>
			{:else if !mockMode && !liveUser && !embedded}
				<section class="ds-surface" style="max-width: 420px; margin: 48px auto; padding: 24px; display: flex; flex-direction: column; gap: 14px;">
					<h2 style="font-size: 18px;">{sessionLocked ? "会话已锁定 · 请重新验证" : "登录动态工作台"}</h2>
					<p style="font-size: 13.5px; color: var(--muted);">
						{sessionLocked
							? "会话已失效，私有内容已锁定。重新验证同一账号后可恢复本机草稿；切换其他账号将自动清除旧账号本机草稿。"
							: "已连接阶段 3 动态工作台后端接口，请先使用管理员账号登录。"}
					</p>
					<form onsubmit={handleLiveLogin} style="display: flex; flex-direction: column; gap: 10px;">
						<input class="ds-input" placeholder="账号" bind:value={loginIdentity} required autocomplete="username" />
						<input class="ds-input" type="password" placeholder="密码" bind:value={loginPassword} required autocomplete="current-password" />
						{#if liveRequireTotp}
							<input class="ds-input" placeholder="两步验证码" bind:value={loginCode} inputmode="numeric" />
						{/if}
						{#if loginError}<div class="ds-banner ds-banner-red" style="padding: 8px 10px;">{loginError}</div>{/if}
						<button type="submit" class="ds-btn ds-btn-primary" disabled={loginBusy}>{loginBusy ? "登录中…" : "登录"}</button>
					</form>
				</section>
			{:else if !mockMode && !liveUser}
				<div class="ds-surface ds-empty"><strong>正在同步动态工作台账号…</strong></div>
			{:else if section === "compose"}
				<StudioComposer
					{draft}
					expanded={true}
					allDynamics={dynamics}
					topicSuggestions={topicNames}
					globalDark={dark}
					demoForceFail={demoBiliFailure}
					mobileShell={mobileViewport}
					onFetchBilibili={mockMode ? null : handleLiveBilibiliFetch}
					onBilibiliResult={handleBilibiliResult}
					onDraftChange={handleDraftChange}
					onExpand={expandComposer}
					onOpenOrganizer={() => (organizerOpen = true)}
					onAddFiles={handleAddFiles}
					onRetryMedia={handleRetryMedia}
					saveState={composerSaveState}
					onRetrySave={() => void handleSaveDraft()}
					onSaveDraft={handleSaveDraft}
					onPublish={handlePublish}
					onCancelEdit={() => {
						resetDraftSession(createEmptyDraft(), null);
						void persistOfflineSnapshot();
						lastCompletionTrace = [];
						collapseComposer();
					}}
				/>


			{:else if section === "topics"}
				<section class="ds-surface" style="padding: 18px 20px; display: flex; flex-direction: column; gap: 14px;">
					<h2 style="font-size: 17px;">全部话题 ({topicStats.length})</h2>
					<div class="ds-topic-grid">
						{#each topicStats as stat (stat.topic)}
							<button
								type="button"
								class="ds-topic-card"
								onclick={() => {
									selectedTopic = stat.topic;
									section = "feed";
									feedFilter = "all";
								}}
							>
								<strong>#{stat.topic}</strong>
								<small>{stat.count} 条动态</small>
							</button>
						{/each}
					</div>
				</section>

			{:else if section === "more" && moreTab === "jobs"}
				<section style="display: flex; flex-direction: column; gap: 12px;">
					{#each jobs as job (job.id)}
						{@const pm = publishMeta(job.state)}
						<article class="ds-surface ds-card">
							<div class="ds-card-time-row" style="justify-content: space-between;">
								<div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
									<strong>{job.title}</strong>
									<span class="ds-chip ds-chip-{pm.tone}">{job.cancelled ? "已取消" : pm.label}</span>
									<small>r{job.rev}{job.sha ? ` · ${job.sha.slice(0, 7)}` : ""}</small>
								</div>
								<small>{formatFullTime(job.updatedAt)}</small>
							</div>
							<div class="ds-job-steps">
								{#each job.steps as step}
									<span class="ds-step {step.state}">{step.label}</span>
								{/each}
							</div>
							<div class="ds-receipt-row">
								{#each job.sources as s (s.source)}
									{@const rm = sourceHealthMeta(s.state)}
									<span class="ds-chip ds-chip-{rm.tone}">{s.label}：{rm.label} · {s.detail}</span>
								{/each}
							</div>
							{#if job.error}
								<div class="ds-banner ds-banner-red" style="padding: 7px 10px;">{job.error}</div>
							{/if}
							<div style="display: flex; gap: 8px; flex-wrap: wrap;">
								<button
									type="button"
									class="ds-btn ds-btn-sm ds-btn-soft"
									onclick={() => {
										dialogTarget = dynamics.find((d) => d.id === job.dynamicId) ?? null;
										dialogJob = job;
										dialogKind = "publish";
									}}
								>
									{mockMode ? "查看详情 / 模拟状态" : "查看详情与双源回执"}
								</button>
								{#if !mockMode && ["failed", "partial_live", "pending_verify", "partial_withdrawn"].includes(job.state)}
									<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => void handleLiveRetryJob(job.id)}>重试（不重复推送）</button>
									<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => void handleLiveVerifyDynamic(job.dynamicId)}>复核双源</button>
								{/if}
							</div>
						</article>
					{:else}
						<div class="ds-surface ds-empty">暂无发布记录</div>
					{/each}
					{#if !mockMode && cleanupItems.length > 0}
						<section class="ds-surface ds-card" aria-label="延迟清理队列">
							<strong>安全清理队列（{cleanupItems.length}）</strong>
							{#each cleanupItems as item (item.id)}
								<div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px;">
									<code>{item.object_key.slice(0, 28)}…</code>
									<span class="ds-chip ds-chip-{item.status === 'completed' ? 'green' : item.status === 'blocked' ? 'amber' : 'neutral'}">{item.scope === "private_original" ? "临时原件" : "公开副本"} · {item.status}</span>
									{#if item.block_reason}<small>原因：{item.block_reason}</small>{/if}
								</div>
							{/each}
						</section>
					{/if}
				</section>

			{:else}
				<!-- Default Timeline: Top Quick Composer (collapsible ↔ expanded) + Filtered Cards -->
				{#if section === "feed"}
					<StudioComposer
						{draft}
						expanded={composerExpanded}
						allDynamics={dynamics}
						topicSuggestions={topicNames}
						globalDark={dark}
						demoForceFail={demoBiliFailure}
						mobileShell={mobileViewport}
						onFetchBilibili={mockMode ? null : handleLiveBilibiliFetch}
						onBilibiliResult={handleBilibiliResult}
						onDraftChange={handleDraftChange}
						onExpand={expandComposer}
						onOpenOrganizer={() => (organizerOpen = true)}
						onAddFiles={handleAddFiles}
						onQuickFocusChange={(focused) => (quickFocused = focused)}
						onRetryMedia={handleRetryMedia}
						saveState={composerSaveState}
						onRetrySave={() => void handleSaveDraft()}
						onSaveDraft={handleSaveDraft}
						onPublish={handlePublish}
						onCancelEdit={() => {
							resetDraftSession(createEmptyDraft(), null);
							void persistOfflineSnapshot();
							composerExpanded = false;
						}}
					/>
				{/if}

				<div class="ds-filter-bar">
					{#if section === "feed"}
						<div class="ds-seg" role="group" aria-label="动态筛选">
							<button type="button" class:selected={feedFilter === "all"} onclick={() => (feedFilter = "all")}>全部</button>
							<button type="button" class:selected={feedFilter === "public"} onclick={() => (feedFilter = "public")}>已公开</button>
							<button type="button" class:selected={feedFilter === "private"} onclick={() => (feedFilter = "private")}>仅自己可见</button>
							<button type="button" class:selected={feedFilter === "scheduled"} onclick={() => (feedFilter = "scheduled")}>
								定时发布{#if feedFilter === "scheduled"} ({scheduledCount}){/if}
							</button>
						</div>
					{/if}

					{#if selectedTopic}
						<button type="button" class="ds-topic-chip" onclick={() => (selectedTopic = "")}>
							#{selectedTopic} ×
						</button>
					{/if}

					{#if !mobileViewport}
						<div class="ds-filter-tools">
							{#if searchOpen}<div class="ds-search"><Icon name="search" size={16} /><input bind:this={searchInput} bind:value={searchQuery} placeholder="搜索动态…" aria-label="搜索动态" /><button type="button" class="ds-btn-icon" aria-label="收起搜索" onclick={() => void toggleSearch(false)}><Icon name="close" size={16} /></button></div>
							{:else}<button type="button" class="ds-btn-icon" bind:this={searchTrigger} aria-label="搜索动态" onclick={() => void toggleSearch(true)}><Icon name="search" size={18} /></button>{/if}
							<button type="button" class="ds-btn-icon" class:active={listMenuOpen} bind:this={menuTrigger} aria-label="更多操作" aria-expanded={listMenuOpen} onclick={() => (listMenuOpen = !listMenuOpen)}><Icon name="more-3" size={18} /></button>
							{#if listMenuOpen}<div class="ds-more-menu"><button type="button" onclick={toggleBatch}>{batchMode ? "退出批量" : "批量"}</button></div>{/if}
						</div>
					{/if}
				</div>

				{#if !mockMode && !hasLoadedDynamics && liveLoading}
					<section class="ds-feed-list" role="status" aria-label="正在加载动态">
						{#each [1, 2, 3] as row (row)}
							<div class="ds-surface ds-skeleton" aria-hidden="true"><span></span><span></span><span></span></div>
						{/each}
					</section>
				{:else if !mockMode && !hasLoadedDynamics && dynamicsLoadError}
					<div class="ds-surface ds-empty" role="status">
						<strong>{dynamicsLoadError}</strong>
						<button type="button" class="ds-btn ds-btn-outline" onclick={() => void refreshLiveDynamics()}>重试</button>
					</div>
				{:else if filteredDynamics.length > 0}
					<section class="ds-feed-list" aria-label="动态列表">
						{#each filteredDynamics as item (item.id)}
							<StudioCard
								{item}
								allDynamics={dynamics}
								{batchMode}
								selected={selectedIds.has(item.id)}
								onToggleSelect={toggleBatchSelect}
								onView={(it) => void openDynamicDialog(it, "detail")}
								onEdit={handleEditItem}
								onShare={(it) => {
									dialogTarget = it;
									dialogKind = "poster";
								}}
								onAction={handleCardAction}
							/>
						{/each}
					</section>
				{:else if hasLoadedDynamics || mockMode}
					<div class="ds-surface ds-empty">
						<Icon name="messages-square" size={38} />
						<strong>没有符合条件的动态</strong>
						<p>可以切换筛选条件、清空搜索或直接发布一条新动态。</p>
					</div>
				{/if}

				{#if batchMode}
					<div class="ds-batch-bar">
						<strong>已选择 {selectedIds.size} 条动态</strong>
						<div style="display: flex; gap: 8px; flex-wrap: wrap;">
							<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" disabled={!selectedIds.size} onclick={batchToArticle}>
								<Icon name="document" size={15} />整理为文章草稿
							</button>
							<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" disabled={!selectedIds.size} onclick={batchArchive}>
								<Icon name="folder" size={15} />批量归档
							</button>
							<button
								type="button"
								class="ds-btn ds-btn-sm ds-btn-ghost"
								onclick={() => {
									selectedIds = new Set();
									batchMode = false;
								}}
							>取消</button>
						</div>
					</div>
				{/if}
			{/if}
		</div>
	</main>

	<!-- Dedicated Lightweight Mobile Bottom Shell -->
	{#if !embedded && section !== "compose" && !batchMode && !(mobileViewport && quickFocused)}<nav class="ds-mobile-nav" aria-label="移动端导航">
		<button type="button" class:active={section === "feed"} onclick={() => navigate("feed")}>
			<span class="ds-nav-indicator"><Icon name="messages-square" size={20} /></span><span>动态</span>
		</button>
		<button type="button" class:active={section === "drafts"} onclick={() => navigate("drafts")}>
			<span class="ds-nav-indicator"><Icon name="edit-4" size={20} /></span><span>草稿</span>
		</button>
		<button type="button" class:active={false} onclick={() => navigate("compose")}>
			<span class="ds-nav-indicator"><Icon name="quill-pen" size={21} /></span><span>写动态</span>
		</button>
		<button type="button" class:active={section === "topics"} onclick={() => navigate("topics")}>
			<span class="ds-nav-indicator"><Icon name="tag" size={20} /></span><span>话题</span>
		</button>
		<button type="button" class:active={section === "more"} onclick={() => (drawerOpen = true)}>
			<span class="ds-nav-indicator"><Icon name="more-3" size={20} /></span><span>更多</span>
		</button>
	</nav>{/if}
</div>

{#if organizerOpen}
	<StudioMediaOrganizer
		media={draft.media}
		initialOrder={draft.initialMediaOrder}
		canUndoSort={draft.sortHistory.length > 0}
		lastSortLabel={draft.sortHistory.at(-1)?.label ?? ""}
		onClose={() => (organizerOpen = false)}
		onCommitOrder={handleCommitOrder}
		onUndoSort={handleUndoSort}
		onAddFiles={handleAddFiles}
		onRetryItem={handleRetryMedia}
		onReplaceItem={handleReplaceItem}
		onUpdateAlt={handleUpdateAlt}
		onRemoveItem={handleRemoveMedia}
		onRemoveSelected={handleRemoveSelectedMedia}
	/>
{/if}

<StudioDialogs
	kind={dialogKind}
	target={dialogTarget}
	allDynamics={dynamics}
	job={dialogJob}
	articleDraft={dialogArticle}
	{confirmTitle}
	{confirmBody}
	{confirmHint}
	{confirmLabel}
	{confirmDanger}
	{dark}
	{mockMode}
	onClose={() => {
		dialogKind = "none";
		confirmAction = null;
	}}
	onConfirm={() => {
		const fn = confirmAction;
		confirmAction = null;
		dialogKind = "none";
		fn?.();
	}}
	onRestoreRevision={(item, rev) => {
		if (!mockMode) {
			const epoch = accountEpoch;
			const session = editSessionId;
			const seq = draftRevisionSeq;
			void restoreStudioRevision(item.id, item.currentRev, rev)
				.then((restored) => {
					if (epoch !== accountEpoch) return;
					upsertLocalRecord(restored);
					if (session !== editSessionId || seq !== draftRevisionSeq) return;
					resetDraftSession(createDraftFromDynamic(restored), restored.currentRev);
					void persistOfflineSnapshot();
					dialogKind = "none";
					expandComposer();
					toast(`已从 r${rev} 恢复为新修订 r${restored.currentRev}`);
				})
				.catch((cause) => {
					if (epoch !== accountEpoch || session !== editSessionId) return;
					toast(cause instanceof ApiFailure ? `恢复失败（${cause.code}）` : "恢复修订失败");
				});
			return;
		}
		const hit = item.revisions.find((r) => r.rev === rev);
		if (!hit) return;
		resetDraftSession({ ...createDraftFromDynamic(item), content: hit.content, mode: hit.mode, deviceSync: "local_only" }, item.currentRev, true);
		dialogKind = "none";
		expandComposer();
		toast(`已载入 r${rev} 到编辑器`);
	}}
	onCopyLink={(text) => void copyText(text, "已复制到剪贴板")}
	onOpenPoster={(item) => {
		dialogTarget = item;
		dialogKind = "poster";
	}}
	onViewTarget={(item) => {
		dialogTarget = item;
		dialogKind = "detail";
	}}
	onContinueCompose={() => {
		dialogKind = "none";
		resetDraftSession(createEmptyDraft(), null);
		void persistOfflineSnapshot();
		lastCompletionTrace = [];
		composerExpanded = true;
		section = "compose";
	}}
	onRetryJob={(jobId) => void handleLiveRetryJob(jobId)}
	onVerifyDynamic={(dynamicId) => void handleLiveVerifyDynamic(dynamicId)}
	onSimulateJobState={handleSimulateJobState}
/>

{#if toastText}
	<div class="ds-toast" role="status" aria-live="polite">{toastText}{#if toastUndo}<button type="button" onclick={() => toastUndo?.()}>撤销</button>{/if}</div>
{/if}
