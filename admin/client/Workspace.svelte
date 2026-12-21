<script lang="ts">
import { onMount, tick } from "svelte";
import logoLight from "../../cache/admin-assets/logo-light.webp";
import logoDark from "../../cache/admin-assets/logo-dark.webp";
import "./desk.css";
import "./workspace.css";
import { route } from "./routes";
import { request, ApiFailure, message } from "./request";
import {
	clearAccountOfflineDrafts,
	createIndexedDbOfflineStore,
	notifyServiceWorkerSessionCleared,
} from "./studio-offline";
import type { DraftDetail } from "../shared/contracts";
import type { Overview } from "../shared/analytics";
import Login from "./Login.svelte";
import Shell from "./Shell.svelte";
import Articles from "./Articles.svelte";
import Writing from "./Writing.svelte";
import PublishPanel from "./PublishPanel.svelte";
import LazyPage from "./LazyPage.svelte";
import type { Job } from "../shared/publishing";
import { jobStatus, running } from "./publication";
type User = { id: number; name: string };
let user: User | null = null;
let state:
	| { configured: boolean; blogOrigin: string; requireTotp?: boolean; testEnvironment?: string }
	| undefined;
let loading = true,
	expired = false,
	error = "",
	dark =
		(localStorage.getItem("desk-theme") ||
			(matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light")) === "dark";
$: logo = dark ? logoDark : logoLight;
$: document.documentElement.classList.toggle("dark", dark);
$: document.documentElement.dataset.theme = dark ? "dark" : "light";
function toggle() {
	dark = !dark;
	localStorage.setItem("desk-theme", dark ? "dark" : "light");
}
let hash = location.hash;
let address = hash;
let poll: ReturnType<typeof setTimeout>;
let receiptError = "";
function receive(next: Job) {
	clearTimeout(poll);
	job = next;
	receiptError = "";
	if (running(next)) poll = setTimeout(() => void refreshReceipt(next.id), 1600);
}
async function refreshReceipt(id: string) {
	try {
		const next = await request<Job>("/api/jobs/" + id);
		if (job?.id === id) receive(next);
	} catch (cause) {
		if (job?.id === id) receiptError = message(cause);
	}
}
$: current = route(hash);
$: page = current.page;
let editor: { canLeave(): boolean; afterLogin(): void } | undefined;
let management: { canLeave(): boolean } | undefined;
let studio: { canLeave(): boolean; afterLogin(): void } | undefined;
let collection: { canLeave(): boolean; addFiles(): void } | undefined;
let settings: { canLeave(): boolean; afterLogin():void } | undefined;
const studioOfflineStore = createIndexedDbOfflineStore();
function clearStudioOfflineDrafts(accountId: number | string | null | undefined): Promise<void> {
	if (accountId === null || accountId === undefined) return Promise.resolve();
	try {
		notifyServiceWorkerSessionCleared();
	} catch {
		/* Service worker messaging is best-effort and must never block logout. */
	}
	return clearAccountOfflineDrafts(studioOfflineStore, location.origin, accountId)
		.then(() => undefined)
		.catch(() => undefined);
}
let revision: DraftDetail | null = null;
let job: Job | null = null;
let waiting: number | null = null;
let reauth: HTMLDialogElement;
let serial = 0;
function canLeave() {
	return [editor, management, studio, collection, settings].every(
		(view) => !view || view.canLeave(),
	);
}
function go(target: string) {
	if (!canLeave()) return;
	history.pushState(null, "", "#" + target);
	commitRoute();
}
function commitRoute() {
	clearTimeout(poll);
	address = hash = location.hash;
	error = receiptError = "";
	revision = null;
	job = null;
	window.scrollTo(0, 0);
}
function back() {
	if (canLeave()) commitRoute();
	else history.replaceState(null, "", location.pathname + location.search + address);
}
async function count() {
	const token = serial;
	try {
		const report = await request<Overview>("/api/overview");
		if (token === serial) waiting = report.comments.data?.waiting ?? null;
	} catch {
		if (token === serial) waiting = null;
	}
}
function expire() {
	if (user && !expired) {
		expired = true;
		void tick().then(() => reauth?.showModal());
	}
}
async function init() {
	loading = true;
	error = "";
	try {
		state = await request("/api/status");
		if (!state?.configured) throw new ApiFailure("NOT_CONFIGURED");
		const me = await request<User>("/api/me");
		await login(me);
	} catch (cause) {
		if (!(cause instanceof ApiFailure && cause.code === "UNAUTHORIZED")) error = message(cause);
	} finally {
		loading = false;
	}
}
async function login(me: User) {
	if (user && me.id !== user.id) {
		const previousId = user.id;
		clear(true);
		loading = true;
		await clearStudioOfflineDrafts(previousId);
		location.reload();
		return;
	}
	user = me;
	serial++;
	expired = false;
	reauth?.close();
	if (route(hash).page !== "home") void count();
	editor?.afterLogin();
	studio?.afterLogin();
	settings?.afterLogin();
}
function clear(skipStudioOfflineCleanup = false) {
	const previousId = user?.id;
	try {
		for (const key of Object.keys(sessionStorage))
			if (key.startsWith("dc:receipt:")) sessionStorage.removeItem(key);
	} catch {
		/* No receipt storage available. */
	}
	clearTimeout(poll);
	serial++;
	user = null;
	expired = false;
	revision = null;
	job = null;
	waiting = null;
	error = "";
	reauth?.close();
	if (!skipStudioOfflineCleanup) void clearStudioOfflineDrafts(previousId);
}
async function logout() {
	if (!canLeave()) return;
	const previousId = user?.id;
	clear(true);
	void clearStudioOfflineDrafts(previousId);
	loading = true;
	history.replaceState(null, "", "#home");
	hash = "#home";
	try {
		await request("/api/logout", {});
	} catch {
		error = "本页已清空，但无法确认会话已撤销。请重新连接后重试退出。";
	} finally {
		loading = false;
	}
}
onMount(() => {
	void init();
	window.addEventListener("admin:expired", expire);
	return () => {
		clearTimeout(poll);
		window.removeEventListener("admin:expired", expire);
	};
});
</script>
<svelte:window onhashchange={back}/>
{#if loading}<div class="empty" role="status">正在加载…</div>
{:else if !user}
 {#if error}<div class="empty" role="alert">{error}<button class="soft" onclick={error.includes("撤销")?logout:init}>重试</button></div>
 {:else}<Login {dark} {logo} {toggle} requireTotp={state?.requireTotp} onlogin={login}/>{/if}
{:else}
 {#if page==="write"}
 {#key hash}<Writing bind:this={editor} {go} {dark} {toggle} params={current.params} onaddress={v=>address=v}/>{/key}
 {:else}
 <Shell {page} {logo} {dark} {toggle} {go} {user} {logout} {waiting} blogOrigin={state?.blogOrigin||""} add={()=>collection?.addFiles()}>
 {#key hash}
 {#if page==="home"||page==="posts"}<Articles home={page==="home"} {go} params={current.params} blogOrigin={state?.blogOrigin||""} onaddress={v=>address=v} bind:waiting/>
 {:else if page==="music"||page==="wallpapers"}
 <LazyPage loader={()=>import("./CollectionDesk.svelte")} let:value>
 <svelte:component this={value.default} bind:this={collection} mode={page} receipt={job} onexpired={expire} blogOrigin={state?.blogOrigin||""} onpublish={(v:DraftDetail)=>revision=v}/>
 </LazyPage>
 {:else if page==="notes"}
 <LazyPage loader={()=>import("./DynamicStudio.svelte")} let:value><svelte:component this={value.default} bind:this={studio} embedded={true} embeddedUser={user} embeddedDark={dark} onexpired={expire}/></LazyPage>
 {:else if page==="account"||page==="sessions"||page==="users"||page==="comments"}
 <LazyPage loader={()=>import("./Management.svelte")} let:value>
 <svelte:component this={value.default} bind:this={management} mode={page==="sessions"?"account":page} accountView={page==="sessions"?"sessions":"profile"} onexpired={expire} onsignout={clear} onmoderated={count} blogOrigin={state?.blogOrigin||""} initialStatus={page==="comments"?"waiting":"all"}/>
 </LazyPage>
 {:else if page==="settings"}
 <LazyPage loader={()=>import("./SiteDesk.svelte")} let:value><svelte:component this={value.default} bind:this={settings} initial={current.params.get("tab")} receipt={job} onjob={receive} {go}/></LazyPage>
 {:else if page==="analytics"}
 <LazyPage loader={()=>import("./Insights.svelte")} let:value><svelte:component this={value.default} params={current.params} {go}/></LazyPage>
 {:else}
 <div class="compat">
 {#if page==="history"}<LazyPage loader={()=>import("./Publishing.svelte")} let:value><svelte:component this={value.default} onexpired={expire} initialJobId={current.params.get("job")}/></LazyPage>{/if}
 </div>
 {/if}
 {/key}
 {#if job&&(page!=="settings"||receiptError)}<div class="receipt" role="status"><button class="soft" onclick={()=>go("history?job="+job?.id)}>{jobStatus(job)} · 查看记录</button>
 {#if receiptError}<button class="text" onclick={()=>job&&refreshReceipt(job.id)}>{receiptError} · 重新查询</button>{/if}</div>{/if}
 </Shell>
 {#if revision}<PublishPanel detail={revision} kind="publish" onclose={()=>revision=null} onjob={receive}/>{/if}
 {/if}
 {#if expired}<dialog bind:this={reauth} class="reauth" oncancel={e=>e.preventDefault()}><Login {logo} {dark} {toggle} expired requireTotp={state?.requireTotp} onlogin={login}/></dialog>{/if}
{/if}
{#if state?.testEnvironment}<small class="isolation">{state.testEnvironment}</small>{/if}
