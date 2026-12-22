<script context="module" lang="ts">
export type PrimaryActionState = { disabled: boolean; reason?: string };
</script>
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
import { clearSwr, setCacheOwner, getSwr, setSwr } from "./swr-cache";
import { jobs, hydrateTasks, upsertTask, resetTaskCenter, setTaskNavigation, retainTaskCenter } from "./task-center";
import { normalizeRouteHash, saveRouteScroll, getRouteScroll, clearWorkspaceState, startRouteHistory, pushRouteHistory, replaceRouteHistory, trustedRouteHistory } from "./workspace-state";
import CommandPalette from "./CommandPalette.svelte";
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
let hash = normalizeRouteHash(location.hash);
let address = hash;
let routeHistory = startRouteHistory(hash);
let skipNextBackGuard = false;
let restoringScroll = false;
let writeSeq = 0;
let writeKey = "";
let palette: CommandPalette;
let shell: Shell;
let releaseTaskCenter: (() => void) | undefined;
let primaryAction: PrimaryActionState = { disabled: false };
function syncPrimaryAction(action: PrimaryActionState) { primaryAction = action; }
$: primaryDisabled = primaryAction.disabled || ((page === "wallpapers" || page === "music") && !collection);
$: primaryTitle = primaryAction.reason || (primaryDisabled ? "正在加载…" : "");
function receive(next: Job) {
	job = next;
	upsertTask(next);
}
$: if (job) job = $jobs.find(item => item.id === job?.id) ?? job;
$: current = route(hash);
$: page = current.page;
let editor: { canLeave(): boolean; afterLogin(): void } | undefined;
let management: { canLeave(proceed?: () => void): boolean } | undefined;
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
function canLeave(proceed?: () => void) {
	return [editor, management, studio, collection, settings].every(
		(view) => !view || (view === management ? management.canLeave(proceed) : view.canLeave()),
	);
}
function documentKey(raw: string) {
	const { params } = route(raw);
	return params.get("draft") || params.get("path") || "new:" + ++writeSeq;
}
if (route(hash).page === "write") writeKey = documentKey(hash);
function onaddress(value: string) {
	address = normalizeRouteHash(value);
	if (route(address).page !== "write") hash = address;
	replaceRouteHistory(routeHistory, address);
	history.replaceState(routeHistory, "", address);
}
function go(target: string): boolean {
	let next = normalizeRouteHash(target);
	const destination = route(next);
	if (destination.page === "write" && !destination.params.has("from") && ["home", "posts"].includes(route(address).page)) {
		destination.params.set("from", address.slice(1));
		next = normalizeRouteHash("write?" + destination.params);
	}
	if (next === address) return true;
	if (!canLeave(() => { go(target); })) return false;
	saveRouteScroll(address, window.scrollY);
	if (route(address).page === "write" && routeHistory.dcIdx > 0 &&
		routeHistory.dcFrom === next && normalizeRouteHash(route(address).params.get("from") || "home") === next) {
		skipNextBackGuard = true;
		history.back();
		return true;
	}
	routeHistory = pushRouteHistory(routeHistory, address, next);
	history.pushState(routeHistory, "", next);
	commitRoute(next, false);
	return true;
}
function commitRoute(next: string, restore: boolean) {
	const oldPage = route(address).page;
	const nextPage = route(next).page;
	if (nextPage === "write") writeKey = documentKey(next);
	address = hash = next;
	error = "";
	revision = null;
	syncPrimaryAction({ disabled: false });
	restoringScroll = restore;
	if (oldPage === "write" && nextPage !== "write") void hydrateTasks();
	const y = restore ? getRouteScroll(next) : undefined;
	if (oldPage !== nextPage || restore) void tick().then(() => {
		if (address === next && !(restore && (nextPage === "posts" || nextPage === "home"))) window.scrollTo(0, y ?? 0);
	});
}
function back() {
	const next = normalizeRouteHash(location.hash);
	if (next === address) return;
	const pendingState = history.state;
	if (!skipNextBackGuard && !canLeave(() => {
		history.replaceState(pendingState, "", next);
		back();
	})) {
		history.replaceState(routeHistory, "", address);
		return;
	}
	skipNextBackGuard = false;
	saveRouteScroll(address, window.scrollY);
	routeHistory = trustedRouteHistory(history.state, next) ?? startRouteHistory(next);
	history.replaceState(routeHistory, "", next);
	commitRoute(next, true);
}
async function count() {
	const token = serial;
	try {
		const cached = getSwr<Overview>("/api/overview");
		if (cached) waiting = cached.data.comments.data?.waiting ?? null;
		const report = await request<Overview>("/api/overview");
		if (token === serial) {
			setSwr("/api/overview", report);
			waiting = report.comments.data?.waiting ?? null;
		}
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
	releaseTaskCenter ||= retainTaskCenter();
	setCacheOwner(me.id);
	setTaskNavigation(go);
	void hydrateTasks();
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
	clearSwr();
	clearWorkspaceState();
	resetTaskCenter();
	releaseTaskCenter = undefined;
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
	if (!canLeave(() => void logout())) return;
	const previousId = user?.id;
	clear(true);
	void clearStudioOfflineDrafts(previousId);
	loading = true;
	history.replaceState(null, "", "#home");
	hash = "#home";
	address = hash;
	routeHistory = startRouteHistory(hash);
	history.replaceState(routeHistory, "", hash);
	try {
		await request("/api/logout", {});
	} catch {
		error = "本页已清空，但无法确认会话已撤销。请重新连接后重试退出。";
	} finally {
		loading = false;
	}
}
onMount(() => {
	history.replaceState(routeHistory, "", hash);
	const previousRestoration = history.scrollRestoration;
	history.scrollRestoration = "manual";
	void init();
	window.addEventListener("admin:expired", expire);
	return () => {
		history.scrollRestoration = previousRestoration;
		releaseTaskCenter?.();
		window.removeEventListener("admin:expired", expire);
	};
});
</script>
<svelte:window onhashchange={back} onpopstate={back}/>
{#if loading}<div class="empty" role="status">正在加载…</div>
{:else if !user}
 {#if error}<div class="empty" role="alert">{error}<button class="soft" onclick={error.includes("撤销")?logout:init}>重试</button></div>
 {:else}<Login {dark} {logo} {toggle} requireTotp={state?.requireTotp} onlogin={login}/>{/if}
{:else}
 {#if page==="write"}
 {#key writeKey}<Writing bind:this={editor} {go} {dark} {toggle} params={current.params} {onaddress}/>{/key}
 {:else}
 <Shell bind:this={shell} {page} {logo} {dark} {toggle} {go} {user} {logout} {waiting} {primaryDisabled} {primaryTitle} openPalette={()=>palette?.open()} blogOrigin={state?.blogOrigin||""} add={()=>collection?.addFiles()}>
 {#key page}
 {#if page==="home"||page==="posts"}<Articles home={page==="home"} {go} params={current.params} ownerId={user.id} restoreScroll={restoringScroll} blogOrigin={state?.blogOrigin||""} {onaddress} bind:waiting/>
 {:else if page==="music"||page==="wallpapers"}
 <LazyPage variant="cards" loader={()=>import("./CollectionDesk.svelte")} let:value>
 <svelte:component this={value.default} bind:this={collection} mode={page} receipt={job} onexpired={expire} blogOrigin={state?.blogOrigin||""} onpublish={(v:DraftDetail)=>revision=v} onactionstate={syncPrimaryAction}/>
 </LazyPage>
 {:else if page==="notes"}
 <LazyPage variant="studio" loader={()=>import("./DynamicStudio.svelte")} let:value><svelte:component this={value.default} bind:this={studio} embedded={true} embeddedUser={user} embeddedDark={dark} onexpired={expire}/></LazyPage>
 {:else if page==="account"||page==="sessions"||page==="users"||page==="comments"}
 <LazyPage variant="list" loader={()=>import("./Management.svelte")} let:value>
 <svelte:component this={value.default} bind:this={management} mode={page==="sessions"?"account":page} accountView={page==="sessions"?"sessions":"profile"} onexpired={expire} onsignout={clear} onmoderated={count} blogOrigin={state?.blogOrigin||""} initialStatus={page==="comments"?"waiting":"all"}/>
 </LazyPage>
 {:else if page==="settings"}
 <LazyPage variant="settings" loader={()=>import("./SiteDesk.svelte")} let:value><svelte:component this={value.default} bind:this={settings} initial={current.params.get("tab")} receipt={job} onjob={receive} {go}/></LazyPage>
 {:else if page==="analytics"}
 <LazyPage variant="analytics" loader={()=>import("./Insights.svelte")} let:value><svelte:component this={value.default} params={current.params} {go}/></LazyPage>
 {:else}
 <div class="compat">
 {#if page==="history"}<LazyPage variant="history" loader={()=>import("./Publishing.svelte")} let:value><svelte:component this={value.default} onexpired={expire} initialJobId={current.params.get("job")}/></LazyPage>{/if}
 </div>
 {/if}
 {/key}
 </Shell>
 {#if revision}<PublishPanel detail={revision} kind="publish" onclose={()=>revision=null} onjob={receive}/>{/if}
 {/if}
 {#if !expired}<CommandPalette bind:this={palette} {go} {toggle} {dark} blogOrigin={state?.blogOrigin||""} openTasks={page==="write"?undefined:()=>shell?.openTasks()}/>{/if}
 {#if expired}<dialog bind:this={reauth} class="reauth" oncancel={e=>e.preventDefault()}><Login {logo} {dark} {toggle} expired requireTotp={state?.requireTotp} onlogin={login}/></dialog>{/if}
{/if}
{#if state?.testEnvironment}<small class="isolation">{state.testEnvironment}</small>{/if}
