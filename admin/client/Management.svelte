<script lang="ts">
import { onMount, tick } from "svelte";
import type {
	Account, BackendSession, Comment, CommentStatus, ManagementInfo,
	Page, Thread, User, UserStatus,
} from "../shared/management.js";
import { apiMessage, connectionMessage } from "./i18n.js";
import { words } from "./management-words.js";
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

const commentStates = ["waiting", "all", "approved", "spam"] as const;
const userStates = ["all", "guest", "unverified", "banned", "administrator"] as const;
let info: ManagementInfo | null = null;
let rows: Page<Comment | User> | null = null;
let detail: Thread | null = null;
let selectedUser: User | null = null;
let related: Page<Comment> | null = null;
let relatedError = "";
let account: Account | null = null;
let sessions: BackendSession[] | null = null;
let search = "";
let path = "";
let status: CommentStatus | "all" = initialStatus === "all" ? "all" : "waiting";
let userStatus: UserStatus | "all" = "all";
let page = 1;
let editText = "";
let replyText = "";
let replyOpen = false;
let nickname = "";
let website = "";
let currentPassword = "";
let newPassword = "";
let code = "";
let busy = false;
let failure = "";
let notice = "";
let unknown: Operation | null = null;
let refreshedUnknown = false;
let pending: Operation | null = null;
let userDialog: HTMLDialogElement;
let confirmation: HTMLDialogElement;
let lastMode = mode;
let lastAccountView = accountView;

function date(value?: string) {
	if (!value) return "—";
	const parsed = new Date(value);
	return Number.isNaN(parsed.valueOf()) ? "—" : parsed.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}

async function request<T>(url: string, input?: Record<string, unknown>) {
	let result: Result<T>;
	try {
		const response = await fetch(url, {
			credentials: "same-origin",
			cache: "no-store",
			...(input ? {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(input),
			} : {}),
		});
		result = await response.json() as Result<T>;
	} catch {
		throw new Error(input ? "WRITE_UNKNOWN" : connectionMessage());
	}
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

async function run(task: () => Promise<void>) {
	if (busy) return;
	busy = true;
	failure = notice = "";
	try {
		await task();
	} catch (cause) {
		failure = displayError(cause);
	} finally {
		busy = false;
	}
}

function threadDirty() {
	return !!detail && (editText !== detail.item.comment || !!replyText);
}

function profileDirty() {
	return !!account && (nickname !== account.display_name || website !== account.url || !!currentPassword || !!newPassword || !!code);
}

export function canLeave() {
	return !busy && (!threadDirty() && !profileDirty() && !unknown || window.confirm(words.leave));
}

async function loadRows() {
	const query = new URLSearchParams({ page: String(page), search });
	if (mode === "users") {
		query.set("directory", "1");
		if (userStatus !== "all") query.set("userStatus", userStatus);
	} else {
		query.set("status", status);
		if (path) query.set("path", path);
	}
	const result = await request<Page<Comment | User>>(`/api/manage/${mode === "users" ? "users" : "comments"}?${query}`);
	if (page > 1 && page > result.pages) {
		page = Math.max(1, result.pages);
		await loadRows();
		return;
	}
	rows = result;
}

async function loadAccount() {
	account = await request<Account>("/api/manage/account");
	nickname = account.display_name;
	website = account.url;
}

async function initialize() {
	await run(async () => {
		if (mode === "account") {
			if (accountView !== "sessions") {
				await loadAccount();
				info = await request<ManagementInfo>("/api/manage/info");
			}
			if (accountView !== "profile") sessions = await request<BackendSession[]>("/api/manage/sessions");
		} else {
			await loadRows();
		}
	});
}

onMount(() => void initialize());
$: if (mode !== lastMode || accountView !== lastAccountView) {
	lastMode = mode;
	lastAccountView = accountView;
	rows = detail = selectedUser = account = sessions = null;
	search = path = editText = replyText = currentPassword = newPassword = code = "";
	status = initialStatus === "all" ? "all" : "waiting";
	userStatus = "all";
	page = 1;
	pending = unknown = null;
	void initialize();
}

function closeDetail() {
	if (unknown || busy || (threadDirty() && !window.confirm(words.leave))) return;
	detail = null;
	replyOpen = false;
}

async function openComment(id: string, threadPage = 1, preserve = false, reply = false) {
	if (unknown || (!preserve && detail?.item.objectId !== id && threadDirty() && !window.confirm(words.leave)))
		return;
	if (!preserve && detail?.item.objectId === id) {
		if (reply) replyOpen = true;
		return;
	}
	await run(async () => {
		detail = await request<Thread>(`/api/manage/comments/${id}?page=${threadPage}`);
		if (!preserve) {
			editText = detail.item.comment;
			replyText = "";
			replyOpen = reply;
		}
	});
}

async function loadRelated(id: string, number = 1) {
	relatedError = "";
	try {
		related = await request<Page<Comment>>(`/api/manage/comments?${new URLSearchParams({ page: String(number), userId: id, pageSize: "8" })}`);
	} catch (cause) {
		relatedError = displayError(cause);
	}
}

async function showUser(id: string) {
	if (unknown) return;
	await run(async () => {
		selectedUser = await request<User>(`/api/manage/users/${id}`);
		related = null;
		relatedError = "";
		await tick();
		if (!userDialog.open) userDialog.showModal();
		await loadRelated(id);
	});
}

function userClosed() {
	selectedUser = null;
	related = null;
}

function operation(action: string, label: string, object: string, input: Record<string, unknown>): Operation {
	return { action, label, object, input: { ...input, requestId: crypto.randomUUID() } };
}

async function prepare(next: Operation) {
	if (busy || unknown) return;
	pending = next;
	await tick();
	confirmation.showModal();
}

function commentOperation(comment: Comment, action: string, label: string, input: Record<string, unknown> = {}) {
	return operation(
		`/api/manage/comments/${comment.objectId}/${action}`,
		label,
		`#${comment.objectId} · ${comment.nick || words.anonymous}`,
		{ fingerprint: comment.fingerprint, ...input },
	);
}

async function approve(item: Comment) {
	if (!unknown) await submit(commentOperation(item, "status", words.approve, { status: "approved" }));
}

async function submit(next: Operation | null) {
	if (!next) return;
	await run(async () => {
		let result: { signedOut?: boolean };
		try {
			result = await request(next.action, next.input);
		} catch (cause) {
			if (cause instanceof Error && cause.message === "WRITE_UNKNOWN") {
				unknown = next.action.endsWith("/password")
					? { ...next, input: {} }
					: next;
				refreshedUnknown = false;
				selectedUser && userDialog.open && userDialog.close();
				if (next.action.endsWith("/password")) {
					currentPassword = newPassword = code = "";
					onexpired();
				}
			}
			throw cause;
		} finally {
			pending = null;
			if (confirmation?.open) confirmation.close();
		}
		if (result.signedOut) {
			currentPassword = newPassword = code = "";
			onsignout();
			return;
		}
		notice = words.success;
		if (next.action.startsWith("/api/manage/comments/")) onmoderated?.();
		if (next.action.includes("/sessions/")) {
			sessions = await request("/api/manage/sessions");
		} else if (mode === "account") {
			await loadAccount();
		} else {
			const target = /^\/api\/manage\/comments\/([0-9]+)\//u.exec(next.action)?.[1];
			if (target && detail?.item.objectId === target) {
				if (next.action.endsWith("/delete")) {
					detail = null;
					replyText = editText = "";
				} else {
					const hadEdit = editText !== detail.item.comment;
					detail = await request<Thread>(`/api/manage/comments/${target}`);
					if (!hadEdit || next.action.endsWith("/edit")) editText = detail.item.comment;
					if (next.action.endsWith("/reply")) {
						replyText = "";
						replyOpen = false;
					}
				}
			}
			if (selectedUser) {
				const id = selectedUser.objectId;
				if (next.action.includes("/users/"))
					selectedUser = await request<User>(`/api/manage/users/${id}`);
				await loadRelated(id, related?.page);
			}
			await loadRows();
		}
	});
}

function changeFilters() {
	page = 1;
	rows = null;
	void run(loadRows);
}

function turnPage(next: number) {
	page = next;
	void run(loadRows);
}

function userType(type: string) {
	return userStates.includes(type as UserStatus) ? words[type as UserStatus] : words.unknownUser;
}

function changeState(user: User) {
	const banned = user.type === "banned";
	void prepare(operation(
		`/api/manage/users/${user.objectId}/state`,
		banned ? words.unban : words.ban,
		`${user.display_name} · #${user.objectId}`,
		{ fingerprint: user.fingerprint, type: banned ? "guest" : "banned" },
	));
}

async function reconcile() {
	await run(async () => {
		const target = /^\/api\/manage\/comments\/([0-9]+)\//u.exec(unknown?.action ?? "")?.[1];
		if (target && !unknown?.action.endsWith("/delete")) {
			let result = await request<Thread>(`/api/manage/comments/${target}`);
			if (unknown?.action.endsWith("/reply") && result.pages > 1)
				result = await request<Thread>(`/api/manage/comments/${target}?page=${result.pages}`);
			// Keep the original text visible beside the refreshed thread when a reply may have sent.
			if (mode === "comments" && detail?.item.objectId === target) detail = result;
		}
		if (mode === "account") {
			if (accountView !== "sessions") await loadAccount();
			if (accountView !== "profile") sessions = await request<BackendSession[]>("/api/manage/sessions");
		} else await loadRows();
		refreshedUnknown = true;
	});
}
</script>

{#snippet commentBody(item: Comment)}
	<div class="comment-text"><CommentContent content={item.comment} /></div>
{/snippet}

{#snippet paging(result: Page<Comment | User>, usePage: (next: number) => void)}
	{#if result.pages > 1}
		<div class="mg-paging">
			<small>{result.page} / {result.pages}</small>
			<button class="btn plain" disabled={busy || result.page <= 1} onclick={() => usePage(result.page - 1)}>{words.prev}</button>
			<button class="btn plain" disabled={busy || result.page >= result.pages} onclick={() => usePage(result.page + 1)}>{words.next}</button>
		</div>
	{/if}
{/snippet}

{#snippet userBadge(type: string)}
	<span class="member-state" class:normal={type === "guest"} class:waiting={type === "unverified"} class:admin={type === "administrator"} class:blocked={type === "banned"}>{userType(type)}</span>
{/snippet}

<section class="management" aria-busy={busy}>
	{#if failure}<p class="feedback error" role="alert">{failure}</p>{/if}
	{#if notice}<p class="notice" role="status">{notice}</p>{/if}
	{#if busy}<p role="status" class="mg-status">{words.loading}</p>{/if}
	{#if unknown}
		<section class="card secondary">
			<h2>{words.reconcile}</h2>
			<p>{words.unknown}</p>
			<div class="actions">
				<button class="btn soft" disabled={busy} onclick={() => void reconcile()}>{words.refresh}</button>
				<button class="btn plain" disabled={busy || !refreshedUnknown} onclick={() => { unknown = null; refreshedUnknown = false; failure = ""; }}>{words.resultUnknown}</button>
			</div>
		</section>
	{/if}

	{#if mode === "users"}
		<section class="card directory">
			<form class="filters" onsubmit={(event) => { event.preventDefault(); changeFilters(); }}>
				<label class="search"><input aria-label={words.userSearch} placeholder={words.userSearch} maxlength="150" bind:value={search} /></label>
				<button class="btn plain" type="submit" disabled={busy}>{words.searchAction}</button>
				<div class="segments" role="group" aria-label={words.state}>
					{#each userStates as state}
						<button type="button" class:selected={state === userStatus} aria-pressed={state === userStatus} disabled={busy} onclick={() => { userStatus = state; changeFilters(); }}>{state === "all" ? words.every : words[state]}</button>
					{/each}
				</div>
			</form>
			{#if rows}
				{#if !rows.items.length}<div class="empty">{words.empty}</div>{:else}
					<div class="member-grid member-labels"><span role="status">{words.users} · {rows.total}</span><span>{words.state}</span><span>{words.linked}</span><span>{words.latest}</span><span></span></div>
					{#each rows.items as item (item.objectId)}
						{#if "display_name" in item}
							<button class="member-grid person" disabled={busy || !!unknown} onclick={() => void showUser(item.objectId)}>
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
			{#if failure && !rows}<button class="btn soft" disabled={busy} onclick={() => void initialize()}>{words.refresh}</button>{/if}
		</section>

	{:else if mode === "comments"}
		<section class="card secondary">
			<div class="head"><h2>{rows ? `${status === "all" ? words.comments : words[status]} · ${rows.total}` : words.comments}</h2></div>
			<form class="mg-filters" onsubmit={(event) => { event.preventDefault(); changeFilters(); }}>
				<div class="segments" role="group" aria-label={words.commentState}>
					{#each commentStates as state}
						<button type="button" class:selected={state === status} aria-pressed={state === status} disabled={busy} onclick={() => { status = state; changeFilters(); }}>{state === "all" ? words.every : words[state]}</button>
					{/each}
				</div>
				<label><input aria-label={words.search} placeholder={words.search} maxlength="150" bind:value={search} /></label>
				<button class="btn plain" type="submit" disabled={busy}>{words.searchAction}</button>
				<details class="path-filter"><summary>{words.filterPath}</summary><label><input aria-label={words.path} placeholder={words.path} maxlength="500" bind:value={path} /></label></details>
			</form>
			{#if rows}
				{#if !rows.items.length}<div class="empty">{words.empty}</div>{/if}
				{#each rows.items as item (item.objectId)}
					{#if "comment" in item}
						<article class="entry">
							<div class="comment-head">
								{#if item.user_id}
									<button class="comment-member" disabled={busy || !!unknown} onclick={() => void showUser(item.user_id)}><UserAvatar src={item.avatar || ""} name={item.nick || words.anonymous} /><b>{item.nick || words.anonymous}</b></button>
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
								{#if item.status === "waiting"}<button class="btn soft" disabled={busy || !!unknown} onclick={() => void approve(item)}>{words.approve}</button>{/if}
								<button class="btn plain" disabled={busy || !!unknown} onclick={() => void openComment(item.objectId, 1, false, true)}>{words.replyAction}</button>
								<button class="btn plain" disabled={busy || !!unknown} aria-expanded={detail?.item.objectId === item.objectId} onclick={() => detail?.item.objectId === item.objectId ? closeDetail() : void openComment(item.objectId)}>{detail?.item.objectId === item.objectId ? words.collapse : words.context}</button>
							</div>
							{#if detail?.item.objectId === item.objectId}
								{@render threadPanel(detail)}
							{/if}
						</article>
					{/if}
				{/each}
				{@render paging(rows, turnPage)}
			{/if}
			{#if detail && !rows?.items.some((item) => item.objectId === detail?.item.objectId)}
				<div class="entry"><h3>#{detail.item.objectId} · {detail.item.nick || words.anonymous}</h3>{@render threadPanel(detail)}<button class="btn plain" disabled={busy || !!unknown} onclick={closeDetail}>{words.collapse}</button></div>
			{/if}
			{#if failure && !rows}<button class="btn soft" disabled={busy} onclick={() => void initialize()}>{words.refresh}</button>{/if}
		</section>

	{:else}
		{#if accountView !== "sessions" && account}
			<section class="card secondary">
				<div class="head"><h2>{words.profileTitle}</h2></div>
				<div class="identity"><UserAvatar src={account.avatar} name={account.display_name} /><div class="desc"><b>{account.display_name}</b><small>{account.email}</small></div></div>
				<form class="mg-form" onsubmit={(event) => { event.preventDefault(); if (account) void prepare(operation("/api/manage/account/profile", words.profile, `#${account.objectId}`, { fingerprint: account.fingerprint, display_name: nickname, url: website })); }}>
					<label class="field"><span>{words.nickname}</span><input bind:value={nickname} maxlength="100" required /></label>
					<label class="field"><span>{words.website}</span><input type="url" bind:value={website} maxlength="500" required={!!account.url} /></label>
					<button class="btn primary" disabled={busy || !!unknown || !nickname.trim() || (nickname === account.display_name && website === account.url)} type="submit">{words.profile}</button>
				</form>
			</section>
			<section class="card secondary">
				<div class="head"><h2>{words.securityTitle}</h2></div>
				<p>{account.twoFactorEnabled ? words.twoFactorEnabled : words.twoFactorOff}</p>
				{#if info?.securityUrl}<a href={info.securityUrl} target="_blank" rel="noopener noreferrer">{words.openSecurity}</a>{:else}<p>{words.securityUnavailable}</p>{/if}
				<details>
					<summary>{words.changePassword}</summary>
					<form class="mg-form" onsubmit={(event) => { event.preventDefault(); if (account) void prepare(operation("/api/manage/account/password", words.password, `#${account.objectId}`, { currentPassword, password: newPassword, code })); }}>
						<label class="field"><span>{words.currentPassword}</span><input type="password" autocomplete="current-password" bind:value={currentPassword} required maxlength="1024" /></label>
						<label class="field"><span>{words.newPassword}</span><input type="password" autocomplete="new-password" bind:value={newPassword} required minlength="8" maxlength="128" /></label>
						{#if account.twoFactorEnabled}<label class="field"><span>{words.code}</span><input bind:value={code} autocomplete="one-time-code" maxlength="16" required /></label>{/if}
						<button class="btn soft" disabled={busy || !!unknown} type="submit">{words.password}</button>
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
						<button class="btn plain" disabled={busy || !!unknown} onclick={() => void prepare(operation("/api/manage/sessions/revoke", words.revoke, session.current ? words.current : session.id.slice(0, 8), { id: session.id }))}>{words.revoke}</button>
					</article>
				{:else}<p class="entry">{words.noSessions}</p>
				{/each}
			</section>
		{/if}
		{#if failure && !busy}<button class="btn soft" onclick={() => { if (!profileDirty() || window.confirm(words.leave)) void initialize(); }}>{words.refresh}</button>{/if}
	{/if}
</section>

{#snippet threadPanel(thread: Thread)}
	<section class="mg-thread">
		<h3>{words.context}</h3>
		{#each thread.thread as sibling (sibling.objectId)}
			{#if sibling.objectId !== thread.item.objectId}
				<div class="linked">
					<small>{sibling.nick || words.anonymous} · {date(sibling.insertedAt)} · {words[sibling.status]}</small>
					{@render commentBody(sibling)}
					<button class="btn plain" disabled={busy || !!unknown} onclick={() => void openComment(sibling.objectId)}>{words.detail}</button>
				</div>
			{/if}
		{/each}
		{#if thread.pages > 1}
			<div class="mg-paging">
				<small>{thread.page} / {thread.pages}</small>
				<button class="btn plain" disabled={busy || !!unknown || thread.page <= 1} onclick={() => void openComment(thread.item.objectId, thread.page - 1, true)}>{words.prev}</button>
				<button class="btn plain" disabled={busy || !!unknown || thread.page >= thread.pages} onclick={() => void openComment(thread.item.objectId, thread.page + 1, true)}>{words.next}</button>
			</div>
		{/if}
		{#if replyOpen || replyText}
			<label class="field"><span>{words.replyTo} {thread.item.nick || words.anonymous}</span><textarea rows="3" maxlength="20000" bind:value={replyText}></textarea></label>
			<button class="btn primary" disabled={busy || !!unknown || !replyText.trim()} onclick={() => void prepare(commentOperation(thread.item, "reply", words.reply, { comment: replyText }))}>{words.reply}</button>
		{/if}
		<details>
			<summary>{words.moreActions}</summary>
			<label class="field"><span>{words.original}</span><textarea rows="4" maxlength="20000" bind:value={editText}></textarea></label>
			<div class="actions">
				<button class="btn soft" disabled={busy || !!unknown || !editText.trim() || editText === thread.item.comment} onclick={() => void prepare(commentOperation(thread.item, "edit", words.edit, { comment: editText }))}>{words.edit}</button>
				{#each commentStates as next}
					{#if next !== "all" && next !== thread.item.status}
						<button class="btn plain" disabled={busy || !!unknown} onclick={() => void prepare(commentOperation(thread.item, "status", words[next], { status: next }))}>{words[next]}</button>
					{/if}
				{/each}
				<button class="btn plain danger" disabled={busy || !!unknown} onclick={() => void prepare(commentOperation(thread.item, "delete", words.remove))}>{words.remove}</button>
			</div>
		</details>
	</section>
{/snippet}

<dialog class="side member-detail" bind:this={userDialog} aria-labelledby="user-detail-title" onclose={userClosed} oncancel={(event) => { if (busy) event.preventDefault(); }}>
	{#if selectedUser}
		<header><h2 id="user-detail-title">{words.userDetail}</h2><button class="btn plain" disabled={busy} onclick={() => userDialog.close()} aria-label={words.close}>×</button></header>
		<div class="inside">
			<div class="identity member-summary">
				<UserAvatar src={selectedUser.avatar} name={selectedUser.display_name} />
				<div class="desc"><b>{selectedUser.display_name || words.anonymous}</b><small>{words.userId} · {selectedUser.objectId}</small></div>
				{@render userBadge(selectedUser.type)}
			</div>
			<dl class="user-fields">
				<dt>{words.email}</dt><dd>{selectedUser.email || "—"}</dd>
				<dt>{words.registered}</dt><dd>{date(selectedUser.createdAt)}</dd>
				{#if related?.page === 1}<dt>{words.latest}</dt><dd>{date(related.items[0]?.insertedAt)}</dd>{/if}
				{#if selectedUser.url}<dt>{words.websiteShort}</dt><dd>{selectedUser.url}</dd>{/if}
			</dl>
			<h3 class="related-title">{words.linked}{related ? ` · ${related.total}` : ""}</h3>
			{#if failure}<p class="feedback error" role="alert">{failure}</p>{/if}
			{#if relatedError}<p class="feedback error" role="alert">{relatedError}</p>{/if}
			{#if busy}<p role="status">{words.loading}</p>{/if}
			{#if related}
				{#each related.items as item (item.objectId)}
					<section class="linked">
						<small>{item.article || item.url || words.missingSource} · {date(item.insertedAt)}</small>
						{@render commentBody(item)}
						<div class="actions">
							<small>{words[item.status]}</small>
							{#if item.status === "waiting"}<button class="btn soft" disabled={busy || !!unknown} onclick={() => void approve(item)}>{words.approve}</button>{/if}
						</div>
					</section>
				{:else}<p>{words.noRelated}</p>
				{/each}
				{@render paging(related, (next) => { if (selectedUser) void run(() => loadRelated(selectedUser!.objectId, next)); })}
			{/if}
			{#if relatedError}<button class="btn soft" disabled={busy} onclick={() => { if (selectedUser) void run(() => loadRelated(selectedUser!.objectId)); }}>{words.refresh}</button>{/if}
		</div>
		<footer>
			{#if selectedUser.type === "guest" || selectedUser.type === "banned"}
				<button class="btn plain" class:danger={selectedUser.type === "guest"} disabled={busy || !!unknown} onclick={() => selectedUser && changeState(selectedUser)}>{selectedUser.type === "guest" ? words.ban : words.unban}</button>
			{:else}<small>{selectedUser.type === "administrator" ? words.adminProtected : words.stateProtected}</small>{/if}
			<button class="btn primary" disabled={busy} onclick={() => userDialog.close()}>{words.done}</button>
		</footer>
	{/if}
</dialog>

<dialog bind:this={confirmation} aria-labelledby="manage-action-title" oncancel={(event) => { if (busy) event.preventDefault(); }} onclose={() => { pending = null; }}>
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
			<button class="btn plain" disabled={busy} onclick={() => confirmation.close()}>{words.cancel}</button>
			<button class="btn primary" disabled={busy} onclick={() => void submit(pending)}>{busy ? words.saving : words.confirm}</button>
		</footer>
	{/if}
</dialog>

<style>
.management { display: grid; gap: 1rem; min-width: 0; }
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
.entry .article-link { margin: .5rem 0; font-size: .85rem; color: var(--muted); }
.article-link a { color: var(--primary); }
.comment-head { justify-content: space-between; }
.comment-head .identity, .comment-member { display: flex; align-items: center; gap: .5rem; }
.desc { min-width: 0; overflow-wrap: anywhere; }
.comment-text, .user-fields dd { min-width: 0; overflow-wrap: anywhere; }
.discussion small { white-space: nowrap; }
.seen { font-size: .8rem; }
.management .directory .search input { flex: 1; min-width: 0; width: 100%; }
.management .directory .filters { flex-wrap: wrap; }
.management .entry .actions, .inside .actions { flex-wrap: wrap; }
.management .btn, dialog .btn { width: fit-content; }
dialog { margin: auto; }
dialog.member-detail { margin-left: auto; margin-right: 1rem; }
details summary { cursor: pointer; color: var(--primary); margin: .75rem 0; }
@media (max-width: 650px) {
	.management input, .management textarea { font-size: 16px; }
	.management button, dialog button { min-height: 44px; }
	dialog.member-detail { margin: auto auto 0; }
	.mg-thread { padding: .75rem; }
}
</style>
