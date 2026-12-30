<script lang="ts">
import { onDestroy, tick } from "svelte";
import type { NowPage } from "../../src/config/contracts/desk";
import type { ContentPage } from "../server/content";
import Icon from "./Icon.svelte";
import { message, request } from "./request";

export let value: NowPage;
export let dynamicEnabled: boolean;
export let onedit: (next: NowPage) => void;

let expanded = 0;
let choosing = false;
let page = 1;
let result: ContentPage | undefined;
let failure = "";
let controller: AbortController | undefined;
let missing = false;
const titlePresets = [
	"在做",
	"在听",
	"在看",
	"在玩",
	"在读",
	"在想",
	"刚做完",
	"接下来",
];

function edit(next: Partial<NowPage>) {
	onedit({ ...value, ...next });
}

function update(i: number, patch: Partial<NowPage["notes"][number]>) {
	const notes = value.notes.slice();
	notes[i] = { ...notes[i], ...patch };
	edit({ notes });
}

function move(i: number, to: number) {
	const notes = value.notes.slice();
	notes.splice(to, 0, ...notes.splice(i, 1));
	expanded = to;
	edit({ notes });
}

async function add() {
	expanded = value.notes.length;
	edit({ notes: [...value.notes, { title: "", text: "" }] });
	await tick();
	document.getElementById("now-note-title")?.focus();
}

function remove(i: number) {
	const note = value.notes[i];
	if (
		(note.title || note.text || note.link) &&
		!confirm("移除这条近况？不会删除它链接的内容。")
	)
		return;
	const notes = value.notes.filter((_, index) => index !== i);
	expanded = Math.min(i, notes.length - 1);
	edit({ notes });
}

function media(file: string) {
	return "/api/content/dynamic-media?" + new URLSearchParams({ path: file });
}

function closePicker() {
	controller?.abort();
	choosing = false;
}

async function browse(next: number) {
	controller?.abort();
	controller = new AbortController();
	const { signal } = controller;
	choosing = true;
	page = next;
	failure = "";
	result = undefined;
	try {
		const data = await request<ContentPage>(
			"/api/content/dynamic?status=published&hasPhotos=1&pageSize=12&page=" +
				page,
			undefined,
			signal,
		);
		if (!signal.aborted) result = data;
	} catch (cause) {
		if (!signal.aborted) failure = message(cause);
	}
}
onDestroy(closePicker);
</script>

<div class="now-form">
	<div class="row">
		<label class="field"><span>更新日期</span>
			<input type="date" value={value.date} oninput={e=>edit({date:e.currentTarget.value})}/>
		</label>
		<button class="soft" onclick={()=>edit({date:new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"})})}>今天</button>
	</div>
	<label class="field"><span>开场白</span>
		<textarea rows="2" maxlength="500" value={value.intro} oninput={e=>edit({intro:e.currentTarget.value})}></textarea>
	</label>
	<div class="line">
		<b>近况照片</b>
		<button class="soft" onclick={()=>choosing?closePicker():browse(1)} aria-expanded={choosing}>
			<Icon name="pic" size={17}/>{choosing?"收起选图":"从动态选择"}
		</button>
		{#if value.photo}<button class="text" onclick={()=>{closePicker();missing=false;edit({photo:null})}}>移除照片</button>{/if}
	</div>
	{#if !dynamicEnabled}<small>动态页面已关闭，照片不会显示在博客上。</small>{/if}
	{#if choosing}
		<section class="chooser" aria-label="公开动态配图">
			{#if failure}<p role="alert">{failure} <button class="soft" onclick={()=>browse(page)}>重试</button></p>
			{:else if !result}<small>正在读取动态…</small>
			{:else}
				<div class="photos">
					{#each result.items as item}
						{#each item.photos ?? [] as photo}
							<button title={item.title} onclick={()=>{
								missing = false;
								edit({photo:{entry:item.slug,file:photo.file,alt:(photo.alt||item.title).slice(0,500),caption:item.publishedDate}});
								closePicker();
							}}>
								<img src={media(photo.file)} alt={photo.alt || item.title} loading="lazy"/>
								<small>{item.publishedDate}</small>
							</button>
						{/each}
					{/each}
				</div>
				{#if !result.items.some(item=>item.photos?.length)}<small>暂无可用的公开动态本地配图。</small>{/if}
				<div class="line"><small>含图动态 · 第 {page} / {Math.max(1, result.pages)} 页</small>
					<button class="plain" disabled={page<=1} onclick={()=>browse(page-1)}>上一页</button>
					<button class="plain" disabled={page>=result.pages} onclick={()=>browse(page+1)}>下一页</button>
				</div>
			{/if}
		</section>
	{/if}
	{#if value.photo}
		{@const photo=value.photo}
		<div class="picture">
			{#key photo.file}
				<div class="thumb">
					<img src={media(photo.file)} alt={photo.alt} onload={()=>missing=false} onerror={()=>missing=true} hidden={missing}/>
					{#if missing}<small>图片不可用<br/>请重新选择</small>{/if}
				</div>
			{/key}
			<div class="captions">
				<label class="field"><span>图注</span><input value={photo.caption} maxlength="500" oninput={e=>edit({photo:{...photo,caption:e.currentTarget.value}})}/></label>
				<label class="field"><span>图片描述</span><input value={photo.alt} maxlength="500" oninput={e=>edit({photo:{...photo,alt:e.currentTarget.value}})}/></label>
			</div>
		</div>
	{/if}
	<div class="line"><b>近况条目 <small>{value.notes.length} / 12</small></b>
		<button class="soft" disabled={value.notes.length>=12} onclick={add}>添加近况</button>
	</div>
	<div class="notes">
		{#each value.notes as note,i}
			<section class:expanded={expanded===i}>
				<div class="line">
					<button class="toggle" aria-expanded={i===expanded} onclick={()=>expanded=i===expanded?-1:i}>
						<Icon name={i===expanded?"down":"right"} size={17}/>
						<strong>{note.title || "新近况"}</strong>
						{#if expanded!==i}<small>{note.text}</small>{/if}
					</button>
					<button class="icon" aria-label={"上移第"+(i+1)+"条"} disabled={!i} onclick={()=>move(i,i-1)}><Icon name="arrow-up" size={17}/></button>
					<button class="icon" aria-label={"下移第"+(i+1)+"条"} disabled={i===value.notes.length-1} onclick={()=>move(i,i+1)}><Icon name="arrow-down" size={17}/></button>
					<button class="icon" aria-label={"删除第"+(i+1)+"条"} disabled={value.notes.length===1} onclick={()=>remove(i)}><Icon name="delete-2" size={17}/></button>
				</div>
				{#if expanded===i}
					<div class="details">
						<label class="field"><span>小标题</span><input id="now-note-title" maxlength="30" value={note.title} oninput={e=>update(i,{title:e.currentTarget.value})}/></label>
						<div class="presets" role="group" aria-label="常用小标题">
							{#each titlePresets as preset}
								<button type="button" class="chip" class:active={note.title===preset} onclick={()=>update(i,{title:preset})}>{preset}</button>
							{/each}
						</div>
						<label class="field"><span>正文</span><textarea rows="3" maxlength="500" value={note.text} oninput={e=>update(i,{text:e.currentTarget.value})}></textarea></label>
						{#if note.link}
							{@const link=note.link}
							<div class="links">
								<label class="field"><span>链接文字</span><input maxlength="500" value={link.label} oninput={e=>update(i,{link:{...link,label:e.currentTarget.value}})}/></label>
								<label class="field"><span>链接地址</span><input placeholder="/ 或 https://" maxlength="2048" value={link.path} oninput={e=>update(i,{link:{...link,path:e.currentTarget.value}})}/></label>
								<button class="text" onclick={()=>update(i,{link:undefined})}>移除链接</button>
							</div>
						{:else}
							<button class="text" onclick={()=>update(i,{link:{label:"",path:""}})}><Icon name="link-2" size={16}/>添加链接</button>
						{/if}
					</div>
				{/if}
			</section>
		{/each}
	</div>
</div>

<style>
.now-form,.captions,.details,.chooser{display:grid;min-width:0;gap:16px;grid-template-columns:minmax(0,1fr)}
.row,.line,.toggle,.links{display:flex;align-items:center;gap:8px;min-width:0}
.row,.links{align-items:flex-end}
.field{min-width:0;margin:0}
.row .field{width:min(210px,70%)}
.line>b,.line>small,.toggle{flex:1}
.line>b{font-size:15px}
.line>b small{margin-left:6px}
small{font-size:13px;color:var(--muted);font-weight:400}
.picture{display:grid;grid-template-columns:134px 1fr;gap:18px;align-items:center}
.thumb{aspect-ratio:1;border-radius:12px;overflow:hidden;background:var(--hover);display:grid;place-items:center;text-align:center}
.thumb img,.photos img{width:100%;height:100%;object-fit:cover}
.thumb img{min-height:0}
.chooser{background:var(--hover);border-radius:12px;padding:12px}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:10px;max-height:350px;overflow:auto}
.photos button{display:grid;gap:3px;padding:4px}
.photos img{aspect-ratio:4/3;height:auto;border-radius:8px}
.photos button:hover{background:var(--active)}
.notes{border:1px solid var(--line);border-radius:12px;overflow:hidden}
.notes section+section{border-top:1px solid var(--line)}
.notes .line{gap:2px;padding:5px 10px}
.expanded .line,.notes .line:hover{background:var(--hover)}
.toggle{justify-content:start;text-align:left;min-height:44px;padding:6px}
.toggle small,.toggle strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toggle strong{flex:none;max-width:65%}
.toggle small{flex:1}
.details{padding:16px;gap:12px}
.presets{display:flex;flex-wrap:wrap;gap:6px;margin-top:-4px}
.chip{padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:transparent;color:var(--muted);font-size:12px;line-height:1.4;min-height:28px}
.chip:hover{background:var(--hover);color:var(--ink)}
.chip.active{border-color:var(--accent);background:var(--active);color:var(--accent);font-weight:600}
.links{gap:14px}
.links .field{flex:1}
.links .field:nth-child(2){flex:2}
.details button{justify-self:start}
@media(max-width:900px){
.picture{grid-template-columns:88px 1fr;gap:12px}
.links{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
.toggle small{display:none}
.notes .line{padding:4px}
.line{gap:5px;flex-wrap:wrap}
.line button{min-height:42px}
}
</style>
