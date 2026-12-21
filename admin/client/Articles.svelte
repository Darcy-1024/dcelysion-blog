<script lang="ts">
import { onMount } from "svelte";
import type { ArticlePage, ArticleRow } from "../shared/articles";
import type {Insights} from "../shared/insights";
import type { Overview } from "../shared/analytics";
import { message, privateImage, remove, request } from "./request";
import Icon from "./Icon.svelte";
export let home: boolean;
export let go: (url: string) => void;
export let waiting: number | null;
export let params: URLSearchParams = new URLSearchParams();
export let blogOrigin = "";
export let onaddress: (value: string) => void = () => {};
const initialStatus = params.get("status");
const initialPage = Number(params.get("page") || 1);
let data: ArticlePage | undefined, report: Overview | undefined;
let error = "",
	todoError = "",
	search = home ? "" : (params.get("q") || ""),
	category = home ? "" : (params.get("category") || ""),
	tag = home ? "" : (params.get("tag") || ""),
	status = home || !["all", "draft", "published"].includes(initialStatus || "") ? "all" : initialStatus!,
	page = home || !Number.isSafeInteger(initialPage) || initialPage < 1 ? 1 : initialPage,
	loading = true;
let dialog: HTMLDialogElement;
let deleteDialog: HTMLDialogElement;
let pendingDelete: ArticleRow | null = null;
let deleting = false;
let deleteError = "";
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
$: hasFilters = !home && !!(search.trim() || category || tag || status !== "all");
function postsTarget() {
	const q = new URLSearchParams();
	if (status !== "all") q.set("status", status);
	if (search.trim()) q.set("q", search.trim());
	if (category) q.set("category", category);
	if (tag) q.set("tag", tag);
	if (page > 1) q.set("page", String(page));
	const query = q.toString();
	return query ? "posts?" + query : "posts";
}
function syncUrl() {
	if (home) return;
	const next = "#" + postsTarget();
	if (location.hash !== next) {
		history.replaceState(null, "", next);
		onaddress(location.hash);
	}
}
async function load() {
	const id = ++version;
	syncUrl();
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
		if (version === id) {
			if (!home && result.pages > 0 && page > result.pages) {
				page = result.pages;
				void load();
				return;
			}
			data = result;
		}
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
		from: home ? "home" : postsTarget(),
		...(item.draftId ? { draft: item.draftId } : { path: item.path }),
		...(item.state === "published" ? { live: "1" } : {}),
	});
	go("write?" + params);
}
function canDelete(item: ArticleRow) {
	return !!item.draftId && (item.state !== "published" || item.copy || item.revised);
}
function deleteCopy(item: ArticleRow) {
	if (item.copy) {
		return {
			action: "删除副本",
			heading: "删除草稿副本",
			body: `确定删除《${item.title}》的草稿副本吗？原文章不受影响，此操作无法撤销。`,
			confirm: "删除副本",
		};
	}
	if (item.state === "published") {
		return {
			action: "放弃未发布修改",
			heading: "放弃未发布修改",
			body: `确定放弃《${item.title}》尚未发布的草稿修改吗？线上已公开版本和历史发布记录均会保留。`,
			confirm: "放弃修改",
		};
	}
	return {
		action: "删除草稿",
		heading: "删除文章草稿",
		body: `确定删除草稿《${item.title}》吗？此操作无法撤销。`,
		confirm: "确认删除",
	};
}
function askDelete(item: ArticleRow) {
	pendingDelete = item;
	deleteError = "";
	deleteDialog.showModal();
}
async function confirmDelete() {
	if (!pendingDelete?.draftId || deleting) return;
	deleting = true;
	deleteError = "";
	try {
		await remove<{ id: string; deleted: true }>(
			"/api/drafts/" + encodeURIComponent(pendingDelete.draftId),
		);
		deleteDialog.close();
		const lastOnPage = !home && data && data.items.length <= 1 && page > 1;
		pendingDelete = null;
		if (lastOnPage) page--;
		void load();
		if (home) void tasks();
	} catch (cause) {
		deleteError = message(cause);
	} finally {
		deleting = false;
	}
}
function publicUrl(item: ArticleRow) {
	const origin = blogOrigin.replace(/\/+$/, "");
	return origin ? `${origin}/posts/${encodeURIComponent(item.contentId)}/` : "";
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
 {#if data || category || tag || search.trim()}
 <div class="list-meta">
  <div class="active-chips">
   {#if category}<button type="button" class="chip" onclick={()=>{category="";filter()}}>分类：{category}<Icon name="close" size={13}/></button>{/if}
   {#if tag}<button type="button" class="chip" onclick={()=>{tag="";filter()}}>标签：{tag}<Icon name="close" size={13}/></button>{/if}
   {#if search.trim()}<button type="button" class="chip" onclick={()=>{search="";filter()}}>搜索：{search.trim()}<Icon name="close" size={13}/></button>{/if}
   {#if category || tag || search.trim()}<button type="button" class="text clear-chips" onclick={()=>{search=category=tag="";filter()}}>清除</button>{/if}
  </div>
  {#if data}<small class="total-count">{hasFilters ? `匹配 ${data.total} 篇` : `共 ${data.total} 篇`}</small>{/if}
 </div>
 {/if}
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
 {#if privateImage(item.cover, item.path)}<img class="cover" src={privateImage(item.cover, item.path)} referrerpolicy="no-referrer" alt=""/>
 {:else}<span class="cover blank"><Icon name="document" size={25}/></span>{/if}
 <span class="desc"><b>{item.title}{item.copy?" · 副本":""}</b><span class="meta">
 {#if home}{@render state(item)}{:else}{item.category||"未分类"}{/if}<i>·</i>{date(item.updated)}
 </span></span>
 {#if home}<span class="continue">继续写<Icon name="right" size={16}/></span>
 {:else}<span class="list-state">{@render state(item)}</span><Icon name="right" size={17}/>{/if}
 </button>
 <div class="article-actions">
 {#if !home&&counts.has(item.contentId)&&!item.copy&&item.state!=="draft"}<button class="text article-analysis" title="近 7 天浏览量" aria-label={"查看《"+item.title+"》近 7 天浏览量 "+counts.get(item.contentId)} onclick={()=>go("analytics?article="+encodeURIComponent(item.contentId))}><Icon name="eye" size={16}/>{counts.get(item.contentId)}</button>{/if}
 {#if !home&&item.state==="published"&&!item.copy&&publicUrl(item)}<a class="icon article-icon" href={publicUrl(item)} target="_blank" rel="noreferrer" title="在前台查看文章" aria-label={"在前台查看《"+item.title+"》"}><Icon name="external-link" size={16}/></a>{/if}
 {#if canDelete(item)}<button type="button" class="icon article-icon danger" title={deleteCopy(item).action} aria-label={deleteCopy(item).action + "《" + item.title + "》"} onclick={()=>askDelete(item)}><Icon name="delete-2" size={16}/></button>{/if}
 </div>
 </div>
 {:else}
 <div class="empty">{#if home}<button class="primary" onclick={()=>go("write")}><Icon name="add"/>写第一篇文章</button>
 {:else}{status==="published"&&!data.verified?"暂时没有可核验的公开版本":"没有符合条件的文章"}<button class="soft" onclick={()=>{search=category=tag="";status="all";filter()}}>清除筛选</button>{/if}</div>
 {/each}
 {#if !home&&data.pages>1}<div class="pager"><button class="soft" disabled={page<=1} onclick={()=>{page--;void load()}}>上一页</button>{page} / {data.pages}<button class="soft" disabled={page>=data.pages} onclick={()=>{page++;void load()}}>下一页</button></div>{/if}
 {/if}
</section>
<dialog bind:this={deleteDialog} oncancel={e=>{if(deleting)e.preventDefault()}}>
 {#if pendingDelete}
 {@const copy = deleteCopy(pendingDelete)}
 <header><h2>{copy.heading}</h2><button type="button" class="icon" aria-label="关闭" disabled={deleting} onclick={()=>deleteDialog.close()}><Icon name="close"/></button></header>
 <div class="inside">
  <p>{copy.body}</p>
  {#if deleteError}<p class="error" role="alert"><Icon name="warning" size={16}/>{deleteError}</p>{/if}
 </div>
 <footer><button type="button" class="plain" disabled={deleting} onclick={()=>deleteDialog.close()}>取消</button><button type="button" class="primary danger-btn" disabled={deleting} onclick={confirmDelete}>{deleting?"处理中…":copy.confirm}</button></footer>
 {/if}
</dialog>
{#snippet state(item:ArticleRow)}
 <span class="state" class:live={item.state==="published"}>{item.state==="published"?"已公开":item.state==="draft"?(item.draftId?"私有草稿":"仓库草稿"):"上线待核验"}</span>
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
.article-line{display:flex;align-items:center;gap:8px}.article-line+.article-line{border-top:1px solid var(--line)}.article-line .post{flex:1;min-width:0}.article-actions{display:flex;align-items:center;gap:4px;flex:none}.article-analysis{flex:none;min-height:36px}.article-icon{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;color:var(--muted);text-decoration:none}.article-icon:hover{background:var(--hover);color:var(--ink)}.article-icon.danger:hover{color:var(--red)}.list-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:0 0 12px}.active-chips{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--body);font-size:13px;cursor:pointer}.chip:hover{border-color:var(--primary);color:var(--primary)}.clear-chips{font-size:13px}.total-count{color:var(--muted);font-size:13px;margin-left:auto}.danger-btn{background:var(--red);color:#fff}.danger-btn:hover:not(:disabled){filter:brightness(1.06)}
</style>
