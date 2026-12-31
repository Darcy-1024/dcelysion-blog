<script lang="ts">
import { onMount, tick, untrack } from "svelte";
import {jobStatus} from "./publication";
import { isConfiguration } from "../shared/configuration.js";
import type { Draft } from "../shared/contracts.js";
import type {
	Job,
	PostSchedule,
	PublishingInfo,
	PublishTarget,
	Release,
} from "../shared/publishing.js";
import { apiMessage, publishWords as words } from "./i18n.js";
import { jobs, syncTaskList, upsertTask, lastCompletedPublishAt, retainTaskCenter, retryTaskPoll, pollError } from "./task-center";
import { beginNavigationProgress } from "./workspace-state";

let {
	draft = null,
	locked = false,
	onexpired = () => {},
	initialJobId = null,
}: {
	draft?: Draft | null;
	locked?: boolean;
	onexpired?: () => void;
	initialJobId?: string | null;
} = $props();
let info = $state<PublishingInfo | null>(null);
let targetId = $state("");
let tasks = $state<Job[]>([]);
let schedules = $state<PostSchedule[]>([]);
let schedulesLoading = $state(true);
let schedulesError = $state("");
let selected = $state<Job | null>(null);
let versions = $state<Release[]>([]);
let error = $state("");
let busy = $state(false);
let confirmation = $state("");
let confirmDialog: HTMLDialogElement;
let cancelButton: HTMLButtonElement;
let confirmationAction: (() => Promise<void>) | null = null;
let trigger: HTMLElement | null = null;
function closeConfirmation() {
	confirmDialog?.close();
	confirmation = "";
	confirmationAction = null;
	trigger?.focus();
}
async function ask(message: string, action: () => Promise<void>) {
	trigger =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	confirmation = message;
	confirmationAction = action;
	await tick();
	confirmDialog.showModal();
	cancelButton.focus();
}
function acceptConfirmation() {
	const action = confirmationAction;
	closeConfirmation();
	void action?.();
}
let plan = $state<{
	path: string;
	before: string | null;
	after: string;
	base: string;
	revision: number;
	draftId: string;
	target: PublishTarget;
	mediaConfirm?: string | null;
	mediaPlan?: { dependencies: { url: string }[] };
} | null>(null);
let pending: {
	requestId: string;
	draftId: string;
	revision: number;
	targetId: string;
	kind: string;
	base: string;
	confirm: string;
	mediaConfirm?: string | null;
} | null = null;
const target = $derived(info?.targets.find((value) => value.id === targetId));
const snapshot = $derived(draft ? `${draft.id}:${draft.revision}` : "");
let plannedSnapshot = $state("");
$effect(() => {
	if (snapshot !== plannedSnapshot) {
		plannedSnapshot = snapshot;
		plan = null;
		pending = null;
		untrack(closeConfirmation);
	}
});
async function call<T>(path: string, input?: unknown): Promise<T> {
	const response = await fetch(path, {
		cache: "no-store",
		credentials: "same-origin",
		...(input === undefined
			? {}
			: {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(input),
				}),
	});
	const result = await response.json();
	if (!result.ok) {
		if (result.error.code === "UNAUTHORIZED") onexpired();
		throw new Error(apiMessage(result.error));
	}
	return result.data;
}
let loadSerial = 0;
let scheduleSerial = 0;
let selectSerial = 0;
let releaseSerial = 0;
let active = false;
let refreshing = false;
let selectedId = "";
let lastInitialJobId: string | null = null;
async function refreshReleases() {
	const serial = ++releaseSerial;
	const id = targetId;
	if (!target?.deploy) { versions = []; return; }
	try {
		const next = await call<Release[]>(`/api/releases?targetId=${encodeURIComponent(id)}`);
		if (active && serial === releaseSerial && id === targetId) versions = next;
	} catch (cause) {
		if (active && serial === releaseSerial && id === targetId) error = (cause as Error).message;
	}
}
async function loadSchedules() {
	const serial = ++scheduleSerial;
	schedulesLoading = true;
	schedulesError = "";
	try {
		const list = await call<PostSchedule[]>("/api/schedules");
		if (active && serial === scheduleSerial) schedules = list;
	} catch (cause) {
		if (active && serial === scheduleSerial) schedulesError = (cause as Error).message;
	} finally {
		if (active && serial === scheduleSerial) schedulesLoading = false;
	}
}
function refreshVisibleSchedules() {
	if (active && document.visibilityState === "visible" && !schedulesLoading && !busy)
		void loadSchedules();
}
async function loadAll() {
	void loadSchedules();
	const serial = ++loadSerial;
	const done = beginNavigationProgress();
	refreshing = true;
	++releaseSerial;
	error = "";
	try {
		const [config, list] = await Promise.all([
			call<PublishingInfo>("/api/publishing"),
			call<Job[]>("/api/jobs"),
		]);
		if (!active || serial !== loadSerial) return;
		info = config;
		targetId ||= info.targets[0]?.id || "";
		tasks = list;
		syncTaskList(list);
		await Promise.all([refreshReleases(), selectedId ? choose(selectedId) : Promise.resolve()]);
	} catch (cause) {
		if (active && serial === loadSerial) error = (cause as Error).message;
	} finally {
		done();
		if (serial === loadSerial) {
			refreshing = false;
			mergeTasks($jobs);
		}
	}
}
function mergeTasks(list: Job[]) {
	if (!active) return;
	const byId = new Map(tasks.map(task => [task.id, task]));
	for (const job of list) byId.set(job.id, job);
	tasks = [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	if (selected?.id === selectedId && selected) selected = list.find(job => job.id === selectedId) ?? selected;
}
async function inspect() {
	if (!draft || !target) return;
	busy = true;
	error = "";
	try {
		plan = await call("/api/publishing/diff", {
			draftId: draft.id,
			revision: draft.revision,
			targetId,
		});
		plannedSnapshot = snapshot;
		pending = null;
	} catch (cause) {
		error = (cause as Error).message;
	} finally {
		busy = false;
	}
}
async function create(kind: "preview" | "publish") {
	if (!plan || !target) return;
	pending ||= {
		requestId: crypto.randomUUID(),
		draftId: plan.draftId,
		revision: plan.revision,
		targetId,
		kind,
		base: plan.base,
		confirm: target.fingerprint,
		mediaConfirm: plan.mediaConfirm,
	};
	if (pending.kind !== kind) {
		pending = { ...pending, requestId: crypto.randomUUID(), kind };
	}
	const input = { ...pending };
	const mediaNotice = plan.mediaPlan?.dependencies.length
		? `\n将先把 ${plan.mediaPlan.dependencies.length} 项固定媒体依赖交付到公开目录和 R2 公共桶；构建或推送随后失败也不会自动撤回这些公开文件。确认此公开动作。`
		: "";
	if (kind === "publish")
		return ask(
			`固定 r${plan.revision}，提交 ${plan.path} 及固定的公开媒体分发快照。\n目标：${target.label} / ${target.branch}\n${target.pages ? "推送 master 会触发 GitHub Pages 自动部署。\n" : ""}${target.deploy ? "随后安装整站 release。" : "只同步 Git。"}\n${target.mode === "local-fixture" ? "本次仅隔离测试仓库和本地目录。" : ""}${mediaNotice}`,
			() => submit(input),
		);
	await submit(input);
}
async function submit(input: Record<string, unknown>) {
	busy = true;
	error = "";
	try {
		const next = await call<Job>("/api/jobs", input);
		if (!active) return;
		upsertTask(next);
		selected = next;
		selectedId = next.id;
		pending = null;
		await loadAll();
	} catch (cause) {
		error = (cause as Error).message;
	} finally {
		busy = false;
	}
}
async function choose(id: string) {
	const serial = ++selectSerial;
	selectedId = id;
	error = "";
	try {
		const detail = await retryTaskPoll(id);
		if (!active || serial !== selectSerial) return;
		if (detail) selected = detail;
		else error = $pollError[id] || "无法读取任务";
	} catch (cause) {
		if (active && serial === selectSerial) error = (cause as Error).message;
	}
}
async function retry() {
	if (!selected) return;
	busy = true;
	error = "";
	try {
		const next = await call<Job>(`/api/jobs/${selected.id}/retry`, {});
		if (!active) return;
		upsertTask(next);
		if (selectedId === next.id) selected = next;
		await loadAll();
	} catch (cause) {
		error = (cause as Error).message;
	} finally {
		busy = false;
	}
}
async function rollback(id: string) {
	if (!target) return;
	const input = {
		targetId,
		releaseId: id,
		expected: versions.find((value) => value.current)?.id || null,
		confirm: target.fingerprint,
	};
	await ask(
		`把整个站点 current 切换为 ${id}？不会改写 Git 历史。\n目标：${target.label}\n${target.mode === "local-fixture" ? "仅隔离测试目录。" : ""}`,
		() => performRollback(input),
	);
}
async function cancelSchedule(id: string) {
	busy = true;
	error = "";
	try {
		const cancelled = await call<PostSchedule>(`/api/schedules/${encodeURIComponent(id)}/cancel`, {});
		if (!active) return;
		schedules = schedules.map((item) => item.id === id ? cancelled : item);
		await loadSchedules();
	} catch (cause) {
		error = (cause as Error).message;
	} finally {
		busy = false;
	}
}
const scheduleLabels: Record<PostSchedule["status"], string> = {
	scheduled: "待执行",
	enqueued: "已入队",
	cancelled: "已取消",
	failed: "已拦截",
};
async function performRollback(input: Record<string, unknown>) {
	busy = true;
	error = "";
	try {
		versions = await call("/api/releases/rollback", input);
	} catch (cause) {
		error = (cause as Error).message;
	} finally {
		busy = false;
	}
}
onMount(() => {
	active = true;
	const release = retainTaskCenter();
	const unsubscribe = jobs.subscribe(list => { if (!refreshing) mergeTasks(list); });
	let completion = $lastCompletedPublishAt?.serial;
	const stopCompletion = lastCompletedPublishAt.subscribe(event => {
		if (event && event.serial !== completion) {
			completion = event.serial;
			if (event.job.target.id === targetId && target?.deploy) void refreshReleases();
		}
	});
	lastInitialJobId = initialJobId;
	selectedId = initialJobId || "";
	void loadAll();
	return () => {
		active = false;
		loadSerial++;
		scheduleSerial++;
		selectSerial++;
		releaseSerial++;
		unsubscribe();
		stopCompletion();
		release();
		confirmDialog?.close();
	};
});
$effect(() => {
	const id = initialJobId;
	if (id !== lastInitialJobId) {
		lastInitialJobId = id;
		if (id) untrack(() => void choose(id));
	}
});
</script>
<svelte:document onvisibilitychange={refreshVisibleSchedules}/>
<section class="publishing panel">
 <div class="publish-heading"><h2>{draft?words.title:words.queue}</h2><button disabled={busy} onclick={()=>void loadAll()}>{words.refresh}</button></div>
 {#if error}<p class="error" role="alert">{error}</p>{/if}

 {#if info}
  <p class="muted">保存只进私有区。候选提交、Git 推送、release 安装分别记录。{#if draft && !isConfiguration(draft.kind)}仅自己可见的文章不能发布。{/if}</p>
  {#if !info.targets.length}<p>尚未配置真实目标。</p>{:else}<label>执行目标<select bind:value={targetId} disabled={busy} onchange={()=>{plan=null;pending=null;versions=[];void loadAll();}}>{#each info.targets as value}<option value={value.id}>{value.label} · {value.branch}</option>{/each}</select></label>{/if}
  {#if target}<p>{target.mode==='local-fixture'?'仅隔离验收：本地 bare remote + 临时 release 目录。':target.label}{target.pages?' '+words.pushDeploy:''}</p>{/if}
  <p>构建：{info.buildMode==='fixture'?'fixture（不代表真实 Astro 渲染）':info.buildMode==='github-actions'?words.cloudBuild:'受限容器中的真实 Astro 管线'}{!info.available?' · '+apiMessage({code:info.reason||'BUILD_UNAVAILABLE'}):''}</p>
  {#if draft}<div class="editor-actions"><button disabled={busy||locked||!target} onclick={()=>void inspect()}>{words.diff} · r{draft.revision}</button><button disabled={busy||locked||!plan||!info.available} onclick={()=>void create('preview')}>{words.preview}</button><button class="primary" disabled={busy||locked||!plan||!info.available} onclick={()=>void create('publish')}>{words.publish}</button></div>{#if locked}<p>先完成当前私有保存，再固定预览或发布快照。</p>{/if}{/if}
  {#if plan}<details open><summary>{plan.path} · 固定 r{plan.revision} · 基准 {plan.base.slice(0,12)}</summary><div class="publish-diff"><div><strong>远端基准</strong><pre>{plan.before||'（新内容）'}</pre></div><div><strong>候选快照</strong><pre>{plan.after}</pre></div></div></details>{/if}
 {/if}
 <h3>{words.schedules}</h3>
 {#if schedulesError}<p class="error" role="alert">{words.scheduleLoadFailed} {schedulesError} <button onclick={loadSchedules}>{words.retrySchedules}</button></p>
 {:else if schedulesLoading && !schedules.length}<p class="muted" role="status">{words.schedulesLoading}</p>
 {:else if !schedules.length}<p class="muted">{words.schedulesEmpty}</p>{/if}
 <div class="publish-schedule-list" aria-busy={schedulesLoading}>
  {#each schedules as item}
   <div class="release-row">
    <div>
     <strong>{item.title} · r{item.revision}</strong>
     <span class="muted"> · {new Date(item.scheduledAt).toLocaleString("zh-CN")} · {scheduleLabels[item.status]}{item.error ? `（${apiMessage({ code: item.error })}）` : ""}</span>
    </div>
    <div>
     {#if item.status === "scheduled"}<button disabled={busy} onclick={() => void cancelSchedule(item.id)}>{words.cancelSchedule}</button>{/if}
     {#if item.jobId}<button disabled={busy} onclick={() => void choose(item.jobId!)}>查看任务</button>{/if}
    </div>
   </div>
  {/each}
 </div>
 <h3>{words.queue}</h3>
 {#if !tasks.length}<p class="muted">{words.empty}</p>{/if}
 <div class="publish-task-list">{#each tasks as task}<button class:active={selected?.id===task.id} onclick={()=>void choose(task.id)}><strong>{task.snapshot.path} · r{task.revision} · {task.kind==='preview'?'预览':task.kind==='withdraw'?'撤回':'发布'}</strong><span>{jobStatus(task)} / {words.stages[task.stage]||task.stage}</span></button>{/each}</div>
 {#if selected}<div class="job-detail"><h3>{selected.kind==='preview'?'预览':selected.kind==='withdraw'?'撤回':'发布'}任务 · {selected.id}</h3><p>{selected.target.label} · {selected.target.branch} · 第 {selected.revision} 版</p><details><summary>查看版本差异</summary><strong>原内容</strong><pre>{selected.snapshot.remoteBase??selected.snapshot.baseSource??"新内容"}</pre><strong>{selected.kind==='withdraw'?'撤回后':'本次快照'}</strong><pre>{selected.kind==='withdraw'?'（撤回，移除公开文件）':selected.mediaPlan?.source??selected.snapshot.source}</pre></details><p>{jobStatus(selected)} · {words.stages[selected.stage]||selected.stage}</p><p>候选提交：<code>{selected.effects.commit||'未形成'}</code><br/>Git 推送：{selected.effects.pushed?'已完成':'未完成'} · release 安装：{selected.effects.installed?'已完成':'未完成'}</p>{#if selected.effects.release}<p>release：<code>{selected.effects.release}</code></p>{/if}{#if selected.error}<p class="error">{apiMessage({code:selected.error})}（{selected.error}）</p>{/if}{#if selected.status==='failed'}<button disabled={busy} onclick={()=>void retry()}>{words.retry}</button>{/if}<ol class="job-logs">{#each selected.logs as log}<li>{words.stages[log.stage]||log.stage}：{log.message}</li>{/each}</ol>
 {#if selected.kind==='preview'&&selected.status==='succeeded'}<p>受保护静态排版预览。脚本、表单、后台 API、外部媒体及统计请求已阻止。{selected.effects.buildMode==='fixture'?'当前是 fixture 页面。':''}</p><iframe title="受保护预览" sandbox="" src={`/api/previews/${selected.id}/${selected.snapshot.kind==='posts'?`posts/${selected.snapshot.contentId}/index.html`:'index.html'}`}></iframe>{/if}
 </div>{/if}
 {#if target?.deploy}<h3>{words.versions}</h3><p class="muted">回退整站产物，不改变 Git 或单篇内容历史。</p>{#if !versions.length}<p>暂无可校验的 release。</p>{/if}{#each versions as version}<div class="release-row"><code>{version.id}</code><span>{version.current?'当前版本':''}</span><button disabled={busy||version.current} onclick={()=>void rollback(version.id)}>{words.rollback}</button></div>{/each}{/if}
</section>
<dialog bind:this={confirmDialog} class="admin-confirm" aria-label="确认发布或回退" oncancel={(event)=>{event.preventDefault();closeConfirmation();}}><h2>确认操作</h2><p>{confirmation}</p><div class="editor-actions"><button bind:this={cancelButton} onclick={closeConfirmation}>取消</button><button class="primary" disabled={busy} onclick={acceptConfirmation}>确认执行</button></div></dialog>
