<script lang="ts">
import { onMount } from "svelte";
import type { ArticlePage, ArticleRow } from "../shared/articles";
import type {Insights} from "../shared/insights";
import type { Overview } from "../shared/analytics";
import { message, privateImage, request } from "./request";
import Icon from "./Icon.svelte";
export let home: boolean;
export let go: (url: string) => void;
export let waiting: number | null;
let data: ArticlePage | undefined, report: Overview | undefined;
let error = "",
	todoError = "",
	search = "",
	category = "",
	tag = "",
	status = "all",
	page = 1,
	loading = true;
let dialog: HTMLDialogElement;
let timer: ReturnType<typeof setTimeout>;
let version = 0;
let active = true;
let counts=new Map<string,number>();
onMount(()=>{
 if(!home)void request<Insights>("/api/insights?range=7d").then(result=>{
 if(active&&result.detail.data)counts=new Map(result.detail.data.articles.map(a=>[a.id,a.pv]));
 }).catch(()=>{/* Counts are optional and must not block writing. */});
});
const filters = [
	["all", "全部"],
	["draft", "草稿"],
	["published", "已公开"],
];
async function load() {
	const id = ++version;
	loading = true;
	error = "";
	const query = new URLSearchParams({
		status,
		q: search,
		category,
		tag,
		page: String(page),
		size: home ? "5" : "15",
		recent: home ? "1" : "0",
	});
	try {
		const result = await request<ArticlePage>("/api/articles?" + query);
		if (version === id) data = result;
	} catch (cause) {
		if (version === id) error = message(cause);
	} finally {
		if (version === id) loading = false;
	}
}
async function tasks() {
	todoError = "";
	try {
		const next = await request<Overview>("/api/overview");
		if (active) {
			report = next;
			waiting = next.comments.data?.waiting ?? null;
		}
	} catch (cause) {
		todoError = message(cause);
	}
}
$: failure = report?.jobs.data?.lastFailure;
function filter() {
	clearTimeout(timer);
	page = 1;
	void load();
}
function open(item: ArticleRow) {
	const params = new URLSearchParams({
		from: home ? "home" : "posts",
		...(item.draftId ? { draft: item.draftId } : { path: item.path }),
		...(item.state === "published" ? { live: "1" } : {}),
	});
	go("write?" + params);
}
function date(input: string) {
	const when = new Date(input);
	if (!Number.isFinite(when.getTime())) return "日期待补充";
	const minutes = Math.floor((Date.now() - when.getTime()) / 60000);
	return minutes >= 0 && minutes < 60
		? minutes
			? minutes + " 分钟前"
			: "刚刚"
		: minutes >= 60 && minutes < 1440
			? Math.floor(minutes / 60) + " 小时前"
			: when.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
}
onMount(() => {
	void load();
	if (home) void tasks();
	return () => {
		active = false;
		version++;
		clearTimeout(timer);
	};
});
</script>
<section class="card" class:recent={home} class:paperlist={!home}>
 {#if home}
 <div class="head"><h2><Icon name="edit-4" size={23}/>继续编辑</h2><button class="text" onclick={()=>go("posts")}>全部文章<Icon name="arrow-right" size={17}/></button></div>
 {:else}
 <div class="filters">
 <label class="search"><Icon name="search" size={19}/><input type="search" aria-label="搜索文章" placeholder="搜索标题、正文或标签" maxlength="150" bind:value={search} oninput={()=>{clearTimeout(timer);timer=setTimeout(filter,260)}}/></label>
 <div class="segments">{#each filters as [key,label]}<button class:selected={status===key} onclick={()=>{status=key;filter()}}>{label}</button>{/each}</div>
 <button class="soft" onclick={()=>{dialog.querySelector("form")?.reset();dialog.showModal()}}><Icon name="filter-3"/>筛选{category||tag?" •":""}</button>
 </div>
 <dialog bind:this={dialog}><header><h2>筛选文章</h2><button class="icon" aria-label="关闭" onclick={()=>dialog.close()}><Icon name="close"/></button></header>
 <form onsubmit={e=>{e.preventDefault();const fields=new FormData(e.currentTarget);category=String(fields.get("category"));tag=String(fields.get("tag"));dialog.close();filter()}}>
 <div class="inside">
 {#each [["category","分类",data?.categories||[],category],["tag","标签",data?.tags||[],tag]] as field}
 <label class="field"><span>{field[1]}</span><select name={String(field[0])}><option value="">全部</option>{#each field[2] as v}<option value={v} selected={v===field[3]}>{v}</option>{/each}</select></label>
 {/each}</div>
 <footer><button class="plain" type="button" onclick={()=>{category=tag="";dialog.close();filter()}}>清除筛选</button><button class="primary">应用</button></footer>
 </form></dialog>
 {/if}
 {#if error}<div class="empty error" role="alert"><Icon name="warning"/>{error}<button class="soft" onclick={load}>重试</button></div>
 {:else if loading}<div class="empty" role="status">正在读取文章…</div>
 {:else if data}
 {#each data.items as item}
 <div class="article-line"><button class="post" data-article-id={item.contentId} onclick={()=>open(item)}>
 {#if privateImage(item.cover)}<img class="cover" src={privateImage(item.cover)} referrerpolicy="no-referrer" alt=""/>
 {:else}<span class="cover blank"><Icon name="document" size={25}/></span>{/if}
 <span class="desc"><b>{item.title}{item.copy?" · 副本":""}</b><span class="meta">
 {#if home}{@render state(item)}{:else}{item.category||"未分类"}{/if}<i>·</i>{date(item.updated)}
 </span></span>
 {#if home}<span class="continue">继续写<Icon name="right" size={16}/></span>
 {:else}<span class="list-state">{@render state(item)}</span><Icon name="right" size={17}/>{/if}
 </button>
 {#if !home&&counts.has(item.contentId)&&!item.copy&&item.state!=="draft"}<button class="text article-analysis" title="近 7 天浏览量" aria-label={"查看《"+item.title+"》近 7 天浏览量 "+counts.get(item.contentId)} onclick={()=>go("analytics?article="+encodeURIComponent(item.contentId))}><Icon name="eye" size={16}/>{counts.get(item.contentId)}</button>{/if}
 </div>
 {:else}
 <div class="empty">{#if home}<button class="primary" onclick={()=>go("write")}><Icon name="add"/>写第一篇文章</button>
 {:else}{status==="published"&&!data.verified?"暂时没有可核验的公开版本":"没有符合条件的文章"}<button class="soft" onclick={()=>{search=category=tag="";status="all";filter()}}>清除筛选</button>{/if}</div>
 {/each}
 {#if !home&&data.pages>1}<div class="pager"><button class="soft" disabled={page<=1} onclick={()=>{page--;void load()}}>上一页</button>{page} / {data.pages}<button class="soft" disabled={page>=data.pages} onclick={()=>{page++;void load()}}>下一页</button></div>{/if}
 {/if}
</section>
{#snippet state(item:ArticleRow)}
 <span class="state" class:live={item.state==="published"}>{item.state==="published"?"已公开":item.state==="draft"?"草稿":"上线待核验"}</span>
 {#if item.revised}<span class="state revised">有未发布修改</span>{/if}
{/snippet}
{#if home}
 <div class="stack">
 {#if !report||todoError||waiting||failure||!report.comments.data||!report.jobs.data}
 <section class="card todo">
 <div class="head"><h2><Icon name="list-todo" size={23}/>待处理</h2></div>
 {#if todoError}<p class="error" role="alert">{todoError} <button class="text" onclick={tasks}>重试</button></p>
 {:else if !report}<small>正在读取待办…</small>
 {:else}
 {#if !report.comments.data}<button class="text" onclick={tasks}>评论暂时无法读取 · 重试</button>
 {:else if waiting}<button class="task" onclick={()=>go("comments")}><span class="tile blue"><Icon name="comment"/></span><span class="desc"><b>{waiting} 条评论待审核</b><small>查看待审核评论</small></span><Icon name="right" size={17}/></button>{/if}
 {#if !report.jobs.data}<button class="text" onclick={tasks}>发布记录暂时无法读取 · 重试</button>
 {:else if failure}<button class="task" onclick={()=>go("history?job="+failure.id)}><span class="tile red"><Icon name="cloud-alert"/></span><span class="desc"><b>发布失败</b><small>{failure.title}</small></span><Icon name="right" size={17}/></button>{/if}
 {/if}
 </section>
 {/if}
 <section class="card shortcut"><div class="head"><h2><Icon name="flash" size={22}/>快捷操作</h2></div><div class="quick">
 {#each [["notes","quill-pen","写动态"],["wallpapers","mountain-2","壁纸"],["music","music-2","音乐"]] as [key,icon,label]}<button onclick={()=>go(key)}><Icon name={icon}/><span>{label}</span></button>{/each}
 </div></section>
 </div>
{/if}

<style>
.article-line{display:flex;align-items:center;gap:12px}.article-line+.article-line{border-top:1px solid var(--line)}.article-line .post{flex:1;min-width:0}.article-analysis{flex:none;min-height:40px}
</style>
