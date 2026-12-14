<script lang="ts">
import type { DeskFriend } from "../../src/config/contracts/desk";
import { friendSchema } from "../../src/config/contracts/desk";
import {
	automatic,
	effective,
	pin,
	reorder,
	type SiteDefaults,
} from "../shared/site-settings";
import Icon from "./Icon.svelte";
import { request } from "./request";
export let rows: DeskFriend[];
export let options: SiteDefaults;
export let change: () => void;
let dialog: HTMLDialogElement;
let current: DeskFriend;
let editing = -1;
let drag = -1;
let undo: DeskFriend[] | undefined;
let tags = "";
let feedback = "";
let busy = false;
let search = "";
let preview = false;
$: visible = rows
	.map((friend, index) => ({ friend, index }))
	.filter(
		({ friend: f }) =>
			(!preview || f.enabled) &&
			[f.title, f.siteurl, ...(f.tags || [])]
				.join(" ")
				.toLowerCase()
				.includes(search.toLowerCase()),
	);
function start(i: number) {
	editing = i;
	feedback = "";
	current =
		i < 0
			? {
					title: "",
					siteurl: "",
					desc: "",
					imgurl: "",
					feed: "",
					enabled: true,
					weight: 0,
					tags: [],
				}
			: structuredClone(rows[i]);
	tags = current.tags?.join("，") || "";
	dialog.showModal();
}
function apply(value: DeskFriend[], keep = true) {
	if (keep) undo = structuredClone(rows);
	rows = value.sort(
		(a, b) => effective(b, options.weights) - effective(a, options.weights),
	);
	change();
}
function move(from: number, to: number) {
	if (from === to || !rows[from] || !rows[to]) return;
	apply(reorder(rows, from, to, options.weights));
	drag = -1;
}
function save() {
	current.tags = tags
		.split(/[,，]/)
		.map((v) => v.trim())
		.filter(Boolean);
	if (
		current.fixedWeight &&
		!current.automaticWeight &&
		editing >= 0 &&
		rows[editing].fixedWeight !== true
	)
		current.automaticWeight = rows[editing].weight;
	const parsed = friendSchema.safeParse(current);
	if (!parsed.success) {
		feedback = parsed.error.issues[0].message;
		return;
	}
	if (
		rows.some(
			(r, i) =>
				i !== editing &&
				new URL(r.siteurl).href === new URL(current.siteurl).href,
		)
	) {
		feedback = "已经有这个网址了";
		return;
	}
	const copy = rows.slice();
	copy[editing < 0 ? copy.length : editing] = parsed.data;
	apply(copy);
	dialog.close();
}
async function inspect(fill: boolean) {
	busy = true;
	feedback = "";
	const target = current;
	const url = current.siteurl;
	try {
		const info = await request<
			Pick<DeskFriend, "title" | "desc" | "imgurl" | "feed"> & {
				status: number;
			}
		>("/api/settings/inspect", { url: target.siteurl });
		if (target !== current || current.siteurl !== url) return;
		if (fill) {
			for (const field of ["title", "desc", "imgurl", "feed"] as const)
				if (!current[field] && info[field]) current[field] = info[field];
		}
		feedback =
			"可访问 · HTTP " + info.status + (fill ? "，已保留手填内容" : "");
	} catch {
		feedback = "无法检查。请核对公开 HTTPS 网址，或稍后重试。";
	} finally {
		busy = false;
	}
}
</script>
<div class="tools">
 <input type="search" placeholder="搜索站名、网址或标签" aria-label="搜索友链" bind:value={search}/>
 <button class="plain" onclick={()=>preview=!preview}>{preview?"继续编辑":"草稿预览"}</button>
 {#if !preview}<button class="soft" disabled={!undo} onclick={()=>{if(undo)apply(undo,false);undo=undefined}}><Icon name="back" size={16}/>撤销</button>
 <button class="primary" onclick={()=>start(-1)}><Icon name="add"/>添加站点</button>{/if}
</div>
<p class="hint">{options.checked?"自动权重快照："+new Date(options.checked).toLocaleString("zh-CN"):"未挂载权重快照，显示站点基准权重。"} {preview?"仅显示已启用站点。":"移动会固定受影响的权重，可撤销或恢复自动。"}</p>
{#each visible as {friend:f,index:i}}
 <div class="friend" role="group" aria-label={f.title} draggable={!preview&&!search} ondragstart={()=>drag=i} ondragend={()=>drag=-1} ondragover={e=>e.preventDefault()} ondrop={e=>{e.preventDefault();move(drag,i)}}>
 <span class="tile">{f.title.slice(0,1)}</span>
 <div class="description"><b>{f.title}</b><small>{preview?f.desc:new URL(f.siteurl).hostname}</small>{#if preview}<small>{f.tags?.join(" · ")}</small>{/if}</div>
 {#if !preview}
 <span class="weight">{effective(f,options.weights)} <small>{f.fixedWeight?"固定":"自动"}</small></span>
 <div class="controls">
 <button class="icon" aria-label={"上移 "+f.title} disabled={!i||!!search} onclick={()=>move(i,i-1)}><Icon name="up"/></button>
 <button class="icon" aria-label={"下移 "+f.title} disabled={i===rows.length-1||!!search} onclick={()=>move(i,i+1)}><Icon name="down"/></button>
 <button class="icon" aria-label={(f.enabled?"隐藏 ":"启用 ")+f.title} onclick={()=>{const next=structuredClone(rows);next[i].enabled=!f.enabled;apply(next)}}><Icon name={f.enabled?"eye":"eye-off"}/></button>
 <button class="text" onclick={()=>start(i)}>编辑</button>
 </div>
 {/if}
 </div>
{:else}<p class="empty">没有匹配的站点</p>{/each}
<dialog bind:this={dialog}>
 {#if current}
 <header><h2>{editing<0?"添加站点":"编辑站点"}</h2><button class="icon" aria-label="关闭" onclick={()=>dialog.close()}><Icon name="close"/></button></header>
 <div class="inside">
 <label class="field"><span>站点网址</span><input placeholder="https://" bind:value={current.siteurl}/></label>
 {#if options.probe}<div class="tools"><button class="soft" disabled={busy} onclick={()=>inspect(true)}>补全空白项</button><button class="plain" disabled={busy} onclick={()=>inspect(false)}>检查可访问性</button></div>
 {:else}<small>未启用外站检查与补全，可手动填写。</small>{/if}
 <label class="field"><span>站点名称</span><input bind:value={current.title}/></label>
 <label class="field"><span>简介</span><input bind:value={current.desc}/></label>
 <label class="field"><span>头像网址</span><input bind:value={current.imgurl}/></label>
 <label class="field"><span>RSS 网址</span><input bind:value={current.feed}/></label>
 <label class="field"><span>标签</span><input bind:value={tags} placeholder="用逗号分隔"/></label>
 <div class="tools"><label><input type="checkbox" bind:checked={current.enabled}/>显示站点</label>
 <label><input type="checkbox" checked={!!current.fixedWeight} onchange={e=>{if(e.currentTarget.checked)pin(current,effective(current,options.weights));else automatic(current);current=current}}/>固定权重</label>
 {#if current.fixedWeight}<input aria-label="固定权重数值" type="number" min="0" bind:value={current.weight}/>{:else}<small>自动 · {effective(current,options.weights)}</small>{/if}</div>
 {#if feedback}<p role="status">{feedback}</p>{/if}
 </div><footer><button class="plain" onclick={()=>dialog.close()}>取消</button><button class="primary" disabled={busy} onclick={save}>保存站点</button></footer>
 {/if}
</dialog>
<style>
.tools,.friend,.controls{display:flex;align-items:center;gap:9px;flex-wrap:wrap}.tools input:not([type=checkbox]){flex:1;min-width:120px}.tools input[type=checkbox]{width:auto;margin-right:6px}.hint,small{color:var(--muted);font-size:13px}.hint{margin:16px 0}.friend{padding:15px 0;border-top:1px solid var(--line);gap:14px}.description{flex:1;min-width:90px;overflow-wrap:anywhere}.description small{display:block;margin-top:4px}.tile{width:40px;height:40px;background:var(--soft);color:var(--primary);border-radius:13px;display:grid;place-items:center;font-weight:700}.weight{font-variant-numeric:tabular-nums}.controls{gap:3px}.inside>.field{margin:14px 0}dialog{width:min(540px,94vw)}@media(max-width:640px){.controls{width:100%;justify-content:flex-end}.friend{gap:8px}.controls button{min-width:42px}}
</style>
