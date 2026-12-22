<script lang="ts">
import { onMount, tick } from "svelte";
import { getSwr, setSwr, setCacheOwner, invalidateSwrPrefix } from "./swr-cache";
import { beginNavigationProgress, getRouteContext, saveRouteContext, normalizeRouteHash } from "./workspace-state";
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
export let ownerId: number | string;
export let restoreScroll = false;
let restorePending = restoreScroll;
let lastParams = params.toString();
$: if (params.toString() !== lastParams) {
	lastParams = params.toString();
	if (!home) {
		clearTimeout(timer);
		search = params.get("q") || "";
		category = params.get("category") || "";
		tag = params.get("tag") || "";
		const value = params.get("status") || "";
		status = ["all", "draft", "published"].includes(value) ? value : "all";
		const number = Number(params.get("page") || 1);
		page = Number.isSafeInteger(number) && number > 0 ? number : 1;
		restorePending = restoreScroll;
		void load();
	}
}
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
type FilterKind = "category" | "tag";
let openFilter: FilterKind | null = null;
let filterTrigger: HTMLButtonElement | undefined;
let overflowTrigger: HTMLButtonElement | undefined;
let openOverflow: string | null = null;
let refreshing = false;
let controller: AbortController | undefined;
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
	const next = normalizeRouteHash(postsTarget());
	lastParams = next.split("?")[1] || "";
	if (location.hash !== next) {
		history.replaceState(null, "", next);
		onaddress(location.hash);
	}
}
async function load() {
	closeOverflow();
	const id = ++version;
	controller?.abort();
	const signal = (controller = new AbortController()).signal;
	syncUrl();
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
	const key = "/api/articles?" + query;
	setCacheOwner(ownerId);
	const cached = getSwr<ArticlePage>(key);
	if (cached) data = cached.data;
	loading = !data;
	refreshing = !!data;
	const done = beginNavigationProgress();
	try {
		if (cached) await restorePosition(id);
		if (signal.aborted) return;
		const result = await request<ArticlePage>(key, undefined, signal);
		if (active && !signal.aborted && version === id) {
			if (!home && result.pages > 0 && page > result.pages) {
				page = result.pages;
				void load();
				return;
			}
			data = result;
			setSwr(key, result);
			await restorePosition(id);
		}
	} catch (cause) {
		if (signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) return;
		if (active && version === id) error = message(cause);
	} finally {
		done();
		if (version === id) {
			loading = false;
			refreshing = false;
		}
	}
}
async function restorePosition(id: number) {
	if (!restorePending) return;
	await tick();
	if (!active || id !== version) return;
	restorePending = false;
	const context = getRouteContext(home ? "#home" : "#" + postsTarget());
	if (context?.scrollY !== undefined) window.scrollTo(0, context.scrollY);
	else if (context?.lastItemId) {
		const item = [...document.querySelectorAll<HTMLElement>("[data-article-id]")].find(el => el.dataset.articleId === context.lastItemId);
		if (item) {
			const rect = item.getBoundingClientRect();
			if (rect.top < 0 || rect.bottom > innerHeight) item.scrollIntoView({ block: "nearest" });
		}
	} else window.scrollTo(0, 0);
}
async function tasks() {
	todoError = "";
	const cached = getSwr<Overview>("/api/overview");
	if (cached) {
		report = cached.data;
		waiting = report.comments.data?.waiting ?? null;
	}
	const done = beginNavigationProgress();
	try {
		const next = await request<Overview>("/api/overview");
		if (active) {
			setSwr("/api/overview", next);
			report = next;
			waiting = next.comments.data?.waiting ?? null;
		}
	} catch (cause) {
		todoError = message(cause);
	} finally {
		done();
	}
}
$: failure = report?.jobs.data?.lastFailure;
function filter() {
	clearTimeout(timer);
	page = 1;
	void load();
}
function closeFilter(restoreFocus = false) {
	if (restoreFocus) filterTrigger?.focus();
	openFilter = null;
	filterTrigger = undefined;
}
function toggleFilter(kind: FilterKind, trigger: HTMLButtonElement) {
	if (openFilter === kind) {
		closeFilter(true);
		return;
	}
	filterTrigger = trigger;
	openFilter = kind;
}
function selectFilter(kind: FilterKind, value: string) {
	if (kind === "category") category = value;
	else tag = value;
	closeFilter(true);
	filter();
}
function filterOutside(event: PointerEvent) {
	const wrapper = filterTrigger?.parentElement;
	if (openFilter && wrapper && !wrapper.contains(event.target as Node)) {
		closeFilter(wrapper.contains(document.activeElement));
	}
}
function filterFocusOutside(event: FocusEvent) {
	if (openFilter && !filterTrigger?.parentElement?.contains(event.target as Node)) {
		closeFilter();
	}
}
function filterEscape(event: KeyboardEvent) {
	if (event.key === "Escape" && openFilter && !deleteDialog?.open && !event.defaultPrevented) {
		event.preventDefault();
		closeFilter(true);
	}
}
function closeOverflow(restoreFocus = false) {
	if (restoreFocus) overflowTrigger?.focus();
	openOverflow = null;
	overflowTrigger = undefined;
}
async function toggleOverflow(id: string, trigger: HTMLButtonElement) {
	if (openOverflow === id) {
		closeOverflow(true);
		return;
	}
	closeFilter();
	openOverflow = id;
	overflowTrigger = trigger;
	await tick();
	if (overflowTrigger === trigger) trigger.parentElement?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
}
function overflowOutside(event: PointerEvent | FocusEvent) {
	if (openOverflow && !overflowTrigger?.parentElement?.contains(event.target as Node)) closeOverflow();
}
function overflowKeys(event: KeyboardEvent) {
	if (!openOverflow || deleteDialog?.open || event.defaultPrevented) return;
	if (event.key === "Escape") {
		event.preventDefault();
		closeOverflow(true);
		return;
	}
	const items = [...(overflowTrigger?.parentElement?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
	if (!items.length || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	event.preventDefault();
	const index = items.indexOf(document.activeElement as HTMLElement);
	const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
	items[next]?.focus();
}
function open(item: ArticleRow) {
	saveRouteContext(home ? "#home" : "#" + postsTarget(), { scrollY: window.scrollY, lastItemId: item.draftId || item.contentId });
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
		invalidateSwrPrefix("/api/articles?");
		invalidateSwrPrefix("/api/overview");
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
		controller?.abort();
		clearTimeout(timer);
	};
});
</script>
<svelte:window onpointerdown={event=>{filterOutside(event);overflowOutside(event)}} onfocusin={event=>{filterFocusOutside(event);overflowOutside(event)}} onkeydown={event=>{overflowKeys(event);filterEscape(event)}} onresize={()=>{if(innerWidth>640)closeOverflow()}}/>
<section class="card" class:recent={home} class:paperlist={!home}>
 {#if home}
 <div class="head"><h2><Icon name="edit-4" size={23}/>继续编辑</h2><button class="text" onclick={()=>go("posts")}>全部文章<Icon name="arrow-right" size={17}/></button></div>
 {:else}
 <div class="filters">
 <label class="search"><Icon name="search" size={19}/><input type="search" aria-label="搜索文章" placeholder="搜索标题、正文或标签" maxlength="150" bind:value={search} oninput={()=>{clearTimeout(timer);timer=setTimeout(filter,260)}}/></label>
 <div class="segments">{#each filters as [key,label]}<button class:selected={status===key} onclick={()=>{status=key;filter()}}>{label}</button>{/each}</div>
 <div class="filter-chips">
 {#each [{ kind: "category" as const, label: "分类", value: category, options: data?.categories ?? [] }, { kind: "tag" as const, label: "标签", value: tag, options: data?.tags ?? [] }] as field (field.kind)}
  <div class="filter-anchor">
   <button type="button" class="filter-chip" class:chosen={!!field.value} aria-expanded={openFilter===field.kind}
    aria-controls={openFilter===field.kind ? "article-filter-"+field.kind : undefined}
    title={field.value ? field.label+"："+field.value : field.label} onclick={e=>toggleFilter(field.kind,e.currentTarget)}>
    {#if field.value}<Icon name="check" size={16}/>{/if}<span>{field.label}{field.value ? "："+field.value : ""}</span><Icon name="down" size={16}/>
   </button>
   {#if openFilter===field.kind}
    <div class="filter-panel" id={"article-filter-"+field.kind} role="group" aria-label={field.label}>
     {#each ["", ...field.options] as option}
      <button type="button" aria-pressed={option===field.value} onclick={()=>selectFilter(field.kind,option)}>
       <span>{option || "全部"}</span>{#if option===field.value}<Icon name="check" size={16}/>{/if}
      </button>
     {/each}
    </div>
   {/if}
  </div>
 {/each}
 </div>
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
 {/if}
 {#if error}<div class="feedback error" role="alert"><Icon name="warning"/>{error}<button class="soft" onclick={load}>重试</button></div>{/if}
 <div class="article-results" class:refreshing aria-busy={loading || refreshing}>
 {#if loading&&!data}<div class="skeleton list" role="status" aria-label="正在读取文章">{#each Array(home?5:8) as _}<div class="skeleton-row"><span></span><span></span></div>{/each}</div>
 {:else if data}
 {#each data.items as item (item.draftId || item.contentId)}
 {@const rowId = item.draftId || item.contentId}
 {@const hasAnalysis = !home && counts.has(item.contentId) && !item.copy && item.state !== "draft"}
 {@const hasPublicLink = !home && item.state === "published" && !item.copy && !!publicUrl(item)}
 {@const hasDelete = canDelete(item)}
 <div class="article-line"><button class="post" data-article-id={item.draftId||item.contentId} onclick={()=>open(item)}>
 {#if privateImage(item.cover, item.path)}<img class="cover" src={privateImage(item.cover, item.path)} referrerpolicy="no-referrer" alt=""/>
 {:else}<span class="cover blank"><Icon name="document" size={25}/></span>{/if}
 <span class="desc"><b>{item.title}{item.copy?" · 副本":""}</b><span class="meta">
 {#if home}{@render state(item)}{:else}{item.category||"未分类"}{/if}<i>·</i>{date(item.updated)}
 </span></span>
 {#if home}<span class="continue">继续写<Icon name="right" size={16}/></span>
 {:else}<span class="list-state">{@render state(item)}</span><Icon name="right" size={17}/>{/if}
 </button>
 {#if hasAnalysis || hasPublicLink || hasDelete}
 <div class="article-actions">
 {#if hasAnalysis}<button class="text article-analysis" title="近 7 天浏览量" aria-label={"查看《"+item.title+"》近 7 天浏览量 "+counts.get(item.contentId)} onclick={()=>go("analytics?article="+encodeURIComponent(item.contentId))}><Icon name="eye" size={16}/>{counts.get(item.contentId)}</button>{/if}
 {#if hasPublicLink}<a class="icon article-icon" href={publicUrl(item)} target="_blank" rel="noreferrer" title="在前台查看文章" aria-label={"在前台查看《"+item.title+"》"}><Icon name="external-link" size={16}/></a>{/if}
 {#if hasDelete}<button type="button" class="icon article-icon danger" title={deleteCopy(item).action} aria-label={deleteCopy(item).action + "《" + item.title + "》"} onclick={()=>askDelete(item)}><Icon name="delete-2" size={16}/></button>{/if}
 </div>
 <div class="article-overflow">
  <button type="button" class="icon article-overflow-trigger" aria-label={"《"+item.title+"》更多操作"} aria-haspopup="menu" aria-expanded={openOverflow===rowId} onclick={event=>void toggleOverflow(rowId,event.currentTarget)}><Icon name="more-2" size={22}/></button>
  {#if openOverflow===rowId}
   <div class="article-overflow-menu" role="menu" aria-label="文章操作">
    {#if hasAnalysis}<button type="button" role="menuitem" onclick={()=>{closeOverflow(true);go("analytics?article="+encodeURIComponent(item.contentId))}}><Icon name="eye" size={18}/>近 7 天浏览量 {counts.get(item.contentId)}</button>{/if}
    {#if hasPublicLink}<a role="menuitem" href={publicUrl(item)} target="_blank" rel="noreferrer" onclick={()=>closeOverflow(true)}><Icon name="external-link" size={18}/>在前台查看文章</a>{/if}
    {#if hasDelete}<button type="button" role="menuitem" class="danger" onclick={()=>{closeOverflow(true);askDelete(item)}}><Icon name="delete-2" size={18}/>{deleteCopy(item).action}</button>{/if}
   </div>
  {/if}
 </div>
 {/if}
 </div>
 {:else}
 <div class="empty">{#if home}<button class="primary" onclick={()=>go("write")}><Icon name="add"/>写第一篇文章</button>
 {:else}{status==="published"&&!data.verified?"暂时没有可核验的公开版本":"没有符合条件的文章"}<button class="soft" onclick={()=>{search=category=tag="";status="all";filter()}}>清除筛选</button>{/if}</div>
 {/each}
 {#if !home&&data.pages>1}<div class="pager"><button class="soft" disabled={page<=1} onclick={()=>{page--;void load()}}>上一页</button>{page} / {data.pages}<button class="soft" disabled={page>=data.pages} onclick={()=>{page++;void load()}}>下一页</button></div>{/if}
 {/if}
 </div>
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
.filter-chips{display:flex;gap:8px;min-width:min(100%,230px);max-width:100%}
.filter-anchor{position:relative;flex:1 1 auto;min-width:0;max-width:240px}
.filter-chip{width:100%;min-height:38px;justify-content:flex-start;border:1px solid var(--line);border-radius:999px;padding:0 10px;background:var(--card);color:var(--body);font-size:13px}
.filter-chip span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.filter-chip:hover,.filter-chip[aria-expanded="true"]{background:var(--soft)}
.filter-chip.chosen{background:var(--active);border-color:var(--primary);color:var(--primary)}
.filter-panel{position:absolute;z-index:2;top:calc(100% + 6px);left:0;width:230px;max-height:min(280px,50dvh);overflow:auto;overscroll-behavior:contain;padding:4px;border:1px solid var(--line);border-radius:12px;background:var(--card);box-shadow:var(--shadow)}
.filter-anchor:last-child .filter-panel{left:auto;right:0}
.filter-panel button{min-height:38px;width:100%;justify-content:space-between;padding:8px 10px;text-align:left;font-size:14px}
.filter-panel button span{overflow-wrap:anywhere;min-width:0}
.filter-panel button:hover{background:var(--hover)}
.filter-panel button[aria-pressed="true"]{background:var(--active);color:var(--primary)}
.article-results.refreshing{opacity:.84}
@media(max-width:640px){.filter-chips{width:100%}.filter-anchor{max-width:none}.filter-chip,.filter-panel button{min-height:44px}.filter-panel{width:min(230px,calc(100vw - 48px))}}
.article-line{display:flex;align-items:center;gap:8px;min-width:0}
.article-line+.article-line{border-top:1px solid var(--line)}
.article-line .post{flex:1;width:auto;min-width:0;margin:0;padding-inline:10px}
.article-actions{display:flex;align-items:center;gap:4px;flex:none;opacity:1}
.article-analysis{flex:none;min-height:36px}
.article-icon{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:10px;color:var(--muted);text-decoration:none}
.article-icon:hover{background:var(--hover);color:var(--ink)}
.article-icon.danger:hover{color:var(--red)}
.article-overflow{display:none}
@media (hover: hover) and (pointer: fine){
 .article-actions{opacity:0.48;transition:opacity 150ms ease}
 .article-line:hover .article-actions,.article-line:focus-within .article-actions{opacity:1}
}
@media (max-width:640px){
 .article-line{gap:4px}
 .article-line .post{width:auto;margin:0;padding-inline:0;gap:6px}
 .paperlist .article-line .post{grid-template-columns:66px minmax(0,1fr)}
 .article-line .post > :global(svg),.article-line .continue{display:none}
 .article-line .desc b{white-space:normal;overflow-wrap:anywhere}
 .article-line .list-state{flex-wrap:wrap;gap:4px}
 .article-actions{display:none}
 .article-overflow{display:block;position:relative;flex:none}
 .article-overflow-trigger{width:48px;height:48px}
 .article-overflow-menu{position:absolute;z-index:4;inset:calc(100% + 4px) 0 auto auto;width:min(220px,calc(100vw - 64px));padding:4px;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-elevated)}
 .article-overflow-menu [role="menuitem"]{display:flex;align-items:center;justify-content:flex-start;gap:10px;width:100%;min-height:48px;padding:0 10px;border-radius:8px;color:var(--body);text-decoration:none;text-align:left;font-size:14px}
 .article-overflow-menu [role="menuitem"]:hover,.article-overflow-menu [role="menuitem"]:focus-visible{background:var(--surface-high)}
 .article-overflow-menu .danger{color:var(--red)}
}
.list-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:0 0 12px}.active-chips{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--body);font-size:13px;cursor:pointer}.chip:hover{border-color:var(--primary);color:var(--primary)}.clear-chips{font-size:13px}.total-count{color:var(--muted);font-size:13px;margin-left:auto}
</style>
