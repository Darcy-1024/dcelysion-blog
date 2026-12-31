<script lang="ts">
import badge from "../../cache/admin-assets/badge64.png";
import { pages, primary, navGroups, type Page } from "./routes";
import { jobStatus, running } from "./publication";
import { publishWords } from "./i18n";
import { jobs, runningCount, recentFailureCount, pollError, retryTaskPoll, snackbars, dismissSnackbar, hydrateTasks, taskListStatus } from "./task-center";
import { progressActive } from "./workspace-state";
import Icon from "./Icon.svelte";
import ThemeButton from "./ThemeButton.svelte";
import UserAvatar from "./UserAvatar.svelte";
export let page: Page;
export let user: { name: string };
export let logo: string;
export let dark: boolean;
export let toggle: () => void;
export let logout: () => void;
export let go: (target: string) => boolean;
export let add: () => void;
export let blogOrigin: string;
export let waiting: number | null;
export let primaryDisabled = false;
export let primaryTitle = "";
export let openPalette: () => void = () => {};
let collapsed = localStorage.getItem("admin-compact") === "yes";
let drawer = false;
let narrow = matchMedia("(max-width: 850px)").matches;
let profile = false;
let tasksOpen = false;
let profileButton: HTMLButtonElement;
let taskButton: HTMLButtonElement;
let profileMenu: HTMLElement;
let taskMenu: HTMLElement;
let opener: HTMLButtonElement;
let rail: HTMLElement;
function openDrawer() {
	drawer = true;
	requestAnimationFrame(() => rail.querySelector("button")?.focus());
}
function close() {
	drawer = false;
	profile = false;
	opener?.focus();
}
function navigate(key: string) {
	if (!go(key)) return;
	profile = false;
	tasksOpen = false;
	drawer = false;
}
export function openTasks() {
	profile = false;
	tasksOpen = true;
	void hydrateTasks();
}
function toggleTasks() {
	if (tasksOpen) tasksOpen = false;
	else openTasks();
}
function refreshVisibleTasks() {
	if (document.visibilityState === "visible") void hydrateTasks();
}
function outside(event: PointerEvent) {
	const target = event.target as Node;
	if (profile && !profileButton?.contains(target) && !profileMenu?.contains(target)) profile = false;
	if (tasksOpen && !taskButton?.contains(target) && !taskMenu?.contains(target)) tasksOpen = false;
}
function escape(event: KeyboardEvent) {
	if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
	if (tasksOpen) { tasksOpen = false; taskButton?.focus(); }
	else if (profile) { profile = false; profileButton?.focus(); }
	else if (drawer) close();
}
</script>
<svelte:window onkeydown={escape} onpointerdown={outside} onresize={()=>{narrow=matchMedia("(max-width: 850px)").matches;if(!narrow)drawer=false}}/>
<svelte:document onvisibilitychange={refreshVisibleTasks}/>
<div class="frame" class:collapsed class:drawer>
 <aside class="rail" bind:this={rail} inert={narrow&&!drawer}>
 <button class="brand" onclick={()=>navigate("home")} aria-label="DcElysion 首页"><img class="wordmark" src={logo} alt="DcElysion"/><img class="badge" src={badge} alt="Dc"/></button>
 <nav aria-label="主导航">
 {#each navGroups as group}
 <div class="nav-group">
 {#if group.label}<div class="nav-label">{group.label}</div>{/if}
 {#each group.keys as key}
 <button class="row" class:chosen={key===page} title={pages[key][0]} aria-label={pages[key][0]} aria-current={page===key?"page":undefined} onclick={()=>navigate(key)}><Icon name={pages[key][1]}/><span>{key==="music"?"音乐":key==="wallpapers"?"壁纸":pages[key][0]}</span>{#if key==="comments"&&waiting}<small class="counter">{waiting}</small>{/if}</button>
 {/each}
 </div>
 {/each}
 {#if blogOrigin}<a href={blogOrigin} target="_blank" rel="noreferrer" class="row mobile"><Icon name="external-link"/><span>查看博客</span></a>{/if}
 </nav>
 <button class="profile" bind:this={profileButton} aria-label="账号菜单" aria-expanded={profile} aria-haspopup="menu" onclick={()=>{profile=!profile;tasksOpen=false}}><UserAvatar src="" name={user.name}/><span><b>{user.name}</b><small>管理员</small></span><Icon name="chevrons-up-down" size={17}/></button>
 </aside>
 <button class="scrim" aria-label="关闭菜单" inert={!drawer} onclick={close}></button>
 <main inert={drawer}><header class="top">
 <div class="left">
 <button class="icon desktop" aria-label={collapsed?"展开侧栏":"收起侧栏"} onclick={()=>{collapsed=!collapsed;localStorage.setItem("admin-compact",collapsed?"yes":"no")}}><Icon name={collapsed?"sidebar-left-open":"sidebar-left"}/></button>
 <button class="mobile icon" aria-label="导航菜单" bind:this={opener} onclick={openDrawer}><img class="badge" src={badge} alt="Dc"/></button>
 <i class="sep desktop"></i><h1>{pages[page][0]}</h1></div>
 <div class="actions"><ThemeButton {dark} {toggle}/>
 <button class="soft palette-trigger" aria-label="命令面板" onclick={openPalette}><Icon name="search" size={20}/><span>跳转…</span><kbd>Ctrl K</kbd></button>
 <button class="icon task-trigger" bind:this={taskButton} aria-label="任务中心" aria-expanded={tasksOpen} onclick={toggleTasks}><Icon name="history"/>{#if $runningCount}<small class="task-badge">{$runningCount}</small>{:else if $recentFailureCount||Object.keys($pollError).length}<small class="task-dot"></small>{/if}</button>
 {#if blogOrigin}<i class="sep desktop"></i><a class="plain desktop" href={blogOrigin} target="_blank" rel="noreferrer">查看博客<Icon name="external-link" size={16}/></a>{/if}
 {#if page==="home"||page==="posts"}<button class="primary" aria-label="写文章" disabled={primaryDisabled} title={primaryTitle} onclick={()=>go("write")}><Icon name="add"/><span>写文章</span></button>
 {:else if page==="wallpapers"||page==="music"}<button class="primary" aria-label={page==="music"?"添加歌曲":"添加壁纸"} disabled={primaryDisabled} title={primaryTitle} onclick={add}><Icon name="add"/><span>{page==="music"?"添加歌曲":"添加壁纸"}</span></button>{/if}
 </div>{#if $progressActive}<div class="linear-progress" role="progressbar" aria-label="正在加载"><span></span></div>{/if}</header>
 <div class={"wrap "+page}><slot/></div>
 </main>
 <footer class="bottom" inert={drawer}>
 {#each Object.entries(primary).slice(0,4) as [key,[label,icon]]}
 <button class:current={page===key} onclick={()=>navigate(key)}><Icon name={icon}/><span>{label}</span>{#if key==="comments"&&waiting}<small class="counter">{waiting}</small>{/if}</button>
 {/each}
 <button onclick={openDrawer}><Icon name="menu"/><span>更多</span></button>
 </footer>
 <div class="desk-popover account-popover" class:shown={profile} inert={!profile} bind:this={profileMenu} role="menu" aria-label="账号菜单">
 {#each ["account","sessions"] as key}
 <button role="menuitem" class="row" onclick={()=>navigate(key)}><Icon name={pages[key as Page][1]}/><span>{pages[key as Page][0]}</span></button>
 {/each}
 <button role="menuitem" class="row" onclick={toggle}><Icon name={dark?"sun":"moon"}/><span>{dark?"浅色模式":"深色模式"}</span></button>
 <hr/><button role="menuitem" class="row" onclick={logout}><Icon name="exit-door"/><span>退出登录</span></button>
 </div>
 <section class="desk-popover task-popover" class:shown={tasksOpen} inert={!tasksOpen} bind:this={taskMenu} aria-label="任务中心">
 <header><h2>任务中心</h2><button class="icon" aria-label="关闭" onclick={()=>tasksOpen=false}><Icon name="close"/></button></header>
 <div class="task-center-list" aria-busy={$taskListStatus.loading}>
 {#if $taskListStatus.error}<p class="empty" role="alert">{$taskListStatus.error} <button class="text" onclick={hydrateTasks}>重试</button></p>{/if}
 {#each $jobs as task (task.id)}
 <div class="task-center-row">
 <button class="row" onclick={()=>navigate("history?job="+encodeURIComponent(task.id))}><Icon name={running(task)?"time":task.status==="failed"?"cloud-alert":"cloud-check"}/><span><b>{task.snapshot.path}</b><small>{jobStatus(task)} · {publishWords.stages[task.stage]||task.stage}</small></span><Icon name="right" size={16}/></button>
 {#if $pollError[task.id]}<button class="text" onclick={()=>retryTaskPoll(task.id)}>查询失败 · 重试</button>{/if}
 </div>
 {:else}
  {#if $taskListStatus.loading}<p class="empty" role="status">正在读取任务…</p>
  {:else if !$taskListStatus.error}<p class="empty">暂无任务</p>{/if}
 {/each}
 </div>
 <button class="text task-all" onclick={()=>navigate("history")}>查看全部发布记录 <Icon name="arrow-right" size={16}/></button>
 </section>
 <div class="snackbar-region" aria-live="polite">
 {#each $snackbars.slice(0,1) as snack (snack.id)}
 <div class="desk-snackbar" class:snack-error={snack.tone==="error"}><span>{snack.text}</span>{#if snack.onAction}<button onclick={()=>{snack.onAction?.();dismissSnackbar(snack.id)}}>{snack.actionLabel}</button>{/if}<button aria-label="关闭" onclick={()=>dismissSnackbar(snack.id)}><Icon name="close" size={18}/></button></div>
 {/each}
 </div>
</div>
