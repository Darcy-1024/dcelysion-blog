<script lang="ts">
import {compareSettings} from "../shared/site-settings";
import { onMount } from "svelte";
import { needsPrivateMedia } from "../shared/editor";
import { isConfiguration } from "../shared/configuration";
import type { DraftDetail } from "../shared/contracts";
import type { Job, PublishingInfo, PublishTarget } from "../shared/publishing";
import type { MediaPlan } from "../shared/media";
import { request, message, ApiFailure } from "./request";
import Icon from "./Icon.svelte";
export let detail: DraftDetail;
export let kind: Job["kind"];
export let live = false;
export let onclose: () => void;
export let onjob: (job: Job) => void;
type Plan = {
	target: PublishTarget;
	revision: number;
	draftId: string;
	base: string;
	before: string | null;
	after: string;
	mediaPlan?: MediaPlan;
	mediaConfirm?: string;
};
let info: PublishingInfo | undefined, plan: Plan | undefined, dialog: HTMLDialogElement;
let targetId = "",
	busy = true,
	error = "",
	unknown = "",
	active = true,
	submitting = false;
const { draft, metadata } = detail;
const preview = kind === "preview";
// Remember only an opaque receipt, never source, credentials or the diff.
const receipt = "dc:receipt:" + draft.id + ":" + kind;
let retryId = "";
function remember(value: string) {
	try {
		if (value) sessionStorage.setItem(receipt, value);
		else sessionStorage.removeItem(receipt);
	} catch {
		/* In-memory retry still uses the original request ID. */
	}
}
function resume() {
	try {
		unknown = sessionStorage.getItem(receipt) || "";
	} catch {
		/* Storage unavailable */
	}
	if (unknown) void submit();
	else void prepare();
}
const config = isConfiguration(draft.kind);
const name = config
	? draft.kind === "music"
		? "音乐"
		: draft.kind==="settings"?"站点设置":"壁纸"
	: String(metadata.values.title);
$: count = new Set(plan?.mediaPlan?.dependencies.map((d) => d.url)).size;
$: update = live && !!plan?.before;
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
	busy = submitting = true;
	error = "";
	const id = unknown || retryId || crypto.randomUUID();
	remember(id);
	try {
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
 <header><h2>{preview?"受保护预览":config?"发布更改":update?"更新文章":"公开文章"}</h2><button class="icon" disabled={submitting} aria-label="关闭" onclick={onclose}><Icon name="close"/></button></header>
 <div class="inside">
 {#if info&&info.targets.length>1}<label class="field"><span>选择发布目标</span><select disabled={busy||!!unknown} value={targetId} onchange={e=>{targetId=e.currentTarget.value;void prepare()}}><option value="">请选择</option>{#each info.targets as target}<option value={target.id}>{target.label}</option>{/each}</select></label>{/if}
 {#if error}<p role="alert" class="error"><Icon name="warning"/> {error}</p>
 {:else if busy}<p role="status">{submitting?"正在提交…":"正在检查版本与附件…"}</p>
 {:else if plan&&!preview}
 <p><b>{config?"将更新"+name:update?"将更新《"+name+"》，原链接不变":"将公开《"+name+"》"}{count?"及 "+count+" 项附件":""}。</b></p>
 {#if draft.kind==="settings"}<p>本次更改：{compareSettings(plan.before,plan.after)||"无字段差异"}</p>{/if}
 {#if plan.target.mode==="local-fixture"}<p class="notice">仅发布到本地隔离目标，不影响线上博客。</p>
 {:else if plan.target.pages}<p>确认后将触发博客自动部署。</p>
 {:else}<p>{plan.target.deploy?"将部署整站版本。":"将推送更改，仍需等待部署。"}</p>{/if}
 {#if count}<p class="notice">附件将先公开，后续发布失败也不会自动撤回。</p>{/if}
 <details><summary>查看差异 · 第 {plan.revision} 版</summary><strong>上次内容</strong><pre>{plan.before||"新内容"}</pre><strong>本次内容</strong><pre>{plan.after}</pre></details>
 {/if}
 </div>
 <footer><button class="plain" disabled={submitting} onclick={onclose}>取消</button>
 {#if unknown}<button class="primary" disabled={busy} onclick={submit}>查询原任务</button>
 {:else if error}<button class="soft" disabled={busy} onclick={prepare}>重新检查</button>
 {:else if !preview}<button class="primary" disabled={!plan||busy} onclick={submit}>{update||config?"确认更新":"确认公开"}</button>{/if}</footer>
</dialog>
