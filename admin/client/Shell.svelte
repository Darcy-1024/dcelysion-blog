<script lang="ts">
import badge from "../../cache/admin-assets/badge64.png";
import { pages, primary, more, type Page } from "./routes";
import Icon from "./Icon.svelte";
import ThemeButton from "./ThemeButton.svelte";
import UserAvatar from "./UserAvatar.svelte";
export let page: Page;
export let user: { name: string };
export let logo: string;
export let dark: boolean;
export let toggle: () => void;
export let logout: () => void;
export let go: (target: string) => void;
export let add: () => void;
export let blogOrigin: string;
export let waiting: number | null;
let expanded = Object.hasOwn(more, page);
let collapsed = localStorage.getItem("admin-compact") === "yes";
let drawer = false;
let profile: HTMLDialogElement;
let opener: HTMLButtonElement;
let rail: HTMLElement;
function openDrawer() {
	drawer = true;
	requestAnimationFrame(() => rail.querySelector("button")?.focus());
}
function close() {
	drawer = false;
	opener?.focus();
}
function navigate(key: string) {
	profile.close();
	drawer = false;
	go(key);
}
$: if (Object.hasOwn(more, page)) expanded = true;
</script>
<svelte:window onkeydown={e=>{if(e.key==="Escape"&&drawer&&!profile.open)close()}}/>
<div class="frame" class:collapsed class:drawer>
 <aside class="rail" bind:this={rail}>
 <button class="brand" onclick={()=>navigate("home")} aria-label="DcElysion 首页"><img class="wordmark" src={logo} alt="DcElysion"/><img class="badge" src={badge} alt="Dc"/></button>
 <nav aria-label="主导航">
 {#each Object.entries(primary) as [key,[label,icon]]}
 <button class="row" class:chosen={key===page} title={label} aria-label={label} aria-current={page===key?"page":undefined} onclick={()=>navigate(key)}><Icon name={icon}/><span>{label}</span>{#if key==="comments"&&waiting}<small class="counter">{waiting}</small>{/if}</button>
 {/each}
 <hr/>
 <button class="row more" aria-label="更多" aria-expanded={expanded} title="更多" onclick={()=>expanded=!expanded}><Icon name="more-3"/><span>更多</span><Icon name={expanded?"up":"down"} size={16}/></button>
 {#if expanded}<div class="extra">{#each Object.entries(more) as [key,[label,icon]]}
 <button class="row" class:chosen={key===page} aria-label={label} title={label} onclick={()=>navigate(key)}><Icon name={icon}/><span>{label}</span></button>
 {/each}</div>{/if}
 {#if blogOrigin}<a href={blogOrigin} target="_blank" rel="noreferrer" class="row mobile"><Icon name="external-link"/><span>查看博客</span></a>{/if}
 </nav>
 <button class="profile" aria-label="账号菜单" onclick={()=>profile.showModal()}><UserAvatar src="" name={user.name}/><span><b>{user.name}</b><small>管理员</small></span><Icon name="chevrons-up-down" size={17}/></button>
 </aside>
 {#if drawer}<button class="scrim" aria-label="关闭菜单" onclick={close}></button>{/if}
 <main inert={drawer}><header class="top">
 <div class="left">
 <button class="icon desktop" aria-label={collapsed?"展开侧栏":"收起侧栏"} onclick={()=>{collapsed=!collapsed;localStorage.setItem("admin-compact",collapsed?"yes":"no")}}><Icon name={collapsed?"sidebar-left-open":"sidebar-left"}/></button>
 <button class="mobile icon" aria-label="导航菜单" bind:this={opener} onclick={openDrawer}><img class="badge" src={badge} alt="Dc"/></button>
 <i class="sep desktop"></i><h1>{pages[page][0]}</h1></div>
 <div class="actions"><ThemeButton {dark} {toggle}/>
 {#if blogOrigin}<i class="sep desktop"></i><a class="plain desktop" href={blogOrigin} target="_blank" rel="noreferrer">查看博客<Icon name="external-link" size={16}/></a>{/if}
 {#if page==="home"||page==="posts"}<button class="primary" onclick={()=>go("write")}><Icon name="add"/>写文章</button>
 {:else if page==="wallpapers"||page==="music"}<button class="primary" onclick={add}><Icon name="add"/>{page==="music"?"添加歌曲":"添加壁纸"}</button>{/if}
 </div></header>
 <div class={"wrap "+page}><slot/></div>
 </main>
 <footer class="bottom" inert={drawer}>
 {#each Object.entries(primary).slice(0,4) as [key,[label,icon]]}
 <button class:current={page===key} onclick={()=>navigate(key)}><Icon name={icon}/><span>{label}</span></button>
 {/each}
 <button onclick={openDrawer}><Icon name="menu"/><span>更多</span></button>
 </footer>
</div>
<dialog class="popover" bind:this={profile} aria-label="账号菜单"><div class="inside">
 {#each ["account","sessions"] as key}
 <button class="row" onclick={()=>navigate(key)}><Icon name={pages[key as Page][1]}/><span>{pages[key as Page][0]}</span></button>
 {/each}
 <button class="row" onclick={toggle}><Icon name={dark?"sun":"moon"}/><span>{dark?"浅色模式":"深色模式"}</span></button>
 <hr/><button class="row" onclick={()=>{profile.close();logout()}}><Icon name="exit-door"/><span>退出登录</span></button>
 <button class="row" onclick={()=>profile.close()}><Icon name="close"/><span>关闭</span></button>
</div></dialog>
