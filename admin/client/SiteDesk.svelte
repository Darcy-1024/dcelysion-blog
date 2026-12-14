<script lang="ts">
import { onMount } from "svelte";
import badge from "../../cache/admin-assets/badge64.png";
import {
	announcementActive,
	type Desk,
	deskPages,
	deskSchema,
} from "../../src/config/contracts/desk";
import { mergeConfig } from "../../src/config/contracts/merge";
import { pageRegistry } from "../../src/config/pageRegistry";
import {
	type Configuration,
	serializeConfiguration,
	settingsFields,
} from "../shared/configuration";
import type { DraftDetail } from "../shared/contracts";
import { type Media, mediaMarker } from "../shared/media";
import type { Job } from "../shared/publishing";
import {
	compareSettings,
	effective,
	type Revision,
	type SiteDefaults,
	type SiteDraft,
	type Tab,
	titles,
} from "../shared/site-settings";
import ArticlePicker from "./ArticlePicker.svelte";
import { EditorSession } from "./editor-session";
import FriendDesk from "./FriendDesk.svelte";
import Icon from "./Icon.svelte";
import PublishPanel from "./PublishPanel.svelte";
import { jobStatus, running } from "./publication";
import { ApiFailure, decode, message, privateImage, request } from "./request";
export let initial: string | null = null;
export let receipt: Job | null;
export let onjob: (j: Job) => void;
export let go: (route: string) => void;
const tabs = Object.keys(titles) as Tab[];
const groups: Record<number, string> = {
	0: "常规",
	3: "内容与导航",
	6: "外观与阅读",
	10: "其他",
};
const icons = [
	"settings-3",
	"user-3",
	"notification",
	"link-2",
	"menu",
	"file",
	"palette",
	"sidebar-left",
	"book-open-text",
	"comment",
	"align-left",
	"send-plane",
	"history",
];
const labels = {
	series: "系列",
	friends: "友链",
	circle: "朋友圈",
	guestbook: "留言板",
	dynamic: "动态",
	projects: "项目",
	gallery: "相册",
	booknav: "书签导航",
	bilibili: "哔哩哔哩",
	bangumi: "番组计划",
	vndb: "VNDB",
	mal: "AnimeList",
};
const widgetNames = {
	profile: "个人资料",
	dynamic: "最新动态",
	announcement: "公告",
	music: "音乐",
	categories: "分类",
	tags: "标签",
	stats: "站点统计",
	siteInfo: "站点信息",
	calendar: "日历",
};
let tab: Tab = tabs.find((t) => t === initial) || "basic";
let options: SiteDefaults;
let model: SiteDraft;
let base: SiteDraft;
let session: EditorSession;
let saved = "";
let keywords = "";
let error = "";
let invalid = "";
let status = "";
let last = "";
let busy = false;
let dirty = false;
let loading = true;
let revisions: Revision[] = [];
let selected: Revision | undefined;
let action: "publish" | "preview" | null = null;
let picker: "icon" | "avatar" | "cover" | null = null;
let phone = false;
let preview = false;
let active = true;
let timer: ReturnType<typeof setTimeout>;
let pendingCreate = crypto.randomUUID();
let previewPage = "index.html";
let opening = "";
let previewDialog: HTMLDialogElement;
function inflate(raw: string): SiteDraft {
	const data: Configuration = JSON.parse(raw);
	const desk = mergeConfig(options.values, data.desk || {});
	desk.friends.sort(
		(a, b) => effective(b, options.weights) - effective(a, options.weights),
	);
	return { ...data, desk };
}
let original: Desk = {};
let initialView: Required<Desk>;
function serialize() {
	const desk: Desk = {};
	for (const key of Object.keys(options.values) as (keyof Desk)[]) {
		const value = model.desk[key];
		// Don't materialise unrelated defaults (or re-sort an untouched friend list).
		if (
			!cleared.has(key) &&
			JSON.stringify(value) === JSON.stringify(initialView[key])
		) {
			if (Object.hasOwn(original, key))
				Object.assign(desk, { [key]: original[key] });
		} else if (key === "pages") {
			const pages: Desk["pages"] = {};
			for (const page of deskPages) {
				const enabled = model.desk.pages[page];
				if (
					enabled !== inflateDefaults.pages[page] ||
					(!cleared.has(key) && original.pages?.[page] === enabled)
				)
					pages[page] = enabled;
			}
			if (Object.keys(pages).length) desk.pages = pages;
		} else if (JSON.stringify(value) !== JSON.stringify(inflateDefaults[key]))
			Object.assign(desk, { [key]: value });
	}
	const data: Configuration = {
		...model,
		desk: Object.keys(desk).length ? desk : undefined,
	};
	const check = deskSchema.safeParse(desk);
	invalid = check.success
		? ""
		: check.error.issues[0].path.join(" · ") +
			"：" +
			check.error.issues[0].message;
	if (!model.title?.trim() || !model.navbarTitle?.trim())
		invalid = "请填写网站名称和导航标题。";
	return serializeConfiguration(data);
}
let inflateDefaults: Required<Desk>;
let cleared = new Set<string>();
function show(source: string) {
	original = JSON.parse(source).desk || {};
	cleared.clear();
	model = inflate(source);
	initialView = structuredClone(model.desk);
	keywords = model.keywords?.join("，") || "";
}
async function init(fresh = false) {
	loading = true;
	error = "";
	if (fresh) pendingCreate = crypto.randomUUID();
	try {
		options = await request<SiteDefaults>("/api/settings/defaults");
		inflateDefaults = inflate('{"version":1}').desk;
		const list = await request<{ items: { id: string; snapshot: boolean }[] }>(
			"/api/drafts?kind=settings&page=1",
		);
		const id = fresh ? undefined : list.items.find((v) => !v.snapshot)?.id;
		const detail = await request<DraftDetail>(
			id ? "/api/drafts/" + id : "/api/drafts",
			id
				? undefined
				: {
						requestId: pendingCreate,
						path: "settings.json",
						kind: "settings",
						fromSource: true,
					},
		);
		if (!active) return;
		session?.dispose();
		session = new EditorSession(
			detail,
			async (input) => {
				try {
					return {
						ok: true,
						data: await request<DraftDetail>(
							"/api/drafts/" + detail.draft.id + "/save",
							input,
						),
					};
				} catch (e) {
					if (!(e instanceof ApiFailure)) throw e;
					const details = e.details as { message?: string };
					if (e.code === "CONFIG_INVALID") {
						error = details?.message || e.message;
						return { ok: false, error: { code: "INPUT" } };
					}
					return {
						ok: false,
						error: {
							code: e.code,
							details: e.code.includes("CONFLICT")
								? (e.details as never)
								: undefined,
						},
					};
				}
			},
			sync,
		);
		base = inflate(detail.draft.baseSource || detail.draft.source);
		invalid = "";
		show(detail.draft.source);
		saved = detail.draft.source;
		sync();
		if (tab === "history") void historyList();
	} catch (e) {
		error = message(e);
	} finally {
		loading = false;
	}
}
function sync() {
	if (!session) return;
	busy = session.busy;
	dirty = session.dirty;
	status = session.state;
	last = new Date(session.detail.draft.updatedAt).toLocaleTimeString("zh-CN");
	if (status === "saved") saved = session.detail.draft.source;
	if (status === "failed" && !error)
		error = "保存失败，输入仍在。请重新登录或重试。";
	if (status === "dirty" && !invalid && !busy) schedule();
}
function schedule() {
	clearTimeout(timer);
	timer = setTimeout(() => void flush(), 700);
}
function change() {
	if (!session) return;
	error = "";
	session.edit(serialize());
	if (!invalid && !busy && session.dirty) schedule();
}
async function flush() {
	clearTimeout(timer);
	if (invalid || !session || busy) return;
	error = "";
	saving = session.save();
	await saving;
}
export function canLeave() {
	return !dirty || window.confirm("还有更改没有保存，确定离开吗？");
}
export function afterLogin() {
	if (session?.dirty) void flush();
	else if (!session) void init();
}
let saving: Promise<void> | undefined;
async function historyList() {
	selected = undefined;
	await saving;
	if (!active) return;
	await flush();
	try {
		revisions = await request(
			"/api/drafts/" + session.detail.draft.id + "/history",
		);
	} catch (e) {
		error = message(e);
	}
}
function select(next: Tab) {
	tab = next;
	if (tab === "history") void historyList();
}
function reset() {
	if (!confirm("只恢复当前分区的默认值并保存为私有稿？")) return;
	if (tab === "basic") {
		for (const key of settingsFields)
			Object.assign(model, { [key]: base[key] });
		keywords = model.keywords?.join("，") || "";
		model.desk.startDate = options.values.startDate;
		model.desk.icon = "";
		cleared.add("icon");
		cleared.add("startDate");
	} else if (tab !== "history") {
		Object.assign(model.desk, { [tab]: structuredClone(inflateDefaults[tab]) });
		cleared.add(tab);
	}
	model = { ...model };
	change();
}
function restore(rev: Revision) {
	if (
		!confirm("将第 " + rev.revision + " 版恢复为新的私有修订？不会发布到博客。")
	)
		return;
	show(rev.source);
	change();
	tab = "basic";
	void flush();
}
function move<T>(arr: T[], i: number, j: number) {
	if (!arr[j]) return;
	arr.splice(j, 0, ...arr.splice(i, 1));
	model = { ...model };
	change();
}
function remove(arr: unknown[], i: number) {
	arr.splice(i, 1);
	model = { ...model };
	change();
}
async function launch(kind: "preview" | "publish") {
	await flush();
	if (!dirty && !busy && !invalid && status === "saved") {
		previewPage = tab === "friends" ? "friends/index.html" : "index.html";
		action = kind;
	}
}
function jobStarted(j: Job) {
	if (j.kind === "preview") opening = j.id;
	onjob(j);
}
$: if (receipt?.status === "succeeded" && opening === receipt.id) {
	opening = "";
	preview = true;
	previewDialog?.showModal();
}
function pick(value: string) {
	if (picker === "icon") model.desk.icon = value;
	if (picker === "avatar") model.desk.profile.avatar = value;
	if (picker === "cover") model.desk.sharing.cover = value;
	picker = null;
	change();
}
let uploading = false;
async function upload(files: File[]) {
	const file = files[0];
	if (!file || uploading) return;
	uploading = true;
	try {
		const media = await decode<Media>(
			await fetch("/api/library/upload", {
				method: "POST",
				headers: {
					"content-type": "application/octet-stream",
					"x-media-purpose": "article",
					"x-media-request": crypto.randomUUID(),
					"x-media-name": encodeURIComponent(file.name),
				},
				body: file,
			}),
		);
		if (media.kind !== "image") throw new ApiFailure("MEDIA_TYPE");
		if (active && picker) pick(mediaMarker(media.id));
	} catch (e) {
		error = message(e);
		picker = null;
	} finally {
		uploading = false;
	}
}
onMount(() => {
	void init();
	return () => {
		active = false;
		clearTimeout(timer);
		session?.dispose();
	};
});
</script>
<svelte:window onbeforeunload={e=>{if(dirty){e.preventDefault();e.returnValue=true}}}/>
{#if loading}<p class="empty">正在读取设置…</p>
{:else if !model}<p class="error" role="alert">{error}<button class="soft" onclick={()=>init()}>重试</button></p>
{:else}
<div class="site-desk">
 <nav class="card" aria-label="站点设置分区">{#each tabs as key,i}
 {#if groups[i]}<small>{groups[i]}</small>{/if}
 <button class:chosen={tab===key} onclick={()=>select(key)}><Icon name={icons[i]} size={18}/>{titles[key]}</button>
 {/each}</nav>
 <section class="card panel">
 <header><h2>{titles[tab]}</h2>
 <select class="compact" aria-label="设置分区" value={tab} onchange={e=>select(e.currentTarget.value as Tab)}>{#each tabs as key}<option value={key}>{titles[key]}</option>{/each}</select>
 <button class="plain" disabled={busy||!!invalid||status==="conflict"||!!receipt&&running(receipt)||uploading} onclick={()=>launch("preview")}><Icon name="eye" size={18}/>预览</button>
 <button class="primary" disabled={busy||!!invalid||status==="conflict"||!!receipt&&running(receipt)||uploading} onclick={()=>launch("publish")}>发布设置</button>
 </header>
 {#if error||invalid}<p class="error" role="alert"><Icon name="warning"/>{invalid||error} {#if !invalid}<button class="soft" onclick={flush}>重试保存</button>{/if}</p>{/if}
 {#if status==="conflict"}<p role="alert" class="error">版本已变化，自动保存已暂停。请先复制要保留的输入，再从当前配置新建。旧私稿仍保留。<button class="soft" onclick={()=>{if(canLeave())void init(true)}}>从当前配置新建</button></p>{/if}
 {#if receipt}<p class="notice" role="status">{jobStatus(receipt)}
 {#if receipt.kind==="preview"&&receipt.status==="succeeded"}<button class="text" onclick={()=>{preview=true;previewDialog.showModal()}}>查看预览</button>{/if}
 <button class="text" onclick={()=>go("history?job="+receipt?.id)}>查看记录</button></p>{/if}
 <div class="fields" oninput={()=>{if(tab!=="friends")queueMicrotask(change)}} onchange={()=>{if(tab!=="friends")queueMicrotask(change)}}>
 {#if tab==="basic"}
 <div class="line wide"><img class="badgepic" src={privateImage(model.desk.icon)||badge} alt=""/><div class="grow"><b>网站图标</b><small>JPG、PNG、WebP 或 AVIF</small></div><button class="soft" onclick={()=>picker="icon"}><Icon name="upload" size={17}/>更换图片</button></div>
 <label class="field"><span>网站名称</span><input bind:value={model.title}/></label>
 <label class="field"><span>副标题</span><input bind:value={model.subtitle}/></label>
 <label class="field wide"><span>网站简介</span><textarea rows="2" bind:value={model.description}></textarea></label>
 <label class="field"><span>关键词</span><input bind:value={keywords} oninput={e=>model.keywords=e.currentTarget.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean)}/></label>
 <label class="field"><span>建站日期</span><input type="date" bind:value={model.desk.startDate}/></label>
 <label class="field"><span>导航标题</span><input bind:value={model.navbarTitle}/></label>
 {:else if tab==="profile"}
 <div class="line wide"><div class="grow"><b>公开头像</b><small>仅修改博客公开资料，不影响登录账号。</small></div><button class="soft" onclick={()=>picker="avatar"}>更换图片</button></div>
 <label class="field"><span>昵称</span><input bind:value={model.desk.profile.name}/></label>
 <label class="field"><span>签名</span><input bind:value={model.desk.profile.bio}/></label>
 {#each model.desk.profile.links as link,i}
 <div class="line wide"><input aria-label="社交名称" bind:value={link.name}/><input aria-label="社交链接" bind:value={link.url}/><select aria-label="图标" bind:value={link.icon}>{#each ["fa7-brands:qq","fa7-brands:bilibili","fa7-solid:envelope","fa7-solid:rss","fa7-solid:link","fa7-brands:github"] as icon}<option value={icon}>{icon.split(":")[1]}</option>{/each}</select><button class="text" onclick={()=>remove(model.desk.profile.links,i)}>移除</button></div>
 {/each}
 <button class="soft" onclick={()=>{model.desk.profile.links=[...model.desk.profile.links,{name:"链接",url:"/",icon:"fa7-solid:link",showName:true}];change()}}>添加社交链接</button>
 {:else if tab==="announcement"}
 <label class="line wide"><input type="checkbox" bind:checked={model.desk.announcement.enabled}/>启用公告</label>
 <label class="field wide"><span>公告标题</span><input bind:value={model.desk.announcement.title}/></label>
 <label class="field wide"><span>公告内容</span><textarea rows="5" bind:value={model.desk.announcement.content}></textarea></label>
 <label class="field"><span>跳转地址</span><input bind:value={model.desk.announcement.url}/></label>
 <label class="field"><span>链接文字</span><input bind:value={model.desk.announcement.label}/></label>
 <label class="field"><span>开始时间 · 北京时间</span><input type="datetime-local" bind:value={model.desk.announcement.start}/></label>
 <label class="field"><span>结束时间 · 北京时间</span><input type="datetime-local" bind:value={model.desk.announcement.end}/></label>
 <small class="wide">留空不限制时间。{!model.desk.announcement.enabled?"已停用":!model.desk.sidebar.find(r=>r.type==="announcement")?.enabled?"请在侧栏启用公告组件":announcementActive(model.desk.announcement.start,model.desk.announcement.end)?"当前在展示时段内":"当前不在展示时段内"}。公告内容随站点公开，定时仅控制显示。</small>
 {:else if tab==="friends"}
 <div class="wide"><FriendDesk bind:rows={model.desk.friends} {options} {change}/></div>
 {:else if tab==="pages"}
 {#each deskPages as key}
 <label class="line option"><span class="grow">{labels[key]}<small>{pageRegistry[key].path}</small></span><input type="checkbox" bind:checked={model.desk.pages[key]}/></label>
 {/each}
 <small class="wide">关闭后同步隐藏导航入口，停用页面并移出站点地图。构建环境指定的开关优先。</small>
 {:else if tab==="navigation"}
 {#each model.desk.navigation as row,i}
 <div class="wide block">
 <div class="line"><input aria-label="显示导航" type="checkbox" bind:checked={row.enabled}/><input aria-label="导航名称" bind:value={row.name}/>
 {#if !row.children}<input aria-label="导航链接" bind:value={row.url}/>{/if}
 {@render order(model.desk.navigation,i)}<button class="text" onclick={()=>remove(model.desk.navigation,i)}>移除</button></div>
 {#if row.children}
 {#each row.children as child,j}<div class="line child"><input aria-label="显示子链接" type="checkbox" bind:checked={child.enabled}/><input aria-label="子链接名称" bind:value={child.name}/><input aria-label="子链接" bind:value={child.url}/>{@render order(row.children,j)}<button class="text" onclick={()=>remove(row.children!,j)}>移除</button></div>{/each}
 <button class="text child" onclick={()=>{row.children=[...row.children||[],{name:"新链接",url:"/",enabled:true}];change()}}>添加子链接</button>
 {/if}</div>
 {/each}
 <button class="soft" onclick={()=>{model.desk.navigation=[...model.desk.navigation,{name:"新链接",url:"/",enabled:true}];change()}}>添加导航</button>
 <button class="plain" onclick={()=>{model.desk.navigation=[...model.desk.navigation,{name:"新分组",url:"#",enabled:true,children:[]}];change()}}>添加分组</button>
 {:else if tab==="appearance"}
 <label class="field wide"><span>主题色 · {model.desk.appearance.hue}°</span><input type="range" min="0" max="359" style:accent-color={"oklch(60% .18 "+model.desk.appearance.hue+")"} bind:value={model.desk.appearance.hue}/></label>
 <label class="field"><span>默认模式</span><select bind:value={model.desk.appearance.mode}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
 <label class="field"><span>壁纸模式</span><select bind:value={model.desk.appearance.wallpaper}><option value="banner">横幅</option><option value="fullscreen">全屏</option><option value="overlay">覆盖</option><option value="none">纯色</option></select></label>
 {#each ["layout","mobileLayout"] as key}<label class="field"><span>{key==="layout"?"桌面":"手机"}文章布局</span><select bind:value={model.desk.appearance[key as "layout"|"mobileLayout"]}><option value="list">列表</option><option value="grid">网格</option></select></label>{/each}
 <label class="line option"><input type="checkbox" bind:checked={model.desk.appearance.border}/>卡片边框</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.appearance.followTheme}/>卡片跟随主题色</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.appearance.sakura}/>樱花效果</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.appearance.banner}/>首页横幅文字</label>
 <label class="field wide"><span>横幅标题</span><input bind:value={model.desk.appearance.bannerTitle}/></label>
 <small class="wide">访客已保存的个人显示偏好优先于默认值。</small>
 {:else if tab==="sidebar"}
 {#each model.desk.sidebar as widget,i}
 <div class="line wide option"><label class="grow line"><input type="checkbox" bind:checked={widget.enabled}/>{widgetNames[widget.type]}</label>{@render order(model.desk.sidebar,i)}</div>
 {/each}
 <small class="wide">移动端音乐由播放器承接。文章目录在阅读设置中管理。</small>
 {:else if tab==="reading"}
 <label class="line option"><input type="checkbox" bind:checked={model.desk.reading.toc}/>文章目录</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.reading.immersive}/>沉浸阅读</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.reading.related}/>相关文章</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.reading.minutes}/>预计阅读时长</label>
 <label class="field wide"><span>过期提醒 · 更新后天数（0 仅按单篇设置）</span><input type="number" min="0" max="3650" bind:value={model.desk.reading.outdated}/></label>
 {:else if tab==="comments"}
 <label class="line option wide"><input type="checkbox" bind:checked={model.desk.comments}/>在博客显示评论</label>
 {#each ["评论审核","回复通知","敏感词过滤"] as text}<div class="line wide option"><b class="grow">{text}</b><small>由评论服务管理 · 当前策略未读取</small></div>{/each}
 <small class="wide">关闭评论入口不会删除历史评论。单条评论仍可在评论管理中审核。</small>
 {:else if tab==="footer"}
 <label class="field wide"><span>版权说明 · 自动添加年份</span><input placeholder="默认使用公开昵称" bind:value={model.desk.footer.copyright}/></label>
 <label class="field"><span>备案文字</span><input bind:value={model.desk.footer.registration}/></label>
 <label class="field"><span>备案网址</span><input bind:value={model.desk.footer.url}/></label>
 {#each model.desk.footer.links as link,i}<div class="line wide"><input aria-label="页脚名称" bind:value={link.name}/><input aria-label="页脚网址" bind:value={link.url}/><button class="text" onclick={()=>remove(model.desk.footer.links,i)}>移除</button></div>{/each}
 <button class="soft" onclick={()=>{model.desk.footer.links=[...model.desk.footer.links,{name:"新链接",url:"/"}];change()}}>添加链接</button>
 {:else if tab==="sharing"}
 <label class="line option"><input type="checkbox" bind:checked={model.desk.sharing.rss}/>发布 RSS 条目</label>
 <label class="line option"><input type="checkbox" bind:checked={model.desk.sharing.share}/>文章分享</label>
 <label class="field wide"><span>RSS 与 Atom 内容</span><select bind:value={model.desk.sharing.mode}><option value="full">全文</option><option value="summary">摘要</option></select></label>
 <small class="wide">关闭 RSS 将隐藏入口并保留空订阅源，不影响 Atom。</small>
 <div class="line wide"><b class="grow">默认分享封面</b>{#if model.desk.sharing.cover}<button class="plain" onclick={()=>{model.desk.sharing.cover="";change()}}>移除</button>{/if}<button class="soft" onclick={()=>picker="cover"}>选择图片</button></div>
 {:else if tab==="history"}
 <div class="wide"><small>最近 30 次私有修订及创建时的版本。恢复会另存为新修订，不直接发布。</small>
 {#each revisions as rev}
 <div class="line option"><button class="text grow" onclick={()=>selected=selected===rev?undefined:rev}>第 {rev.revision} 版 · {rev.updatedAt?new Date(rev.updatedAt).toLocaleString("zh-CN"):"创建时"}</button>
 <button class="soft" disabled={busy||dirty||!rev.source||rev.revision===session.revision} onclick={()=>restore(rev)}>恢复为草稿</button></div>
 {#if selected===rev}<p>与当前版本不同：{compareSettings(rev.source,saved)||"无"}</p><pre>{rev.source}</pre>{/if}
 {/each}</div>
 {/if}
 </div>
 <footer><small role="status"><Icon name="lock" size={15}/>{dirty?(busy?"正在保存…":invalid?"暂未保存":"有未保存的更改"):"私有稿已保存 · "+last}</small>
 {#if tab!=="history"}<button class="plain" onclick={reset}><Icon name="restore" size={17}/>恢复本页默认</button>{/if}</footer>
 </section>
</div>
{/if}
{#snippet order(items:unknown[],i:number)}
 <div class="moves"><button class="icon" disabled={!i} aria-label="上移" onclick={()=>move(items,i,i-1)}><Icon name="up"/></button>
 <button class="icon" disabled={i===items.length-1} aria-label="下移" onclick={()=>move(items,i,i+1)}><Icon name="down"/></button></div>
{/snippet}
{#if picker}<ArticlePicker cover onpick={pick} onfiles={upload} onclose={()=>picker=null}/>{/if}
{#if action}<PublishPanel kind={action} detail={session.detail} onclose={()=>action=null} onjob={jobStarted}/>{/if}
<dialog bind:this={previewDialog} onclose={()=>preview=false}>
 <header><h2>私有预览</h2><button class="plain" onclick={()=>phone=!phone}>{phone?"桌面":"手机"}</button>
 <button class="icon" aria-label="关闭预览" onclick={()=>previewDialog.close()}><Icon name="close"/></button></header>
 {#if preview&&receipt?.kind==="preview"}<div class="previewline"><small>第 {receipt.revision} 版 · 静态排版，脚本及外部资源已停用</small>
 <select aria-label="预览页面" bind:value={previewPage}><option value="index.html">首页</option><option value="friends/index.html">友链</option><option value="about/index.html">关于</option></select></div>
 <iframe class:phone title="站点设置预览" sandbox="" src={"/api/previews/"+receipt.id+"/"+previewPage}></iframe>{/if}
</dialog>
<style>
.site-desk{display:grid;grid-template-columns:204px minmax(0,1fr);gap:24px;align-items:start}
nav{display:grid;padding:14px 12px 18px}nav small{margin:20px 14px 6px;font-size:12px}nav small:first-child{margin-top:4px}
nav button{justify-content:start;gap:12px;padding:11px 14px;border-radius:10px;color:var(--body)}nav button:hover{background:var(--hover)}nav .chosen{background:var(--active);color:var(--primary);font-weight:650}
.panel{padding:0 30px}.panel header,.panel footer,.line,.moves,.previewline{display:flex;align-items:center;gap:10px}.panel header,.panel footer{min-height:78px;border-bottom:1px solid var(--line);justify-content:space-between}
.panel footer{border:0;border-top:1px solid var(--line);min-height:64px}
.panel h2,.grow{flex:1;text-align:left}.compact{display:none}
.fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px 18px;margin:26px 0 34px}.field{margin:0}
.line{flex-wrap:wrap}.line>input:not([type=checkbox]),.line>select{flex:1;min-width:105px}
.line input[type=checkbox]{width:18px;height:18px;cursor:pointer}.option{padding:13px 0;border-bottom:1px solid var(--line)}.child{margin:10px 0 0 22px}.block{padding-bottom:12px;border-bottom:1px solid var(--line)}
small{display:block;font-size:13px;color:var(--muted);line-height:1.65}footer small,.notice{display:flex;align-items:center;gap:7px;flex-wrap:wrap}.wide{grid-column:1/-1;min-width:0}.badgepic{width:60px;height:60px;object-fit:cover;border-radius:16px}.moves{gap:0}pre{overflow:auto;font-size:13px;max-height:340px;padding:12px;background:var(--hover)}dialog{width:min(96vw,1440px);max-height:96dvh}.previewline{padding:10px 24px;justify-content:space-between}.previewline select{width:auto}iframe{width:100%;height:70dvh;display:block;border:0;margin:auto;background:white}iframe.phone{width:min(390px,100%)}.error{overflow-wrap:anywhere}
@media(max-width:1050px){.site-desk{grid-template-columns:165px minmax(0,1fr);gap:12px}.panel{padding:0 20px}nav button{padding:11px 8px}}
@media(max-width:760px){.site-desk{display:block}.site-desk nav,.panel h2{display:none}.compact{display:block;width:auto;flex:1;font-weight:650;font-size:15px;padding:8px 2px;border:none}.panel{padding:0 14px}.panel header{min-height:64px;gap:4px}.panel header button{padding:8px;font-size:13px;gap:3px}.fields{grid-template-columns:1fr;gap:16px;margin:20px 0}.panel footer{flex-wrap:wrap;padding:12px 0}.line>input:not([type=checkbox]){min-width:90px}.child{margin-left:10px}.badgepic{width:44px;height:44px}.previewline{padding:10px}}
</style>
