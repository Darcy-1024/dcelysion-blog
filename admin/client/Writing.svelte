<script lang="ts">
import { onMount, tick } from "svelte";
import type { Conflict, DraftDetail } from "../shared/contracts";
import { inspect, frontmatter, insertImage, patchField } from "../shared/editor";
import type { Media } from "../shared/media";
import { mediaMarker } from "../shared/media";
import type { Job } from "../shared/publishing";
import { EditorSession } from "./editor-session";
import { chunks, changePart, offset, shiftAnchor, suggestedName } from "./compose";
import { ApiFailure, request, decode, privateImage, message } from "./request";
import { apiMessage } from "./i18n";
import { jobStatus, running } from "./publication";
import Icon from "./Icon.svelte";
import ThemeButton from "./ThemeButton.svelte";
import ArticleSettings from "./ArticleSettings.svelte";
import ArticlePicker from "./ArticlePicker.svelte";
import PublishPanel from "./PublishPanel.svelte";
export let go: (target: string) => void;
export let params: URLSearchParams;
export let onaddress: (value: string) => void;
export let dark: boolean;
export let toggle: () => void;
const from = params.get("from") === "posts" ? "posts" : "home";
const live = params.get("live") === "1";
const initialPath = params.get("path"),
	initialId = params.get("draft");
const id = crypto.randomUUID();
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(
	new Date(),
);
const empty = '---\ntitle: ""\npublished: ' + today + "\ndraft: false\n---\n\n";
let source = empty,
	custom = "",
	error = "",
	loadError = "",
	jobError = "";
let loading = !!(initialId || initialPath),
	saving = false,
	active = true,
	raw = false,
	settings = false,
	blocked = false,
	showPreview = false,
	comparing = false;
let session: EditorSession | null = null,
	detail: DraftDetail | null = null;
let pending: { requestId: string; kind: string; source: string; path: string } | null = null;
let copyRequest: { requestId: string; copyFrom: string; source: string } | null = null;
let panel: Job["kind"] | null = null,
	picker: "cover" | "body" | null = null,
	job: Job | null = null;
let title: HTMLTextAreaElement, manuscript: HTMLDivElement;
let timer: ReturnType<typeof setTimeout>, poll: ReturnType<typeof setTimeout>;
let caret = -1,
	end = -1;
type Upload = {
	file: File;
	id: string;
	at: number;
	cover: boolean;
	error: string;
	busy: boolean;
};
let queue: Upload[] = [];
const tools = [
	["heading", "heading-2", "二级标题"],
	["bold", "bold", "加粗"],
	["italic", "italic", "斜体"],
	["quote", "blockquote", "引用"],
	["link", "link", "链接"],
	["image", "pic", "插图"],
	["source", "code", "源码"],
];
$: meta = inspect(source, "posts");
$: bodyStart = frontmatter(source)?.bodyStart ?? 0;
$: parts = chunks(source, raw);
$: path =
	detail?.draft.path ||
	pending?.path ||
	custom ||
	suggestedName(String(meta.values.title || ""), id);
$: dirty = source !== (detail?.draft.source ?? empty) || !!pending || !!session?.pending;
$: conflict = session?.conflict;
$: time = detail
	? new Date(detail.draft.updatedAt).toLocaleTimeString("zh-CN", {
			hour: "2-digit",
			minute: "2-digit",
		})
	: "";
$: state = conflict
	? "保存已暂停"
	: saving
		? "正在保存…"
		: error && dirty
			? "未保存"
			: dirty
				? "等待保存"
				: detail
					? "已保存 " + time
					: "私有草稿";
function address(value: DraftDetail) {
	const q = new URLSearchParams({
		draft: value.draft.id,
		from,
		...(live ? { live: "1" } : {}),
	});
	history.replaceState(null, "", "#write?" + q);
	onaddress(location.hash);
}
function attach(value: DraftDetail, replace = false) {
	session?.dispose();
	detail = value;
	if (replace) {
		source = value.draft.source;
		raw =
			value.draft.path.endsWith(".mdx") || !inspect(source, "posts").editable.includes("title");
	}
	session = new EditorSession(
		value,
		async (input) => {
			try {
				return {
					ok: true,
					data: await request<DraftDetail>("/api/drafts/" + value.draft.id + "/save", input),
				};
			} catch (cause) {
				if (!(cause instanceof ApiFailure)) throw cause;
				return {
					ok: false,
					error: {
						code: cause.code,
						details:
							"REVISION_CONFLICT" === cause.code || "SOURCE_CONFLICT" === cause.code
								? (cause.details as Conflict)
								: undefined,
					},
				};
			}
		},
		() => {
			session = session;
		},
	);
	session.edit(source);
	address(value);
}
async function load() {
	loadError = "";
	loading = true;
	try {
		if (initialId || initialPath) {
			const value = initialId
				? await request<DraftDetail>("/api/drafts/" + encodeURIComponent(initialId))
				: await request<DraftDetail>("/api/drafts", {
						kind: "posts",
						path: initialPath,
						fromSource: true,
						requestId: id,
					});
			if (!active) return;
			if (value.draft.kind !== "posts") throw new ApiFailure("INPUT");
			attach(value, true);
		}
	} catch (cause) {
		loadError = message(cause);
	} finally {
		loading = false;
		await tick();
		if (!initialId && !initialPath) title?.focus();
	}
}
function schedule() {
	clearTimeout(timer);
	if (active && !saving && !session?.conflict && !(settings && !detail))
		timer = setTimeout(() => void save(), 1100);
}
function edit(next: string) {
	if (source === next) return;
	for (const file of queue) file.at = shiftAnchor(source, next, file.at);
	if (caret >= 0) {
		caret = shiftAnchor(source, next, caret);
		end = shiftAnchor(source, next, end);
	}
	source = next;
	session?.edit(next);
	error = "";
	panel = null;
	schedule();
}
async function save() {
	clearTimeout(timer);
	if (saving || session?.conflict || !active) return false;
	if (!dirty) return !!detail;
	saving = true;
	error = "";
	try {
		if (!session) {
			pending ??= {
				requestId: id,
				source,
				path: custom && !/\.mdx?$/.test(custom) ? custom + ".md" : path,
				kind: "posts",
			};
			const result = await request<DraftDetail>("/api/drafts", pending);
			if (!active) return false;
			pending = null;
			attach(result);
		}
		const current = session as EditorSession | null;
		if (!current) return false;
		if (current.dirty) await current.save();
		if (!active) return false;
		detail = current.detail;
		if (current.error) {
			error = apiMessage({ code: current.error });
			return false;
		}
		return source === current.savedSource;
	} catch (cause) {
		if (cause instanceof ApiFailure && ["PATH", "PATH_COLLISION", "INPUT"].includes(cause.code))
			pending = null;
		error = message(cause);
		return false;
	} finally {
		saving = false;
		if (active && !error && source !== detail?.draft.source && source !== empty) schedule();
	}
}
export function afterLogin() {
	if (loadError) void load();
	else if (dirty) void save();
	if (jobError && job) void follow(job.id);
}
export function canLeave() {
	return (
		!(dirty || saving || queue.length) ||
		confirm("还有未保存的输入或图片，确定离开并放弃这些更改？")
	);
}
async function copy() {
	if (!detail || saving) return;
	saving = true;
	try {
		copyRequest ??= { requestId: crypto.randomUUID(), copyFrom: detail.draft.id, source };
		const value = await request<DraftDetail>("/api/drafts", copyRequest);
		if (active) {
			attach(value);
			copyRequest = null;
			error = "";
			comparing = false;
		}
	} catch (cause) {
		error = message(cause);
	} finally {
		saving = false;
		if (source !== detail?.draft.source && !error) schedule();
	}
}
function remember(el: HTMLTextAreaElement, part: (typeof parts)[number]) {
	caret = part.start + offset(part.text, el.selectionStart);
	end = part.start + offset(part.text, el.selectionEnd);
}
async function focusAt(position: number, until = position) {
	await tick();
	const at = parts.findIndex((p) => !p.url && p.start <= position && p.end >= position);
	const el = manuscript?.querySelector<HTMLTextAreaElement>('[data-part="' + at + '"]');
	if (!el) return;
	const index = (n: number) => source.slice(parts[at].start, n).replace(/\r\n?/g, "\n").length;
	el.focus();
	el.setSelectionRange(index(position), index(until));
	remember(el, parts[at]);
}
function format(action: string) {
	if (action === "source") {
		raw = !raw;
		void focusAt(caret < 0 ? bodyStart : caret);
		return;
	}
	if (action === "image") {
		picker = "body";
		return;
	}
	const at = caret < 0 ? bodyStart : caret,
		stop = Math.max(at, end);
	const selected = source.slice(at, stop);
	const [left, right] = (
		{
			heading: ["## ", ""],
			bold: ["**", "**"],
			italic: ["*", "*"],
			quote: ["> ", ""],
			link: ["[", "](https://)"],
		} as Record<string, string[]>
	)[action];
	edit(source.slice(0, at) + left + selected + right + source.slice(stop));
	void focusAt(at + left.length, at + left.length + selected.length);
}
function choose(url: string, cover: boolean, at = caret < 0 ? bodyStart : caret) {
	if (cover) edit(patchField(source, "posts", "image", url));
	else {
		const old = source.length;
		edit(insertImage(source, url, "", at));
		void focusAt(at + source.length - old);
	}
	picker = null;
}
function files(list: File[], cover = false) {
	picker = null;
	const at = caret < 0 ? bodyStart : caret;
	queue = [
		...queue,
		...list.map((file) => ({
			file,
			id: crypto.randomUUID(),
			at,
			cover,
			error: "",
			busy: false,
		})),
	];
	void upload();
}
let uploading = false;
async function upload() {
	if (uploading) return;
	uploading = true;
	try {
		for (;;) {
			const item = queue.find((v) => !v.busy && !v.error);
			if (!item || !active) return;
			item.busy = true;
			queue = queue;
			try {
				const response = await fetch("/api/library/upload", {
					method: "POST",
					headers: {
						"content-type": "application/octet-stream",
						"x-media-purpose": "article",
						"x-media-request": item.id,
						"x-media-name": encodeURIComponent(item.file.name),
					},
					body: item.file,
				});
				const media = await decode<Media>(response);
				if (!active) return;
				if (media.kind !== "image") throw new ApiFailure("MEDIA_TYPE");
				const at = item.at,
					old = source.length;
				if (item.cover) edit(patchField(source, "posts", "image", mediaMarker(media.id)));
				else {
					edit(insertImage(source, mediaMarker(media.id), "", at));
					const delta = source.length - old;
					for (const next of queue.slice(queue.indexOf(item) + 1))
						if (next.at === at) next.at += delta;
					if (caret === at) caret = end = at + delta;
				}
				queue = queue.filter((v) => v !== item);
			} catch (cause) {
				item.error = message(cause);
				item.busy = false;
				queue = queue;
			}
		}
	} finally {
		uploading = false;
	}
}
async function publish(kind: Job["kind"]) {
	blocked = kind === "publish" && meta.values.draft === true;
	if (blocked) {
		settings = true;
		return;
	}
	if (queue.length) {
		error = "请先完成或取消图片上传。";
		return;
	}
	if (
		meta.errors.length ||
		!String(meta.values.title ?? "").trim() ||
		!source.slice(bodyStart).trim()
	) {
		error = meta.errors[0] || "请先填写标题和正文。";
		return;
	}
	if ((await save()) && active && detail && source === detail.draft.source) panel = kind;
}
async function follow(jobId: string) {
	clearTimeout(poll);
	jobError = "";
	try {
		const next = await request<Job>("/api/jobs/" + jobId);
		if (!active || job?.id !== jobId) return;
		job = next;
		if (running(next)) poll = setTimeout(() => void follow(jobId), 1600);
		else if (job.kind === "preview" && job.status === "succeeded") showPreview = true;
	} catch (cause) {
		jobError = message(cause);
	}
}
function fit(node: HTMLTextAreaElement, text: string) {
	function resize() {
		node.style.height = "auto";
		node.style.height = node.scrollHeight + "px";
	}
	const observer = new ResizeObserver(() => {
		if (node.clientWidth !== width) {
			width = node.clientWidth;
			resize();
		}
	});
	let width = node.clientWidth;
	observer.observe(node);
	void tick().then(resize);
	return {
		update(_text: string) {
			void tick().then(resize);
		},
		destroy() {
			observer.disconnect();
		},
	};
}
onMount(() => {
	void load();
	return () => {
		active = false;
		clearTimeout(timer);
		clearTimeout(poll);
		session?.dispose();
	};
});
</script>
<svelte:window onbeforeunload={event=>{if(dirty||queue.length||saving){event.preventDefault();event.returnValue=true;}}}/>
<main class="writing">
 <header class="top"><div class="left"><button class="plain return" aria-label="返回" onclick={()=>go(from)}><Icon name="arrow-left"/><span>{from==="home"?"首页":"文章"}</span></button><i class="sep"></i><small id="save" role="status"><Icon name={error?"cloud-alert":saving||dirty?"time":detail?"cloud-check":"lock"} size={16}/>{state}</small></div>
 <div class="actions"><ThemeButton {dark} {toggle}/>
 <button class="plain editor-action" aria-label={showPreview?"返回编辑":"预览"} disabled={loading||!!loadError||saving||!!conflict||!!job&&running(job)} onclick={()=>showPreview?showPreview=false:publish("preview")}><Icon name={showPreview?"edit":"eye"}/><span>{showPreview?"返回编辑":"预览"}</span></button>
 <button class="plain editor-action" aria-label="文章设置" disabled={loading||!!loadError} onclick={()=>{if(!detail)clearTimeout(timer);settings=true;blocked=false}}><Icon name="settings-horizontal"/><span>文章设置</span></button>
 <button class="primary" disabled={loading||!!loadError||saving||!!conflict||!!job&&running(job)} onclick={()=>publish("publish")}>{live?"更新文章":"发布"}</button></div>
 </header>
 {#if loading}<div class="empty">正在打开…</div>
 {:else if loadError}<div class="empty error" role="alert">{loadError}<button class="soft" onclick={load}>重试</button></div>
 {:else}
 {#if job}
 <div id="progress" role="status"><span class:error={job.status==="failed"}>{jobStatus(job)}{job.error?" · "+apiMessage({code:job.error}):""}</span>
 {#if jobError}<button class="text" onclick={()=>job&&follow(job.id)}>{jobError} · 重新查询</button>{/if}
 <button class="text" onclick={()=>go("history?job="+job?.id)}>查看记录</button></div>
 {/if}
 {#if conflict||error||queue.length}
 <section class="editor-notice card">
 {#if error}<div class="error" role="alert"><Icon name="warning"/> {error}{#if dirty&&!conflict}<button class="text" disabled={saving} onclick={save}>重试保存</button>{/if}</div>{/if}
 {#if conflict}<p>版本已变化，已暂停自动保存。当前输入仍在本页。</p><button class="soft" disabled={saving} onclick={copy}>另存副本</button> <button class="text" onclick={()=>comparing=!comparing}>对比版本</button>
 {#if comparing}<h3>当前输入</h3><pre>{source}</pre><h3>最新版本</h3><pre>{conflict.reason==="source"?conflict.saved.sourceState.current??"原文已移除":conflict.saved.draft.source}</pre>{/if}{/if}
 {#each queue as item}<p>{item.file.name} · {item.error||(item.busy?"正在上传":"等待上传")}{#if item.error}<button class="text" onclick={()=>{item.error="";void upload()}}>重试此图片</button><button class="text" onclick={()=>queue=queue.filter(v=>v!==item)}>取消</button>{/if}</p>{/each}
 </section>
 {/if}
 {#if showPreview&&job}
 <section class="sheet card preview"><div class="previewbar"><Icon name="lock" size={16}/>仅自己可见 · {job.effects.buildMode==="fixture"?"隔离测试页，非正式排版":"第 "+job.revision+" 版"}</div>
 <iframe title="受保护预览" sandbox="" src={"/api/previews/"+job.id+"/posts/"+job.snapshot.contentId+"/index.html"}></iframe></section>
 {:else}
 <section class="sheet card">
 <div class="tools">
 {#each tools as [action,icon,label],i}
 {#if i===3||i===6}<i class="sep"></i>{/if}
 <button class="tool" data-a={action} class:soft={raw&&action==="source"} aria-label={label} title={label} onmousedown={e=>e.preventDefault()} onclick={()=>format(action)}><Icon name={icon}/>{#if action==="image"||action==="source"}<span>{label}</span>{/if}</button>
 {/each}
 <small id="count">{source.slice(bodyStart).replace(/!\[[^\]]*\]\([^)]*\)|\s/g,"").length} 字</small></div>
 <div class="manuscript" bind:this={manuscript}>
 {#if !raw}
 <textarea bind:this={title} rows="1" id="title" aria-label="文章标题" placeholder="输入标题" disabled={!meta.editable.includes("title")} value={String(meta.values.title??"")} use:fit={String(meta.values.title??"")} oninput={e=>edit(patchField(source,"posts","title",e.currentTarget.value))} onkeydown={e=>{if(e.key==="Enter"&&!e.isComposing){e.preventDefault();void focusAt(bodyStart)}}}></textarea>
 {:else}<small>Markdown 源码 · {path}</small>{/if}
 <div id="body">
 {#each parts as part,i}
 {#if part.url}
 <figure>{#if privateImage(part.url)}<img class="inset" alt="文章插图" src={privateImage(part.url)} referrerpolicy="no-referrer"/>{:else}<code>{part.text}</code>{/if}<button class="icon" aria-label="移除插图" onclick={()=>edit(source.slice(0,part.start)+source.slice(part.end))}><Icon name="close"/></button></figure>
 {:else}
 <textarea rows="1" class="part" class:raw data-part={i} aria-label={raw?"文章源码":"文章正文"} placeholder={i===0?"开始写作…":""} value={part.text} use:fit={part.text}
 oninput={e=>{const el=e.currentTarget;edit(changePart(source,part,el.value));void tick().then(()=>{if(parts[i])remember(el,parts[i])})}}
 onselect={e=>remember(e.currentTarget,part)} onclick={e=>remember(e.currentTarget,part)} onkeyup={e=>remember(e.currentTarget,part)} onblur={e=>remember(e.currentTarget,part)}
 onpaste={e=>{const list=Array.from(e.clipboardData?.files??[]);if(list.length){e.preventDefault();remember(e.currentTarget,part);files(list)}}}
 ondragover={e=>{if(e.dataTransfer?.types.includes("Files"))e.preventDefault()}} ondrop={e=>{const list=Array.from(e.dataTransfer?.files??[]);if(list.length){e.preventDefault();remember(e.currentTarget,part);files(list)}}}></textarea>
 {/if}
 {/each}
 </div>
 </div>
 </section>
 {/if}
 {/if}
</main>
{#if settings}<ArticleSettings {source} {blocked} {path} fixed={!!detail||!!pending} onpath={v=>custom=v} onfield={edit} oncover={()=>picker="cover"} onclose={()=>{settings=false;if(dirty)schedule()}}/>{/if}
{#if picker}<ArticlePicker cover={picker==="cover"} onpick={url=>choose(url,picker==="cover")} onfiles={list=>files(list,picker==="cover")} onclose={()=>picker=null}/>{/if}
{#if panel&&detail}<PublishPanel {detail} {live} kind={panel} onclose={()=>panel=null} onjob={v=>{job=v;void follow(v.id)}}/>{/if}
<style>
.editor-notice{width:min(932px,94vw);margin:18px auto;padding:16px;overflow-wrap:anywhere}
.manuscript .raw{font:15px/1.85 Consolas,monospace;min-height:55dvh}
#progress{align-items:center;gap:10px;flex-wrap:wrap}
#progress+.sheet .tools{top:calc(var(--header) + 56px)}
@media(max-width:640px){#progress+.sheet .tools{top:auto}#progress{font-size:12px}}
</style>
