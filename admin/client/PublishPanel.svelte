<script lang="ts">
import {compareSettings} from "../shared/site-settings";
import { onMount } from "svelte";
import { needsPrivateMedia } from "../shared/editor";
import { isConfiguration } from "../shared/configuration";
import type { DraftDetail } from "../shared/contracts";
import type { Job, PostSchedule, PublishingInfo, PublishTarget } from "../shared/publishing";
import type { MediaPlan } from "../shared/media";
import { request, message, ApiFailure } from "./request";
import Icon from "./Icon.svelte";
export let detail: DraftDetail;
export let kind: Job["kind"];
export let live = false;
export let onclose: () => void;
export let onjob: (job: Job) => void;
export let onschedule: ((schedule: PostSchedule) => void) | undefined = undefined;
type Plan = {
	target: PublishTarget;
	revision: number;
	draftId: string;
	base: string;
	before: string | null;
	after: string;
	withdraw?: boolean;
	mediaPlan?: MediaPlan;
	mediaConfirm?: string;
};
function defaultScheduleInput() {
	const next = new Date(Date.now() + 60 * 60_000);
	next.setSeconds(0, 0);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}T${pad(next.getHours())}:${pad(next.getMinutes())}`;
}
let info: PublishingInfo | undefined, plan: Plan | undefined, dialog: HTMLDialogElement;
let targetId = "",
	busy = true,
	error = "",
	unknown = "",
	unknownKind: "job" | "schedule" = "job",
	active = true,
	submitting = false,
	mode: "immediate" | "scheduled" = "immediate",
	scheduleAt = defaultScheduleInput();
const { draft, metadata } = detail;
const preview = kind === "preview";
const withdraw = kind === "withdraw";
const config = isConfiguration(draft.kind);
const canSchedule = !preview && !withdraw && !config && draft.kind === "posts";
// Remember only an opaque receipt, never source, credentials or the diff.
const receipt = "dc:receipt:" + draft.id + ":" + kind;
let retryId = "";
function remember(value: string, receiptKind: "job" | "schedule" = "job") {
	try {
		if (value) sessionStorage.setItem(receipt, `${receiptKind}:${value}`);
		else sessionStorage.removeItem(receipt);
	} catch {
		/* In-memory retry still uses the original request ID. */
	}
}
function resume() {
	try {
		const saved = sessionStorage.getItem(receipt) || "";
		if (saved.startsWith("schedule:")) {
			unknownKind = "schedule";
			unknown = saved.slice("schedule:".length);
		} else if (saved.startsWith("job:")) {
			unknownKind = "job";
			unknown = saved.slice("job:".length);
		} else {
			unknownKind = "job";
			unknown = saved;
		}
	} catch {
		/* Storage unavailable */
	}
	if (unknown) void submit();
	else void prepare();
}
const name = config
	? draft.kind === "music"
		? "音乐"
		: draft.kind==="settings"?"站点设置":"壁纸"
	: String(metadata.values.title || draft.path);
$: count = new Set(plan?.mediaPlan?.dependencies.map((d) => d.url)).size;
$: update = live && !!plan?.before;
$: scheduledMode = canSchedule && mode === "scheduled";
async function prepare() {
	busy = true;
	error = "";
	plan = undefined;
	try {
		info = await request<PublishingInfo>("/api/publishing");
		if (!info.available) throw new ApiFailure(info.reason || "BUILD_UNAVAILABLE");
		if (!info.targets.length) throw new ApiFailure("TARGET_NOT_CONFIGURED");
		if (info.targets.length === 1) targetId = info.targets[0].id;
		if (!targetId) return;
		plan = await request<Plan>("/api/publishing/diff", {
			draftId: draft.id,
			revision: draft.revision,
			targetId,
			kind,
		});
		if (!active) return;
		if (
			!preview &&
			!withdraw &&
			draft.kind === "posts" &&
			plan.mediaPlan?.dependencies.length &&
			needsPrivateMedia(draft.source)
		)
			throw new ApiFailure("MEDIA_PRIVATE_DRAFT");
		if (preview) await submit();
	} catch (cause) {
		error = message(cause);
	} finally {
		busy = false;
	}
}
async function submit() {
	if ((!plan && !unknown) || submitting || !active) return;
	const submitKind: "job" | "schedule" = unknown
		? unknownKind
		: scheduledMode
			? "schedule"
			: "job";
	if (!unknown && submitKind === "schedule") {
		const parsed = Date.parse(scheduleAt);
		if (!Number.isFinite(parsed) || parsed <= Date.now()) {
			error = "定时发布时间须晚于当前时间";
			return;
		}
	}
	busy = submitting = true;
	error = "";
	const id = unknown || retryId || crypto.randomUUID();
	remember(id, submitKind);
	try {
		if (submitKind === "schedule") {
			let schedule: PostSchedule;
			if (unknown)
				schedule = await request<PostSchedule>("/api/schedules/" + encodeURIComponent(id));
			else if (plan)
				schedule = await request<PostSchedule>("/api/schedules", {
					requestId: id,
					draftId: plan.draftId,
					revision: plan.revision,
					base: plan.base,
					targetId,
					confirm: plan.target.fingerprint,
					mediaConfirm: plan.mediaConfirm,
					scheduledAt: new Date(scheduleAt).toISOString(),
				});
			else return;
			remember("");
			if (active) {
				onschedule?.(schedule);
				onclose();
			}
			return;
		}
		let job: Job;
		if (unknown) job = await request<Job>("/api/jobs/" + encodeURIComponent(id));
		else if (plan)
			job = await request<Job>("/api/jobs", {
				requestId: id,
				draftId: plan.draftId,
				revision: plan.revision,
				base: plan.base,
				kind,
				targetId,
				confirm: plan.target.fingerprint,
				mediaConfirm: plan.mediaConfirm,
			});
		else return;
		remember("");
		if (active) {
			onjob(job);
			onclose();
		}
	} catch (cause) {
		if (unknown && cause instanceof ApiFailure && cause.code === "NOT_FOUND") {
			// A delayed original POST may still arrive. Reuse its ID after rechecking.
			retryId = id;
			unknown = "";
			plan = undefined;
			error = "尚未查到原任务。请重新检查，确认后会沿用原请求，避免重复提交。";
		} else if (!(cause instanceof ApiFailure) || unknown || cause.code === "EXECUTOR_FAILED") {
			unknown = id;
			unknownKind = submitKind;
			error = "提交结果尚未确认，请查询原任务或查看发布记录，不要重复提交。";
		} else {
			remember("");
			retryId = "";
			error = message(cause);
			plan = undefined;
		}
	} finally {
		busy = submitting = false;
	}
}
onMount(() => {
	dialog.showModal();
	resume();
	return () => {
		active = false;
		dialog?.close();
	};
});
</script>
<dialog bind:this={dialog} oncancel={e=>{if(submitting)e.preventDefault();else onclose()}}>
 <header><h2>{preview?"受保护预览":withdraw?"撤回文章":config?"发布更改":update?"更新文章":"公开文章"}</h2><button class="icon" disabled={submitting} aria-label="关闭" onclick={onclose}><Icon name="close"/></button></header>
 <div class="inside">
 {#if info&&info.targets.length>1}<label class="field"><span>选择发布目标</span><select disabled={busy||!!unknown} value={targetId} onchange={e=>{targetId=e.currentTarget.value;void prepare()}}><option value="">请选择</option>{#each info.targets as target}<option value={target.id}>{target.label}</option>{/each}</select></label>{/if}
 {#if error}<p role="alert" class="error"><Icon name="warning"/> {error}</p>
 {:else if busy}<p role="status">{submitting?"正在提交…":"正在检查版本与附件…"}</p>
 {:else if plan&&!preview}
 {#if withdraw}
 <p><b>将从公开站点撤回《{name}》。</b>原公开文件会被移除，私有草稿仍保留在后台，可随时重新编辑和发布。</p>
 {:else}
 <p><b>{config?"将更新"+name:update?"将更新《"+name+"》，原链接不变":"将公开《"+name+"》"}{count?"及 "+count+" 项附件":""}。</b></p>
 {/if}
 {#if canSchedule}
 <div class="publish-mode-group">
  <label class="field"><span>发布方式</span>
   <select disabled={submitting} bind:value={mode}>
    <option value="immediate">立即发布</option>
    <option value="scheduled">定时发布</option>
   </select>
  </label>
  {#if scheduledMode}
   <label class="field"><span>计划发布时间（本机时区）</span>
    <input type="datetime-local" disabled={submitting} bind:value={scheduleAt} />
   </label>
   <p class="notice">到达设定时间后会自动校验第 {plan.revision} 版与远端基线并入队发布；期间若修改草稿或改为仅自己可见，定时计划会自动拦截。</p>
  {/if}
 </div>
 {/if}
 {#if draft.kind==="settings"}<p>本次更改：{compareSettings(plan.before,plan.after)||"无字段差异"}</p>{/if}
 {#if plan.target.mode==="local-fixture"}<p class="notice">仅发布到本地隔离目标，不影响线上博客。</p>
 {:else if plan.target.pages}<p>{withdraw?"确认后将移除公开文章并触发博客自动部署。":scheduledMode?"到达计划时间后将触发博客自动部署。":"确认后将触发博客自动部署。"}</p>
 {:else}<p>{plan.target.deploy?"将部署整站版本。":"将推送更改，仍需等待部署。"}</p>{/if}
 {#if count&&!withdraw}<p class="notice">附件将先公开，后续发布失败也不会自动撤回。</p>{/if}
 <details><summary>查看差异 · 第 {plan.revision} 版</summary><strong>上次内容</strong><pre>{plan.before||"新内容"}</pre><strong>{withdraw?"撤回后":"本次内容"}</strong><pre>{withdraw?"（将移除公开文件）":plan.after}</pre></details>
 {/if}
 </div>
 <footer><button class="plain" disabled={submitting} onclick={onclose}>取消</button>
 {#if unknown}<button class="primary" disabled={busy} onclick={submit}>查询原任务</button>
 {:else if error}<button class="soft" disabled={busy} onclick={prepare}>重新检查</button>
 {:else if !preview}<button class={withdraw?"primary danger-btn":"primary"} disabled={!plan||busy} onclick={submit}>{withdraw?"确认撤回":scheduledMode?"确认定时发布":update||config?"确认更新":"确认公开"}</button>{/if}</footer>
</dialog>
