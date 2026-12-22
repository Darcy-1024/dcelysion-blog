<script lang="ts">
import { onMount, onDestroy, tick } from "svelte";
import type {
	Account, BackendSession, Comment, CommentStatus, ManagementInfo,
	Page, Thread, User, UserStatus,
} from "../shared/management.js";
import { apiMessage, connectionMessage } from "./i18n.js";
import { words } from "./management-words.js";
import { pushSnackbar } from "./task-center";
import { beginNavigationProgress } from "./workspace-state";
import UserAvatar from "./UserAvatar.svelte";
import CommentContent from "./CommentContent.svelte";
import { commentLink } from "./comment-link.js";
export let blogOrigin = "";
export let mode: "comments" | "users" | "account";
export let onexpired: () => void;
export let onsignout: () => void;
export let onmoderated: (() => void) | undefined = undefined;
export let initialStatus = "all";
export let accountView: "profile" | "sessions" | "all" = "all";

type Operation = { action: string; label: string; object: string; input: Record<string, unknown> };
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
type StatusChange = { id: string; prevStatus: CommentStatus };
type UserPreview = Pick<User, "objectId" | "display_name" | "avatar">;
const commentStates = ["waiting", "all", "approved", "spam"] as const;
const userStates = ["all", "guest", "unverified", "banned", "administrator"] as const;
let info: ManagementInfo | null = null;
let rows: Page<Comment | User> | null = null;
let detail: Thread | null = null;
let commentPreview: Comment | null = null;
let commentId = "";
let threadPage = 1;
let userPreview: UserPreview | null = null;
let selectedUser: User | null = null;
let related: Page<Comment> | null = null;
let returnComment: Comment | null = null;
let relatedError = "", detailError = "", userError = "";
let account: Account | null = null;
let sessions: BackendSession[] | null = null;
let search = "", path = "";
let status: CommentStatus | "all" = initialStatus === "all" ? "all" : "waiting";
let userStatus: UserStatus | "all" = "all";
let page = 1;
let editText = "", replyText = "";
let replyOpen = false;
let nickname = "", website = "";
let currentPassword = "", newPassword = "", code = "";
let listLoading = false, detailLoading = false, userLoading = false, relatedLoading = false, accountLoading = false;
let listAbort: AbortController | null = null;
let detailAbort: AbortController | null = null;
let userAbort: AbortController | null = null;
let relatedAbort: AbortController | null = null;
let accountAbort: AbortController | null = null;
let listVersion = 0;
let finishListProgress: (() => void) | undefined;
const writeReads = new Set<AbortController>();
let rowBusy = new Set<string>();
let selectedIds = new Set<string>();
let bulkBusy = false, actionBusy = false, reconciling = false;
let bulkProgress = "";
let failure = "", notice = "";
let unknown: Operation | null = null;
let unknownQueue: Operation[] = [];
let deferredUndo: StatusChange[][] = [];
let refreshedUnknown = false;
let pending: Operation | null = null;
let confirmation: HTMLDialogElement;
let leaveDialog: HTMLDialogElement;
let discardAction: (() => void) | undefined;
let allowLeave = false;
let destroyed = false;
let lastMode = mode;
let lastAccountView = accountView;
$: hasDetail = !!commentId || !!userPreview;
$: comments = (rows?.items ?? []).filter((item): item is Comment => "comment" in item);
$: selectedComments = comments.filter(item => selectedIds.has(item.objectId));
$: approveCount = selectedComments.filter(item => item.status !== "approved").length;
$: spamCount = selectedComments.filter(item => item.status !== "spam").length;

function date(value?: string) {
	if (!value) return "—";
	const parsed = new Date(value);
	return Number.isNaN(parsed.valueOf()) ? "—" : parsed.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function aborted(cause: unknown) {
	return cause instanceof Error && cause.name === "AbortError";
}

async function request<T>(url: string, input?: Record<string, unknown>, signal?: AbortSignal) {
	let result: Result<T>;
	try {
		const response = await fetch(url, {
			credentials: "same-origin", cache: "no-store", signal,
			...(input ? {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(input),
			} : {}),
		});
		result = await response.json() as Result<T>;
	} catch (cause) {
		if (aborted(cause)) throw cause;
		throw new Error(input ? "WRITE_UNKNOWN" : connectionMessage());
	}
	if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
	if (!result.ok) {
		if (["UNAUTHORIZED", "WALINE_REAUTH"].includes(result.error.code)) onexpired();
		throw new Error(result.error.code);
	}
	return result.data;
}

function displayError(cause: unknown) {
	return cause instanceof Error && /^[A-Z_]+$/u.test(cause.message)
		? apiMessage({ code: cause.message })
		: connectionMessage();
}

function threadDirty() {
	return !!detail && (editText !== detail.item.comment || !!replyText);
}
function profileDirty() {
	return !!account && (nickname !== account.display_name || website !== account.url || !!currentPassword || !!newPassword || !!code);
}
function writesInFlight() {
	return actionBusy || bulkBusy || rowBusy.size > 0 || reconciling;
}
function resetThreadInput() {
	editText = detail?.item.comment ?? "";
	replyText = "";
	replyOpen = false;
}
function resetProfileInput() {
	nickname = account?.display_name ?? "";
	website = account?.url ?? "";
	currentPassword = newPassword = code = "";
}
async function confirmDiscard(action: () => void) {
	discardAction = action;
	await tick();
	if (!destroyed && !leaveDialog.open) leaveDialog.showModal();
}
function discard() {
	const action = discardAction;
	discardAction = undefined;
	leaveDialog.close();
	action?.();
}
export function canLeave(proceed?: () => void) {
	if (writesInFlight()) {
		pushSnackbar({ tone: "info", text: words.writing });
		return false;
	}
	if (allowLeave) {
		allowLeave = false;
		return true;
	}
	if (!threadDirty() && !profileDirty() && !unknown) return true;
	void confirmDiscard(() => {
		resetThreadInput();
		resetProfileInput();
		unknown = null;
		unknownQueue = [];
		deferredUndo = [];
		refreshedUnknown = false;
		if (proceed) {
			allowLeave = true;
			proceed();
			allowLeave = false;
		}
	});
	return false;
}

function abortList() {
	listAbort?.abort();
	listAbort = null;
	listVersion++;
	listLoading = false;
	finishListProgress?.();
	finishListProgress = undefined;
}
function abortPanel() {
	detailAbort?.abort();
	userAbort?.abort();
	relatedAbort?.abort();
	detailAbort = userAbort = relatedAbort = null;
	detailLoading = userLoading = relatedLoading = false;
}
function abortAccount() {
	accountAbort?.abort();
	accountAbort = null;
	accountLoading = false;
}
function clearPanel() {
	abortPanel();
	commentId = "";
	detail = commentPreview = null;
	userPreview = selectedUser = related = returnComment = null;
	detailError = userError = relatedError = "";
	resetThreadInput();
}

async function loadRows(): Promise<boolean> {
	abortList();
	const controller = listAbort = new AbortController();
	const version = listVersion;
	listLoading = true;
	failure = "";
	const finish = finishListProgress = beginNavigationProgress();
	const query = new URLSearchParams({ page: String(page), search });
	if (mode === "users") {
		query.set("directory", "1");
		if (userStatus !== "all") query.set("userStatus", userStatus);
	} else {
		query.set("status", status);
		if (path) query.set("path", path);
	}
	try {
		const result = await request<Page<Comment | User>>(`/api/manage/${mode === "users" ? "users" : "comments"}?${query}`, undefined, controller.signal);
		if (version !== listVersion || controller.signal.aborted) return false;
		if (page > 1 && page > result.pages) {
			page = Math.max(1, result.pages);
			return await loadRows();
		}
		rows = result;
		selectedIds = new Set([...selectedIds].filter(id => result.items.some(item => item.objectId === id)));
		return true;
	} catch (cause) {
		if (!aborted(cause) && version === listVersion) failure = displayError(cause);
		return false;
	} finally {
		finish();
		if (version === listVersion) {
			listAbort = null;
			listLoading = false;
			finishListProgress = undefined;
		}
	}
}

async function loadAccount(scope = accountView): Promise<boolean> {
	abortAccount();
	const controller = accountAbort = new AbortController();
	accountLoading = true;
	failure = "";
	try {
		const [profile, metadata, activeSessions] = await Promise.all([
			scope !== "sessions" ? request<Account>("/api/manage/account", undefined, controller.signal) : null,
			scope !== "sessions" ? request<ManagementInfo>("/api/manage/info", undefined, controller.signal) : null,
			scope !== "profile" ? request<BackendSession[]>("/api/manage/sessions", undefined, controller.signal) : null,
		]);
		if (accountAbort !== controller || controller.signal.aborted) return false;
		if (profile) {
			account = profile;
			nickname = profile.display_name;
			website = profile.url;
		}
		if (metadata) info = metadata;
		if (activeSessions) sessions = activeSessions;
		return true;
	} catch (cause) {
		if (!aborted(cause) && accountAbort === controller) failure = displayError(cause);
		controller.abort();
		return false;
	} finally {
		if (accountAbort === controller) {
			accountAbort = null;
			accountLoading = false;
		}
	}
}
function initialize() {
	return mode === "account" ? loadAccount() : loadRows();
}
onMount(() => { void initialize(); });
onDestroy(() => {
	destroyed = true;
	abortList();
	abortPanel();
	abortAccount();
	for (const controller of writeReads) controller.abort();
});
$: if (mode !== lastMode || accountView !== lastAccountView) {
	lastMode = mode;
	lastAccountView = accountView;
	abortList();
	abortAccount();
	clearPanel();
	rows = account = sessions = info = null;
	search = path = "";
	resetProfileInput();
	status = initialStatus === "all" ? "all" : "waiting";
	userStatus = "all";
	page = 1;
	selectedIds = new Set();
	pending = unknown = null;
	unknownQueue = [];
	deferredUndo = [];
	void initialize();
}

function switchPanel(action: () => void) {
	if (unknown || actionBusy || reconciling) return;
	if (threadDirty()) void confirmDiscard(action);
	else action();
}
function closeDetail() {
	switchPanel(clearPanel);
}
async function loadDetail(id: string, number = 1, reset = false) {
	detailAbort?.abort();
	const controller = detailAbort = new AbortController();
	detailLoading = true;
	detailError = "";
	threadPage = number;
	try {
		const result = await request<Thread>(`/api/manage/comments/${id}?page=${number}`, undefined, controller.signal);
		if (detailAbort !== controller || controller.signal.aborted || commentId !== id) return;
		const hadEdit = threadDirty() && editText !== detail?.item.comment;
		detail = result;
		commentPreview = result.item;
		if (reset || !hadEdit) editText = result.item.comment;
	} catch (cause) {
		if (!aborted(cause) && detailAbort === controller) detailError = displayError(cause);
	} finally {
		if (detailAbort === controller) {
			detailAbort = null;
			detailLoading = false;
		}
	}
}
function openComment(item: Comment, reply = false) {
	if (commentId === item.objectId) {
		if (reply) replyOpen = true;
		return;
	}
	switchPanel(() => {
		clearPanel();
		commentId = item.objectId;
		commentPreview = item;
		replyOpen = reply;
		void loadDetail(item.objectId, 1, true);
	});
}
async function loadRelated(id: string, number = 1) {
	relatedAbort?.abort();
	const controller = relatedAbort = new AbortController();
	relatedLoading = true;
	relatedError = "";
	try {
		const result = await request<Page<Comment>>(`/api/manage/comments?${new URLSearchParams({ page: String(number), userId: id, pageSize: "8" })}`, undefined, controller.signal);
		if (relatedAbort === controller && !controller.signal.aborted && userPreview?.objectId === id) related = result;
	} catch (cause) {
		if (!aborted(cause) && relatedAbort === controller) relatedError = displayError(cause);
	} finally {
		if (relatedAbort === controller) {
			relatedAbort = null;
			relatedLoading = false;
		}
	}
}
async function loadUser(id: string) {
	userAbort?.abort();
	const controller = userAbort = new AbortController();
	userLoading = true;
	userError = "";
	try {
		const result = await request<User>(`/api/manage/users/${id}`, undefined, controller.signal);
		if (userAbort === controller && !controller.signal.aborted && userPreview?.objectId === id) {
			selectedUser = result;
			userPreview = result;
		}
	} catch (cause) {
		if (!aborted(cause) && userAbort === controller) userError = displayError(cause);
	} finally {
		if (userAbort === controller) {
			userAbort = null;
			userLoading = false;
		}
	}
}
function showUser(preview: UserPreview, from?: Comment) {
	if (userPreview?.objectId === preview.objectId) return;
	switchPanel(() => {
		const previous = from ?? commentPreview;
		clearPanel();
		returnComment = previous;
		userPreview = preview;
		void loadUser(preview.objectId);
		void loadRelated(preview.objectId);
	});
}
function showCommentUser(item: Comment) {
	showUser({ objectId: item.user_id, display_name: item.nick, avatar: item.avatar ?? "" }, item);
}

function operation(action: string, label: string, object: string, input: Record<string, unknown>): Operation {
	return { action, label, object, input: { ...input, requestId: crypto.randomUUID() } };
}
function commentOperation(comment: Comment, action: string, label: string, input: Record<string, unknown> = {}) {
	return operation(
		`/api/manage/comments/${comment.objectId}/${action}`, label,
		`#${comment.objectId} · ${comment.nick || words.anonymous}`,
		{ fingerprint: comment.fingerprint, ...input },
	);
}
function targetId(next: Operation) {
	return /^\/api\/manage\/comments\/([0-9]+)\//u.exec(next.action)?.[1];
}
async function prepare(next: Operation) {
	if (actionBusy || bulkBusy || unknown || reconciling || rowBusy.has(targetId(next) ?? "")) return;
	pending = next;
	await tick();
	if (pending === next && !destroyed) confirmation.showModal();
}
function recordUnknown(next: Operation) {
	const entry = next.action.endsWith("/password") ? { ...next, input: {} } : next;
	if (unknown) unknownQueue = [...unknownQueue, entry];
	else {
		unknown = entry;
		refreshedUnknown = false;
	}
	if (next.action.endsWith("/password")) {
		currentPassword = newPassword = code = "";
		onexpired();
	}
}
async function write(next: Operation) {
	try {
		return await request<{ signedOut?: boolean }>(next.action, next.input);
	} catch (cause) {
		if (cause instanceof Error && cause.message === "WRITE_UNKNOWN") recordUnknown(next);
		throw cause;
	}
}
function setRowBusy(id: string, locked: boolean) {
	const next = new Set(rowBusy);
	if (locked) next.add(id);
	else next.delete(id);
	rowBusy = next;
}
async function refreshModeration(ids: string[], userChanged = false) {
	if (destroyed) return;
	onmoderated?.();
	const tasks: Promise<unknown>[] = [loadRows()];
	if (commentId && ids.includes(commentId)) tasks.push(loadDetail(commentId, threadPage));
	if (userPreview) {
		tasks.push(loadRelated(userPreview.objectId, related?.page));
		if (userChanged || ids.length) tasks.push(loadUser(userPreview.objectId));
	}
	await Promise.all(tasks);
}
function undoSnackbar(text: string, tone: "success" | "error", changes: StatusChange[]) {
	pushSnackbar({
		tone, text,
		...(changes.length ? { actionLabel: words.undo, onAction: () => void undoStatusChanges(changes) } : {}),
	});
}
async function approve(item: Comment) {
	if (unknown || actionBusy || bulkBusy || reconciling || rowBusy.has(item.objectId)) return;
	setRowBusy(item.objectId, true);
	try {
		await write(commentOperation(item, "status", words.approve, { status: "approved" }));
		await refreshModeration([item.objectId]);
		undoSnackbar(words.approvedNotice, "success", [{ id: item.objectId, prevStatus: item.status }]);
	} catch (cause) {
		pushSnackbar({ tone: "error", text: displayError(cause) });
	} finally {
		setRowBusy(item.objectId, false);
	}
}
async function bulkStatus(nextStatus: CommentStatus) {
	if (bulkBusy || actionBusy || unknown || reconciling) return;
	const targets = selectedComments.filter(item => item.status !== nextStatus && !rowBusy.has(item.objectId));
	if (!targets.length) return;
	bulkBusy = true;
	const changes: StatusChange[] = [];
	let failed = 0, uncertain = 0, processed = 0;
	try {
		for (const item of targets) {
			if (unknown || destroyed) break;
			bulkProgress = words.processing(processed + 1, targets.length);
			try {
				await write(commentOperation(item, "status", words[nextStatus], { status: nextStatus }));
				changes.push({ id: item.objectId, prevStatus: item.status });
			} catch (cause) {
				if (cause instanceof Error && cause.message === "WRITE_UNKNOWN") uncertain++;
				else failed++;
			}
			processed++;
		}
		selectedIds = new Set();
		await refreshModeration(changes.map(change => change.id));
		undoSnackbar(words.bulkResult(changes.length, failed, uncertain, targets.length - processed),
			failed || uncertain || processed < targets.length ? "error" : "success", changes);
	} finally {
		bulkBusy = false;
		bulkProgress = "";
	}
}
async function readForWrite<T>(url: string) {
	const controller = new AbortController();
	writeReads.add(controller);
	try {
		return await request<T>(url, undefined, controller.signal);
	} finally {
		writeReads.delete(controller);
	}
}
async function undoStatusChanges(changes: StatusChange[]) {
	if (destroyed) {
		pushSnackbar({ tone: "error", text: words.undoUnavailable });
		return;
	}
	if (unknown) {
		deferredUndo = [...deferredUndo, changes];
		pushSnackbar({ tone: "info", text: words.undoAfterReconcile });
		return;
	}
	if (actionBusy || bulkBusy || reconciling || changes.some(change => rowBusy.has(change.id))) {
		pushSnackbar({ tone: "info", text: words.undoBlocked, actionLabel: words.undo, onAction: () => void undoStatusChanges(changes) });
		return;
	}
	bulkBusy = true;
	const restored: string[] = [];
	let failed = 0, uncertain = 0, processed = 0;
	try {
		for (const change of changes) {
			if (unknown || destroyed) break;
			bulkProgress = words.processing(processed + 1, changes.length);
			try {
				const latest = await readForWrite<Thread>(`/api/manage/comments/${change.id}`);
				await write(commentOperation(latest.item, "status", words.undo, { status: change.prevStatus }));
				restored.push(change.id);
			} catch (cause) {
				if (cause instanceof Error && cause.message === "WRITE_UNKNOWN") uncertain++;
				else if (!aborted(cause)) failed++;
			}
			processed++;
		}
		await refreshModeration(restored);
		if (!destroyed) pushSnackbar({
			tone: failed || uncertain || processed < changes.length ? "error" : "success",
			text: words.undoResult(restored.length, failed, uncertain, changes.length - processed),
		});
	} finally {
		bulkBusy = false;
		bulkProgress = "";
	}
}
async function submit(next: Operation | null) {
	if (!next || actionBusy || bulkBusy || unknown || reconciling || rowBusy.has(targetId(next) ?? "")) return;
	actionBusy = true;
	failure = notice = "";
	try {
		const previous = detail?.item;
		const result = await write(next);
		if (result.signedOut) {
			resetProfileInput();
			onsignout();
			return;
		}
		notice = words.success;
		if (next.action.endsWith("/status") && previous && previous.objectId === targetId(next)) {
			undoSnackbar(words.success, "success", [{ id: previous.objectId, prevStatus: previous.status }]);
		}
		if (mode === "account") await loadAccount(next.action.includes("/sessions/") ? "sessions" : "profile");
		else {
			const target = targetId(next);
			if (target && commentId === target) {
				if (next.action.endsWith("/delete")) clearPanel();
				else {
					if (next.action.endsWith("/edit")) editText = detail?.item.comment ?? "";
					if (next.action.endsWith("/reply")) { replyText = ""; replyOpen = false; }
				}
			}
			await refreshModeration(target ? [target] : [], next.action.includes("/users/"));
		}
	} catch (cause) {
		if (!aborted(cause)) failure = displayError(cause);
	} finally {
		actionBusy = false;
		pending = null;
		if (confirmation?.open) confirmation.close();
	}
}

function restartPanelReads() {
	const reloadDetail = detailLoading;
	const reloadUser = userLoading;
	const reloadRelated = relatedLoading;
	abortPanel();
	if (reloadDetail && commentId) void loadDetail(commentId, threadPage);
	if (userPreview) {
		if (reloadUser) void loadUser(userPreview.objectId);
		if (reloadRelated) void loadRelated(userPreview.objectId, related?.page);
	}
}
function changeFilters() {
	page = 1;
	selectedIds = new Set();
	restartPanelReads();
	void loadRows();
}
function turnPage(next: number) {
	page = next;
	selectedIds = new Set();
	restartPanelReads();
	void loadRows();
}
function toggleSelection(id: string) {
	const next = new Set(selectedIds);
	if (next.has(id)) next.delete(id);
	else next.add(id);
	selectedIds = next;
}
function selectPage(checked: boolean) {
	selectedIds = new Set(checked ? comments.map(item => item.objectId) : []);
}
function userType(type: string) {
	return userStates.includes(type as UserStatus) ? words[type as UserStatus] : words.unknownUser;
}
function changeState(user: User) {
	const banned = user.type === "banned";
	void prepare(operation(
		`/api/manage/users/${user.objectId}/state`, banned ? words.unban : words.ban,
		`${user.display_name} · #${user.objectId}`,
		{ fingerprint: user.fingerprint, type: banned ? "guest" : "banned" },
	));
}
async function reconcile() {
	if (!unknown || writesInFlight()) return;
	const next = unknown;
	reconciling = true;
	failure = "";
	try {
		const target = targetId(next);
		if (target && !next.action.endsWith("/delete")) {
			let result = await readForWrite<Thread>(`/api/manage/comments/${target}`);
			if (next.action.endsWith("/reply") && result.pages > 1)
				result = await readForWrite<Thread>(`/api/manage/comments/${target}?page=${result.pages}`);
			// Keep the original text visible beside the refreshed thread when a reply may have sent.
			if (commentId === target) {
				detailAbort?.abort();
				detail = result;
				commentPreview = result.item;
			}
		}
		if (mode === "account") refreshedUnknown = await loadAccount();
		else {
			const userId = /^\/api\/manage\/users\/([0-9]+)\//u.exec(next.action)?.[1];
			if (userId) {
				const result = await readForWrite<User>(`/api/manage/users/${userId}`);
				if (userPreview?.objectId === userId) selectedUser = userPreview = result;
			}
			refreshedUnknown = await loadRows();
			if (userPreview) await loadRelated(userPreview.objectId, related?.page);
		}
	} catch (cause) {
		if (!aborted(cause)) failure = displayError(cause);
	} finally {
		reconciling = false;
	}
}
function acknowledgeUnknown() {
	unknown = unknownQueue[0] ?? null;
	unknownQueue = unknownQueue.slice(1);
	refreshedUnknown = false;
	failure = "";
	if (!unknown && deferredUndo.length) {
		const changes = deferredUndo.flat();
		deferredUndo = [];
		void undoStatusChanges(changes);
	}
}
</script>

{#snippet commentBody(item: Comment)}
	<div class="comment-text"><CommentContent content={item.comment} /></div>
{/snippet}

{#snippet paging(result: Page<Comment | User>, usePage: (next: number) => void)}
	{#if result.pages > 1}
		<div class="mg-paging">
			<small>{result.page} / {result.pages}</small>
			<button class="btn plain" disabled={result.page <= 1} onclick={() => usePage(result.page - 1)}>{words.prev}</button>
			<button class="btn plain" disabled={result.page >= result.pages} onclick={() => usePage(result.page + 1)}>{words.next}</button>
		</div>
	{/if}
{/snippet}

{#snippet userBadge(type: string)}
	<span class="member-state" class:normal={type === "guest"} class:waiting={type === "unverified"} class:admin={type === "administrator"} class:blocked={type === "banned"}>{userType(type)}</span>
{/snippet}

<svelte:window onkeydown={(event) => { if (event.key === "Escape" && hasDetail && !confirmation?.open && !leaveDialog?.open && matchMedia("(max-width: 1023px)").matches) closeDetail(); }} />
<section class="management">
	{#if failure}<p class="feedback error" role="alert">{failure}</p>{/if}
	{#if notice}<p class="notice" role="status">{notice}</p>{/if}

	{#if unknown}<div class="mg-reconcile-main" class:panel-open={hasDetail}>{@render reconcilePanel()}</div>{/if}

	<div class="mg-layout" class:has-detail={hasDetail}>
	{#if mode === "users"}
		<section class="card directory" class:is-refreshing={listLoading && !!rows} aria-busy={listLoading}>
			<form class="filters" onsubmit={(event) => { event.preventDefault(); changeFilters(); }}>
				<label class="search"><input aria-label={words.userSearch} placeholder={words.userSearch} maxlength="150" bind:value={search} /></label>
				<button class="btn plain" type="submit">{words.searchAction}</button>
				<div class="segments" role="group" aria-label={words.state}>
					{#each userStates as state}
						<button type="button" class:selected={state === userStatus} aria-pressed={state === userStatus} onclick={() => { userStatus = state; changeFilters(); }}>{state === "all" ? words.every : words[state]}</button>
					{/each}
				</div>
			</form>
			{#if rows}
				{#if !rows.items.length}<div class="empty">{words.empty}</div>{:else}
					<div class="member-grid member-labels"><span role="status">{words.users} · {rows.total}</span><span>{words.state}</span><span>{words.linked}</span><span>{words.latest}</span><span></span></div>
					{#each rows.items as item (item.objectId)}
						{#if "display_name" in item}
							<button class="member-grid person" class:active-row={userPreview?.objectId === item.objectId} disabled={actionBusy || !!unknown || reconciling} onclick={() => showUser(item)}>
								<span class="identity"><UserAvatar src={item.avatar} name={item.display_name} /><span class="desc"><b>{item.display_name || words.anonymous}</b><small>{item.email}</small></span></span>
								{@render userBadge(item.type)}
								<span class="discussion">{item.commentCount === undefined ? "—" : `${item.commentCount} ${words.total}`}{#if item.waitingCount}<small>{item.waitingCount} {words.waiting}</small>{/if}</span>
								<span class="seen">{date(item.lastCommentAt)}</span>
								<span class="view-member">{words.detail}</span>
							</button>
						{/if}
					{/each}
				{/if}
				{@render paging(rows, turnPage)}
			{/if}
			{#if !rows && listLoading}{@render listSkeleton()}{/if}
			{#if failure && !rows && !listLoading}<button class="btn soft" onclick={() => void initialize()}>{words.refresh}</button>{/if}
		</section>

	{:else if mode === "comments"}
		<section class="card secondary" class:is-refreshing={listLoading && !!rows} aria-busy={listLoading}>
			<div class="head"><h2>{rows ? `${status === "all" ? words.comments : words[status]} · ${rows.total}` : words.comments}</h2></div>
			<form class="mg-filters" onsubmit={(event) => { event.preventDefault(); changeFilters(); }}>
				<div class="segments" role="group" aria-label={words.commentState}>
					{#each commentStates as state}
						<button type="button" class:selected={state === status} aria-pressed={state === status} onclick={() => { status = state; changeFilters(); }}>{state === "all" ? words.every : words[state]}</button>
					{/each}
				</div>
				<label><input aria-label={words.search} placeholder={words.search} maxlength="150" bind:value={search} /></label>
				<button class="btn plain" type="submit">{words.searchAction}</button>
				<details class="path-filter"><summary>{words.filterPath}</summary><label><input aria-label={words.path} placeholder={words.path} maxlength="500" bind:value={path} /></label></details>
			</form>
			{#if rows}
				{#if comments.length}
					<div class="mg-selection">
						<label><input type="checkbox" checked={selectedComments.length === comments.length} indeterminate={selectedComments.length > 0 && selectedComments.length < comments.length} disabled={bulkBusy || listLoading} onchange={(event) => selectPage(event.currentTarget.checked)} /> {words.selectPage}</label>
					</div>
				{/if}
				{#if selectedIds.size || bulkBusy}
					<div class="mg-bulk-bar" role="group" aria-label={words.bulkActions}>
						<b>{words.selected(selectedIds.size)}</b>
						<button class="btn soft" disabled={bulkBusy || actionBusy || listLoading || !!unknown || reconciling || !approveCount || selectedComments.some(item => rowBusy.has(item.objectId))} onclick={() => void bulkStatus("approved")}>{words.bulkApprove} ({approveCount})</button>
						<button class="btn plain" disabled={bulkBusy || actionBusy || listLoading || !!unknown || reconciling || !spamCount || selectedComments.some(item => rowBusy.has(item.objectId))} onclick={() => void bulkStatus("spam")}>{words.bulkSpam} ({spamCount})</button>
						<button class="btn plain" disabled={bulkBusy} onclick={() => selectedIds = new Set()}>{words.clearSelection}</button>
						{#if bulkBusy}<small role="status">{bulkProgress}</small>{/if}
					</div>
				{/if}
				{#if !rows.items.length}<div class="empty">{words.empty}</div>{/if}
				{#each rows.items as item (item.objectId)}
					{#if "comment" in item}
						<article class="entry comment-row" class:active-row={commentId === item.objectId}>
							<label class="mg-select"><input type="checkbox" aria-label={words.selectComment(item.objectId)} checked={selectedIds.has(item.objectId)} disabled={bulkBusy || listLoading} onchange={() => toggleSelection(item.objectId)} /></label>
							<div class="mg-comment-main">
							<div class="comment-head">
								{#if item.user_id}
									<button class="comment-member" disabled={actionBusy || !!unknown || reconciling} onclick={() => showCommentUser(item)}><UserAvatar src={item.avatar || ""} name={item.nick || words.anonymous} /><b>{item.nick || words.anonymous}</b></button>
								{:else}
									<div class="identity"><UserAvatar src={item.avatar || ""} name={item.nick || words.anonymous} /><b>{item.nick || words.anonymous}</b></div>
								{/if}
								<small>{date(item.insertedAt)} · {words[item.status]}</small>
							</div>
							<p class="article-link">
								{#if commentLink(item.url, blogOrigin)}
									<a href={commentLink(item.url, blogOrigin)!} target="_blank" rel="noopener noreferrer">{item.article || item.url || words.openComment}</a>
								{:else}{item.article || item.url || words.missingSource}{/if}
							</p>
							{@render commentBody(item)}
							<div class="actions">
								{#if item.status === "waiting"}<button class="btn soft" disabled={actionBusy || bulkBusy || !!unknown || reconciling || rowBusy.has(item.objectId)} onclick={() => void approve(item)}>{words.approve}</button>{/if}
								<button class="btn plain" disabled={actionBusy || !!unknown || reconciling} onclick={() => openComment(item, true)}>{words.replyAction}</button>
								<button class="btn plain" disabled={actionBusy || !!unknown || reconciling} aria-expanded={commentId === item.objectId} onclick={() => commentId === item.objectId ? closeDetail() : openComment(item)}>{commentId === item.objectId ? words.collapse : words.context}</button>
							</div>
							</div>
						</article>
					{/if}
				{/each}
				{@render paging(rows, turnPage)}
			{/if}
			{#if !rows && listLoading}{@render listSkeleton()}{/if}
			{#if failure && !rows && !listLoading}<button class="btn soft" onclick={() => void initialize()}>{words.refresh}</button>{/if}
		</section>

	{:else}
		{#if accountView !== "sessions" && account}
			<section class="card secondary">
				<div class="head"><h2>{words.profileTitle}</h2></div>
				<div class="identity"><UserAvatar src={account.avatar} name={account.display_name} /><div class="desc"><b>{account.display_name}</b><small>{account.email}</small></div></div>
				<form class="mg-form" onsubmit={(event) => { event.preventDefault(); if (account) void prepare(operation("/api/manage/account/profile", words.profile, `#${account.objectId}`, { fingerprint: account.fingerprint, display_name: nickname, url: website })); }}>
					<label class="field"><span>{words.nickname}</span><input disabled={accountLoading || actionBusy} bind:value={nickname} maxlength="100" required /></label>
					<label class="field"><span>{words.website}</span><input disabled={accountLoading || actionBusy} type="url" bind:value={website} maxlength="500" required={!!account.url} /></label>
					<button class="btn primary" disabled={actionBusy || accountLoading || !!unknown || reconciling || !nickname.trim() || (nickname === account.display_name && website === account.url)} type="submit">{words.profile}</button>
				</form>
			</section>
			<section class="card secondary">
				<div class="head"><h2>{words.securityTitle}</h2></div>
				<p>{account.twoFactorEnabled ? words.twoFactorEnabled : words.twoFactorOff}</p>
				{#if info?.securityUrl}<a href={info.securityUrl} target="_blank" rel="noopener noreferrer">{words.openSecurity}</a>{:else}<p>{words.securityUnavailable}</p>{/if}
				<details>
					<summary>{words.changePassword}</summary>
					<form class="mg-form" onsubmit={(event) => { event.preventDefault(); if (account) void prepare(operation("/api/manage/account/password", words.password, `#${account.objectId}`, { currentPassword, password: newPassword, code })); }}>
						<label class="field"><span>{words.currentPassword}</span><input disabled={accountLoading || actionBusy} type="password" autocomplete="current-password" bind:value={currentPassword} required maxlength="1024" /></label>
						<label class="field"><span>{words.newPassword}</span><input disabled={accountLoading || actionBusy} type="password" autocomplete="new-password" bind:value={newPassword} required minlength="8" maxlength="128" /></label>
						{#if account.twoFactorEnabled}<label class="field"><span>{words.code}</span><input disabled={accountLoading || actionBusy} bind:value={code} autocomplete="one-time-code" maxlength="16" required /></label>{/if}
						<button class="btn soft" disabled={actionBusy || accountLoading || reconciling || !!unknown} type="submit">{words.password}</button>
					</form>
				</details>
			</section>
		{/if}
		{#if accountView !== "profile" && sessions}
			<section class="card secondary">
				<div class="head"><h2>{words.sessions}</h2></div>
				{#each sessions as session (session.id)}
					<article class="entry session-entry">
						<div class="desc">
							<b>{session.current ? words.current : `${words.session} ${session.id.slice(0, 8)}`}</b>
							<small>{words.created} {date(session.created)}</small>
							<small>{words.expires} {date(session.expires)}</small>
						</div>
						<button class="btn plain" disabled={actionBusy || accountLoading || reconciling || !!unknown} onclick={() => void prepare(operation("/api/manage/sessions/revoke", words.revoke, session.current ? words.current : session.id.slice(0, 8), { id: session.id }))}>{words.revoke}</button>
					</article>
				{:else}<p class="entry">{words.noSessions}</p>
				{/each}
			</section>
		{/if}
		{#if accountLoading}<p role="status">{words.loading}</p>{/if}
		{#if failure && !accountLoading}<button class="btn soft" disabled={actionBusy || reconciling} onclick={() => { if (profileDirty()) void confirmDiscard(() => { resetProfileInput(); void initialize(); }); else void initialize(); }}>{words.refresh}</button>{/if}
	{/if}
	{#if hasDetail && mode !== "account"}
		<button class="mg-scrim" aria-label={words.close} onclick={closeDetail}></button>
		<aside class="card mg-detail-pane" aria-label={userPreview ? words.userDetail : words.context}>
			<header class="mg-pane-header">
				{#if userPreview && returnComment}<button class="btn plain" disabled={actionBusy || !!unknown || reconciling} onclick={() => returnComment && openComment(returnComment)}>{words.backToComment}</button>{/if}
				<h2>{userPreview ? words.userDetail : words.context}</h2>
				<button class="btn plain" disabled={actionBusy || !!unknown || reconciling} onclick={closeDetail} aria-label={words.close}>×</button>
			</header>
			{#if unknown}<div class="mg-reconcile-drawer">{@render reconcilePanel()}</div>{/if}
			{#if commentId}
				{#if commentPreview}
					<div class="comment-head">
						{#if commentPreview.user_id}
							<button class="comment-member" disabled={actionBusy || !!unknown || reconciling} onclick={() => commentPreview && showCommentUser(commentPreview)}><UserAvatar src={commentPreview.avatar || ""} name={commentPreview.nick || words.anonymous} /><b>{commentPreview.nick || words.anonymous}</b></button>
						{:else}
							<div class="identity"><UserAvatar src={commentPreview.avatar || ""} name={commentPreview.nick || words.anonymous} /><b>{commentPreview.nick || words.anonymous}</b></div>
						{/if}
						<small>{words[commentPreview.status]}</small>
					</div>
					<p class="article-link">{commentPreview.article || commentPreview.url || words.missingSource}</p>
					{@render commentBody(commentPreview)}
				{/if}
				{#if detailLoading}<p role="status">{words.loading}</p>{/if}
				{#if detailError}<p role="alert" class="feedback error">{detailError}</p><button class="btn soft" onclick={() => void loadDetail(commentId, threadPage)}>{words.refresh}</button>{/if}
				{#if detail}{@render threadPanel(detail)}{/if}
			{:else if userPreview}
				<div class="identity member-summary">
					<UserAvatar src={userPreview.avatar} name={userPreview.display_name} />
					<div class="desc"><b>{userPreview.display_name || words.anonymous}</b><small>{words.userId} · {userPreview.objectId}</small></div>
					{#if selectedUser}{@render userBadge(selectedUser.type)}{/if}
				</div>
				{#if userLoading}<p role="status">{words.loading}</p>{/if}
				{#if userError}<p class="feedback error" role="alert">{userError}</p><button class="btn soft" onclick={() => userPreview && void loadUser(userPreview.objectId)}>{words.refresh}</button>{/if}
				{#if selectedUser}
					<dl class="user-fields">
						<dt>{words.email}</dt><dd>{selectedUser.email || "—"}</dd>
						<dt>{words.registered}</dt><dd>{date(selectedUser.createdAt)}</dd>
						{#if related?.page === 1}<dt>{words.latest}</dt><dd>{date(related.items[0]?.insertedAt)}</dd>{/if}
						{#if selectedUser.url}<dt>{words.websiteShort}</dt><dd>{selectedUser.url}</dd>{/if}
					</dl>
					<div class="actions">
						{#if selectedUser.type === "guest" || selectedUser.type === "banned"}
							<button class="btn plain" class:danger={selectedUser.type === "guest"} disabled={userLoading || actionBusy || bulkBusy || !!unknown || reconciling} onclick={() => selectedUser && changeState(selectedUser)}>{selectedUser.type === "guest" ? words.ban : words.unban}</button>
						{:else}<small>{selectedUser.type === "administrator" ? words.adminProtected : words.stateProtected}</small>{/if}
					</div>
				{/if}
				<h3 class="related-title">{words.linked}{related ? ` · ${related.total}` : ""}</h3>
				{#if relatedLoading}<p role="status">{words.loading}</p>{/if}
				{#if relatedError}<p class="feedback error" role="alert">{relatedError}</p><button class="btn soft" onclick={() => userPreview && void loadRelated(userPreview.objectId, related?.page)}>{words.refresh}</button>{/if}
				{#if related}
					{#each related.items as item (item.objectId)}
						<section class="linked">
							<small>{item.article || item.url || words.missingSource} · {date(item.insertedAt)}</small>
							{@render commentBody(item)}
							<div class="actions">
								<small>{words[item.status]}</small>
								{#if item.status === "waiting"}<button class="btn soft" disabled={actionBusy || bulkBusy || !!unknown || reconciling || rowBusy.has(item.objectId)} onclick={() => void approve(item)}>{words.approve}</button>{/if}
								<button class="btn plain" disabled={actionBusy || !!unknown || reconciling} onclick={() => openComment(item)}>{words.detail}</button>
							</div>
						</section>
					{:else}<p>{words.noRelated}</p>
					{/each}
					{@render paging(related, (next) => { if (userPreview) void loadRelated(userPreview.objectId, next); })}
				{/if}
			{/if}
		</aside>
	{/if}
	</div>
</section>

{#snippet threadPanel(thread: Thread)}
	<section class="mg-thread">
		<h3>{words.context}</h3>
		{#each thread.thread as sibling (sibling.objectId)}
			{#if sibling.objectId !== thread.item.objectId}
				<div class="linked">
					<small>{sibling.nick || words.anonymous} · {date(sibling.insertedAt)} · {words[sibling.status]}</small>
					{@render commentBody(sibling)}
					<button class="btn plain" disabled={actionBusy || bulkBusy || reconciling || detailLoading || rowBusy.has(thread.item.objectId) || !!unknown} onclick={() => openComment(sibling)}>{words.detail}</button>
				</div>
			{/if}
		{/each}
		{#if thread.pages > 1}
			<div class="mg-paging">
				<small>{thread.page} / {thread.pages}</small>
				<button class="btn plain" disabled={actionBusy || !!unknown || reconciling || thread.page <= 1} onclick={() => void loadDetail(thread.item.objectId, thread.page - 1)}>{words.prev}</button>
				<button class="btn plain" disabled={actionBusy || !!unknown || reconciling || thread.page >= thread.pages} onclick={() => void loadDetail(thread.item.objectId, thread.page + 1)}>{words.next}</button>
			</div>
		{/if}
		{#if replyOpen || replyText}
			<label class="field"><span>{words.replyTo} {thread.item.nick || words.anonymous}</span><textarea rows="3" maxlength="20000" bind:value={replyText}></textarea></label>
			<button class="btn primary" disabled={actionBusy || bulkBusy || reconciling || detailLoading || rowBusy.has(thread.item.objectId) || !!unknown || !replyText.trim()} onclick={() => void prepare(commentOperation(thread.item, "reply", words.reply, { comment: replyText }))}>{words.reply}</button>
		{/if}
		<details>
			<summary>{words.moreActions}</summary>
			<label class="field"><span>{words.original}</span><textarea rows="4" maxlength="20000" bind:value={editText}></textarea></label>
			<div class="actions">
				<button class="btn soft" disabled={actionBusy || bulkBusy || reconciling || detailLoading || rowBusy.has(thread.item.objectId) || !!unknown || !editText.trim() || editText === thread.item.comment} onclick={() => void prepare(commentOperation(thread.item, "edit", words.edit, { comment: editText }))}>{words.edit}</button>
				{#each commentStates as next}
					{#if next !== "all" && next !== thread.item.status}
						<button class="btn plain" disabled={actionBusy || bulkBusy || reconciling || detailLoading || rowBusy.has(thread.item.objectId) || !!unknown} onclick={() => void prepare(commentOperation(thread.item, "status", words[next], { status: next }))}>{words[next]}</button>
					{/if}
				{/each}
				<button class="btn plain danger" disabled={actionBusy || bulkBusy || reconciling || detailLoading || rowBusy.has(thread.item.objectId) || !!unknown} onclick={() => void prepare(commentOperation(thread.item, "delete", words.remove))}>{words.remove}</button>
			</div>
		</details>
	</section>
{/snippet}

<dialog bind:this={confirmation} aria-labelledby="manage-action-title" oncancel={(event) => { if (actionBusy) event.preventDefault(); }} onclose={() => { pending = null; }}>
	{#if pending}
		<header><h2 id="manage-action-title">{pending.label}</h2></header>
		<div class="inside">
			<p>{pending.object}</p>
			{#if pending.action.endsWith("/delete") && detail}
				<p>{words.deleteNotice}</p><p>{words.deleteCount} {detail.deleteCount} {words.total}。</p>
			{:else if pending.action.endsWith("/reply")}<p>{words.notifications}</p>
			{:else if pending.action.endsWith("/state")}<p>{pending.input.type === "banned" ? words.banEffect : words.unbanEffect}</p>
			{:else if pending.action.endsWith("/password")}<p>{words.passwordEffect}</p>
			{:else if pending.action.endsWith("/revoke") && pending.object === words.current}<p>{words.currentEffect}</p>
			{/if}
		</div>
		<footer>
			<button class="btn plain" disabled={actionBusy} onclick={() => confirmation.close()}>{words.cancel}</button>
			<button class="btn primary" class:danger-btn={pending.action.endsWith("/delete") || (pending.action.endsWith("/state") && pending.input.type === "banned") || (pending.action.endsWith("/revoke") && pending.object === words.current)} disabled={actionBusy} onclick={() => void submit(pending)}>{actionBusy ? words.saving : words.confirm}</button>
		</footer>
	{/if}
</dialog>

<dialog bind:this={leaveDialog} aria-labelledby="discard-title" onclose={() => { if (!leaveDialog.open) discardAction = undefined; }}>
	<header><h2 id="discard-title">{words.discardTitle}</h2></header>
	<div class="inside"><p>{words.leave}</p></div>
	<footer>
		<button class="btn plain" onclick={() => leaveDialog.close()}>{words.stay}</button>
		<button class="btn primary danger-btn" onclick={discard}>{words.discard}</button>
	</footer>
</dialog>

{#snippet reconcilePanel()}
	<section class="card secondary mg-reconcile">
		<h2>{words.reconcile}</h2>
		<p>{words.unknown}</p>
		{#if unknown}<p>{unknown.object} · {unknown.label}</p>{/if}
		{#if failure}<p class="feedback error" role="alert">{failure}</p>{/if}
		<div class="actions">
			<button class="btn soft" disabled={actionBusy || bulkBusy || rowBusy.size > 0 || reconciling} onclick={() => void reconcile()}>{reconciling ? words.loading : words.refresh}</button>
			<button class="btn plain" disabled={reconciling || !refreshedUnknown} onclick={acknowledgeUnknown}>{words.resultUnknown}</button>
		</div>
	</section>
{/snippet}
{#snippet listSkeleton()}
	<div class="skeleton list" role="status" aria-label={words.loading}>
		{#each Array(5) as _}
			<div class="skeleton-row"><span></span><span></span></div>
		{/each}
	</div>
{/snippet}

<style>
.management, .mg-layout { display: grid; gap: 1rem; min-width: 0; }
.mg-layout > section { min-width: 0; }
.mg-layout > .secondary { width: 100%; }
.mg-layout.has-detail { grid-template-columns: minmax(0, 1fr) clamp(350px, 36vw, 440px); gap: 18px; align-items: start; }
.mg-detail-pane { position: sticky; top: calc(var(--header) + 16px); max-height: calc(100dvh - var(--header) - 32px); overflow: auto; min-width: 0; padding: 18px; }
.mg-pane-header { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.mg-pane-header h2 { flex: 1; margin: 0; font-size: 1rem; }
.mg-scrim, .mg-reconcile-drawer { display: none; }
.mg-reconcile .actions { flex-wrap: wrap; }
.is-refreshing { opacity: .82; transition: opacity .16s ease; }
.comment-row { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; align-items: start; padding: 18px 12px; margin-inline: -12px; border-radius: 12px; }
.mg-comment-main { min-width: 0; }
.mg-select { padding-top: 8px; }
.mg-selection, .mg-bulk-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 10px 0; }
.mg-selection label { display: flex; align-items: center; gap: 8px; }
.mg-select input, .mg-selection input { width: 18px; height: 18px; padding: 0; accent-color: var(--primary); flex: none; }
.mg-bulk-bar { padding: 10px 12px; border-radius: 12px; background: var(--soft); color: var(--ink); }
.active-row { background: var(--active); border-radius: 12px; }
.comment-head small { margin-left: 0; }
.mg-layout.has-detail .segments { max-width: 100%; flex-wrap: wrap; }
.mg-layout.has-detail .directory .search { min-width: 0; max-width: none; flex-basis: 100%; }
.mg-layout.has-detail .directory .member-grid { grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.mg-layout.has-detail .directory .member-labels { display: none; }
.mg-layout.has-detail .directory .person .identity { grid-row: span 2; }
.mg-layout.has-detail .directory .person .seen { grid-column: 1; }
.mg-layout.has-detail .directory .discussion { flex-wrap: wrap; }
.mg-layout.has-detail .directory .view-member { font-size: 13px; }
.mg-detail-pane .related-title { margin-top: 20px; }
@media (max-width: 1023px) {
	.mg-reconcile-main.panel-open { display: none; }
	.mg-reconcile-drawer { display: block; margin-bottom: 16px; }
	.mg-layout.has-detail { grid-template-columns: minmax(0, 1fr); }
	.mg-scrim { display: block; position: fixed; inset: 0; z-index: 9; background: color-mix(in srgb, var(--ink) 32%, transparent); border-radius: 0; }
	.mg-detail-pane { position: fixed; inset: 0 0 0 auto; z-index: 10; width: min(100%, 440px); max-height: 100dvh; height: 100dvh; border-radius: 0; box-shadow: 0 0 24px color-mix(in srgb, var(--ink) 16%, transparent); animation: mg-drawer-in .18s ease-out; }
}
@keyframes mg-drawer-in { from { transform: translateX(100%); } to { transform: translateX(0); } }
@media (prefers-reduced-motion: reduce) { .mg-detail-pane { animation: none; } .is-refreshing { transition: none; } }
.mg-filters, .comment-head, .session-entry, .mg-paging { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
.mg-filters { margin-bottom: .6rem; }
.mg-paging { justify-content: flex-end; }
.mg-paging small { margin-right: auto; }
.path-filter { flex-basis: 100%; }
.path-filter input { width: 100%; margin-top: .6rem; }
.mg-thread { padding: 1rem; margin-top: .7rem; border-radius: .75rem; border: 1px solid var(--line); }
.mg-thread :global(textarea) { width: 100%; resize: vertical; }
.mg-thread details, .mg-form { margin-top: .75rem; }
.mg-thread .actions { margin-top: .75rem; }
.session-entry { justify-content: space-between; }
.entry .article-link, .mg-detail-pane .article-link { margin: .5rem 0; font-size: .85rem; color: var(--muted); }
.article-link a { color: var(--primary); }
.comment-head { justify-content: space-between; }
.comment-head .identity, .comment-member { display: flex; align-items: center; gap: .5rem; }
.desc { min-width: 0; overflow-wrap: anywhere; }
.comment-text, .user-fields dd { min-width: 0; overflow-wrap: anywhere; }
.discussion small { white-space: nowrap; }
.seen { font-size: .8rem; }
.management .directory .search input { flex: 1; min-width: 0; width: 100%; }
.management .directory .filters { flex-wrap: wrap; }
.management .entry .actions, .mg-detail-pane .actions { flex-wrap: wrap; }
.management .btn, dialog .btn { width: fit-content; }
dialog { margin: auto; }

details summary { cursor: pointer; color: var(--primary); margin: .75rem 0; }
@media (max-width: 650px) {
	.management input, .management textarea { font-size: 16px; }
	.management button, dialog button { min-height: 44px; }

	.mg-thread { padding: .75rem; }
}
</style>
