<script lang="ts">
import { tick } from "svelte";
import { fetchStudioJobLogs } from "./studio-api";
import Icon from "./Icon.svelte";
import StudioPreviewPane from "./StudioPreviewPane.svelte";
import type {
	StudioArticleDraftPreview,
	StudioDynamic,
	StudioPublishJob,
} from "./studio-types";
import {
	formatFullTime,
	editMeta,
	hasUnpublishedChanges,
	formatShortTime,
	isDynamicShareable,
	managementMeta,
	planMeta,
	publishMeta,
	sourceHealthMeta,
	visibilityMeta,
} from "./studio-state";

export let kind:
	| "none"
	| "detail"
	| "revisions"
	| "confirm"
	| "publish"
	| "poster"
	| "article"
	| "comments" = "none";
export let target: StudioDynamic | null = null;
export let allDynamics: StudioDynamic[] = [];
export let job: StudioPublishJob | null = null;
export let articleDraft: StudioArticleDraftPreview | null = null;
export let confirmTitle = "";
export let confirmBody = "";
export let confirmHint = "";
export let confirmLabel = "确认";
export let confirmDanger = false;
export let dark = false;
export let mockMode = true;

export let onClose: () => void = () => {};
export let onConfirm: () => void = () => {};
export let onRestoreRevision: (item: StudioDynamic, rev: number) => void = () => {};
export let onCopyLink: (url: string) => void = () => {};
export let onOpenPoster: (item: StudioDynamic) => void = () => {};
export let onContinueCompose: () => void = () => {};
export let onViewTarget: (item: StudioDynamic) => void = () => {};
export let onRetryJob: (jobId: string) => void = () => {};
export let onVerifyDynamic: (dynamicId: string) => void = () => {};
export let onSimulateJobState: (
	jobId: string,
	state: "live" | "partial_live" | "failed" | "withdrawing" | "partial_withdrawn" | "withdrawn",
) => void = () => {};

let posterCanvas: HTMLCanvasElement | undefined;
let posterNotice = "";
let logRequest: ReturnType<typeof fetchStudioJobLogs> | null = null;
$: if (kind !== "publish") logRequest = null;
let modal: HTMLElement;
let previousFocus: HTMLElement | null = null;
let wasOpen = false;
$: if (kind !== "none" && !wasOpen) {
	wasOpen = true;
	previousFocus = document.activeElement as HTMLElement;
	void tick().then(() => modal?.querySelector<HTMLElement>("button")?.focus());
} else if (kind === "none" && wasOpen) {
	wasOpen = false;
	void tick().then(() => previousFocus?.focus());
}
function handleKey(event: KeyboardEvent) {
	if (kind === "none") return;
	if (event.key === "Escape") { event.preventDefault(); onClose(); }
	if (event.key === "Tab" && modal) {
		const controls = Array.from(modal.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)")).filter((element) => element.getClientRects().length);
		const first = controls[0], last = controls.at(-1);
		if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
		else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
	}
}

$: shareSnapshot = target?.verifiedSnapshot ?? null;
$: canShare = target ? isDynamicShareable(target) : false;
$: detailRefs = target
	? target.refs
			.map((id) => allDynamics.find((entry) => entry.id === id))
			.filter((entry): entry is StudioDynamic => Boolean(entry))
	: [];

function downloadPosterPng() {
	if (!canShare || !shareSnapshot) return;
	const canvas = posterCanvas ?? document.createElement("canvas");
	canvas.width = 720;
	canvas.height = 960;
	const ctx = canvas.getContext("2d");
	if (!ctx) {
		posterNotice = "当前浏览器不支持导出画布，请截图保存预览";
		return;
	}
	const grad = ctx.createLinearGradient(0, 0, 720, 960);
	grad.addColorStop(0, "#f5eff9");
	grad.addColorStop(0.55, "#ffffff");
	grad.addColorStop(1, "#f7edf4");
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, 720, 960);
	ctx.fillStyle = "#5c3f6e";
	ctx.font = "bold 28px sans-serif";
	ctx.fillText("DcElysion · 动态", 48, 86);
	ctx.fillStyle = "#6e6277";
	ctx.font = "20px sans-serif";
	ctx.fillText(`Darcy · ${formatShortTime(shareSnapshot.displayTime)}`, 48, 128);
	ctx.fillStyle = "#261c2e";
	ctx.font = "28px sans-serif";
	const text = (shareSnapshot.content || "").slice(0, 260);
	const lines: string[] = [];
	let buf = "";
	for (const ch of text) {
		buf += ch;
		if (ch === "\n" || buf.length >= 20) {
			lines.push(buf.replace("\n", ""));
			buf = "";
		}
	}
	if (buf) lines.push(buf);
	lines.slice(0, 14).forEach((line, i) => ctx.fillText(line, 48, 210 + i * 44));
	ctx.fillStyle = "#6e6277";
	ctx.font = "18px sans-serif";
	ctx.fillText(`公开链接：${shareSnapshot.publicUrl}`, 48, 886);
	ctx.fillText("仅基于已核验公开版本生成（阶段 1 预览）", 48, 916);
	try {
		const a = document.createElement("a");
		a.href = canvas.toDataURL("image/png");
		a.download = `${shareSnapshot.slug}-poster.png`;
		a.click();
		posterNotice = "已导出 PNG 海报";
	} catch {
		posterNotice = "导出失败，请直接截图保存预览";
	}
}
</script>

<svelte:window onkeydown={handleKey} />

{#if kind !== "none"}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div class="ds-overlay" onclick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
		<div class="ds-modal" bind:this={modal} class:wide={kind === "detail" || kind === "article" || kind === "publish"} role="dialog" aria-modal="true" aria-label="动态工作台详情">
			{#if kind === "detail" && target}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px; display: flex; align-items: center; gap: 8px;">
						<Icon name="eye" size={18} />动态详情与核验状态
					</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					<div class="ds-card-badges">
						<span class="ds-chip ds-chip-{visibilityMeta(target.visibility).tone}">{visibilityMeta(target.visibility).label}</span>
						<span class="ds-chip ds-chip-{managementMeta(target.managementState).tone}">{managementMeta(target.managementState).label}</span>
						<span class="ds-chip ds-chip-{publishMeta(target.publishState).tone}">{publishMeta(target.publishState).label}</span>
						<span class="ds-chip ds-chip-{editMeta(target.editState).tone}">{editMeta(target.editState).label}</span>
						<span class="ds-chip ds-chip-{planMeta(target.publishPlan).tone}">{planMeta(target.publishPlan).label}</span>
						{#if target.verifiedSnapshot && target.currentRev > target.verifiedSnapshot.rev}
							<span class="ds-chip ds-chip-amber">当前 r{target.currentRev} · 线上 r{target.verifiedSnapshot.rev}</span>
						{/if}
					</div>
					{#if target.sourceReceipts.length > 0}
						<div class="ds-receipt-row">
							{#each target.sourceReceipts as r (r.source)}
								{@const rm = sourceHealthMeta(r.state)}
								<span class="ds-chip ds-chip-{rm.tone}">{r.label}：{rm.label} · {r.detail}</span>
							{/each}
						</div>
					{/if}
					<StudioPreviewPane
						content={target.content}
						displayTime={target.displayTime}
						location={target.location}
						pinned={target.pinned}
						topics={target.topics}
						media={target.media}
						bilibili={target.bilibili ?? null}
						globalDark={dark}
						initialViewMode="detail"
					/>
					{#if detailRefs.length > 0}
						<div class="ds-detail-refs">
							<small style="display: inline-flex; align-items: center; gap: 5px; font-weight: 560;">
								<Icon name="link-2" size={13} />关联动态 ({detailRefs.length})
							</small>
							<div class="ds-detail-ref-list">
								{#each detailRefs as ref (ref.id)}
									<button type="button" class="ds-detail-ref-item" onclick={() => onViewTarget(ref)}>
										<span>{ref.content.slice(0, 48) || ref.slug}</span>
										<small>{formatShortTime(ref.displayTime)}</small>
									</button>
								{/each}
							</div>
						</div>
					{/if}
					<small>标识：<code>{target.slug}</code> · 创建 {formatFullTime(target.createdAt)} · 更新 {formatFullTime(target.updatedAt)}</small>
				</div>
				<footer class="ds-modal-foot">
					{#if canShare}
						<button type="button" class="ds-btn ds-btn-soft" onclick={() => onOpenPoster(target)}>生成分享海报</button>
					{/if}
					<button type="button" class="ds-btn ds-btn-primary" onclick={onClose}>关闭</button>
				</footer>

			{:else if kind === "revisions" && target}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px; display: flex; align-items: center; gap: 8px;">
						<Icon name="history" size={18} />历史版本 · {target.slug}
					</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					{#each target.revisions as rev (rev.rev)}
						<div class="ds-surface" style="padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; box-shadow: none;">
							<div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
								<strong>r{rev.rev}</strong>
								{#if rev.snapshotTag === "live_verified"}
									<span class="ds-chip ds-chip-green">线上已核验</span>
								{:else if rev.snapshotTag === "pending_publish"}
									<span class="ds-chip ds-chip-accent">待发布快照</span>
								{:else if rev.snapshotTag === "autosave"}
									<span class="ds-chip ds-chip-neutral">自动保存</span>
								{:else}
									<span class="ds-chip ds-chip-neutral">手动保存</span>
								{/if}
								<small>{formatFullTime(rev.savedAt)} · {rev.mediaCount} 图 · {rev.mode === "markdown" ? "Markdown" : "普通模式"}</small>
								<button
									type="button"
									class="ds-btn ds-btn-sm ds-btn-soft"
									style="margin-left: auto;"
									onclick={() => onRestoreRevision(target, rev.rev)}
								>
									载入到编辑器
								</button>
							</div>
							<p style="font-size: 13.5px; color: var(--body);">{rev.summary || rev.content.slice(0, 90)}</p>
						</div>
					{:else}
						<p class="ds-empty">暂无历史修订</p>
					{/each}
				</div>
				<footer class="ds-modal-foot">
					<button type="button" class="ds-btn ds-btn-primary" onclick={onClose}>关闭</button>
				</footer>

			{:else if kind === "confirm"}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px;">{confirmTitle}</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					<p style="font-size: 14.5px; line-height: 1.65;">{confirmBody}</p>
					{#if confirmHint}
						<div class="ds-banner {confirmDanger ? 'ds-banner-red' : 'ds-banner-amber'}">
							<Icon name="warning" size={16} />
							<div class="ds-banner-body">{confirmHint}</div>
						</div>
					{/if}
				</div>
				<footer class="ds-modal-foot">
					<button type="button" class="ds-btn ds-btn-ghost" onclick={onClose}>取消</button>
					<button type="button" class="ds-btn {confirmDanger ? 'ds-btn-danger' : 'ds-btn-primary'}" onclick={onConfirm}>
						{confirmLabel}
					</button>
				</footer>

			{:else if kind === "publish" && job}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px; display: flex; align-items: center; gap: 8px;">
						<Icon name={job.state === "live" ? "check-circle" : job.state === "failed" ? "close-circle" : "cloud-check"} size={20} />
						{job.state === "live"
							? "发布已上线并完成核验"
							: job.state === "partial_live"
								? "部分上线 · 请核对双源回执"
								: job.state === "withdrawn" ? "双源已下线 · 仅自己可见" : job.state === "partial_withdrawn" ? "部分撤回 · 1/2 源已移除" : job.state === "withdrawing"
									? "撤回中 · 等待双源确认下线"
									: job.state === "failed"
										? job.kind === "withdraw" ? "撤回失败 · 尚未确认下线" : "发布失败 · 草稿已完整保留"
										: job.kind === "schedule"
											? "定时发布已接管，可离开"
											: "已接管，可离开"}
					</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					<div class="ds-banner ds-banner-{job.state === 'live' ? 'green' : job.state === 'failed' ? 'red' : job.state === 'partial_live' || job.state === 'withdrawing' ? 'amber' : 'blue'}">
						<Icon name="file-info" size={17} />
						<div class="ds-banner-body">
							<strong>任务 #{job.id} · r{job.rev}</strong>
							{#if job.sha}<small style="margin-left: 6px;">SHA: <code>{job.sha.slice(0, 12)}</code></small>{/if}
							<div>
								{#if job.state === "live"}
									Cloudflare 与 EdgeOne 均已通过版本及动态图片核验。 {canShare ? "可分享已核验版本。" : "当前动态不可分享。"}
								{:else if job.state === "partial_live"}
									仅部分源站确认生效，未达到双源核验标准，暂不视为完整上线。
								{:else if job.state === "withdrawn"}
									双源已确认下线，仅自己可见。
								{:else if job.state === "withdrawing" || job.state === "partial_withdrawn"}
									{job.status === "failed" ? "撤回未完成，请重试并核对双源回执。" : "撤回任务正在执行，双源确认下线前仍可能公开可见。"}
								{:else if job.state === "failed"}
									{job.error || "模拟构建或推送异常，已保留原修订与所有附件，可随时重试。"}
								{:else}
									正文、图片顺序与附件已锁定为不可变快照并入队，现在可以安全离开本页。
								{/if}
							</div>
						</div>
					</div>

					{#if target && canShare && hasUnpublishedChanges(target)}<div class="ds-banner ds-banner-amber">仅分享已核验旧版 r{shareSnapshot?.rev}，不包含未发布修改。</div>{/if}
					<div class="ds-job-steps">
						{#each job.steps as step}
							<span class="ds-step {step.state}">
								<Icon name={step.state === "done" ? "check" : step.state === "failed" ? "close" : step.state === "active" ? "sparkles" : "time"} size={13} />
								{step.label}
							</span>
						{/each}
					</div>

					<div class="ds-receipt-row">
						{#each job.sources as s (s.source)}
							{@const rm = sourceHealthMeta(s.state)}
							<span class="ds-chip ds-chip-{rm.tone}">{s.label}：{rm.label}（{s.detail}）</span>
						{/each}
					</div>

					{#if !mockMode && job.status}
						{#key job.id}
							<details ontoggle={(event) => {
								logRequest = event.currentTarget.open && job ? fetchStudioJobLogs(job.id) : null;
							}}>
								<summary>任务日志</summary>
								{#if logRequest}
									{#await logRequest}
										<small>正在读取日志…</small>
									{:then logs}
										{#each logs as line}
											<p>{formatFullTime(line.created_at)} · {line.message}</p>
										{:else}
											<small>暂无日志</small>
										{/each}
									{:catch}
										<small>无法读取日志，请收起后重试。</small>
									{/await}
								{/if}
							</details>
						{/key}
					{/if}
					{#if mockMode}
						<details class="ds-surface ds-demo" style="padding: 10px 12px; background: var(--hover); box-shadow: none;"><summary>演示场景</summary>
							<small style="display: block; margin-bottom: 6px;">阶段 1 交互模拟 · 切换任务状态预览异常与收尾态：</small>
							<div style="display: flex; flex-wrap: wrap; gap: 6px;">
								<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => onSimulateJobState(job!.id, "live")}>模拟双源已上线</button>
								<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => onSimulateJobState(job!.id, "partial_live")}>模拟部分上线</button>
								<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => onSimulateJobState(job!.id, "withdrawing")}>模拟撤回中</button>
								<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => onSimulateJobState(job!.id, "withdrawn")}>模拟已撤回</button>
								<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => onSimulateJobState(job!.id, "failed")}>模拟失败</button>
							</div>
						</details>
					{:else if ["failed", "partial_live", "pending_verify", "partial_withdrawn"].includes(job.state)}
						<div style="display: flex; flex-wrap: wrap; gap: 8px;">
							<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={() => onRetryJob(job!.id)}>重试任务（不重复推送）</button>
							<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => onVerifyDynamic(job!.dynamicId)}>复核双源状态</button>
						</div>
					{/if}
				</div>
				<footer class="ds-modal-foot" style="justify-content: space-between;">
					<div style="display: flex; gap: 8px; flex-wrap: wrap;">
						{#if target && job.state === "live"}
							<button type="button" class="ds-btn ds-btn-soft" onclick={() => onViewTarget(target)}>查看动态</button>
							{#if canShare && target.verifiedSnapshot}
								<button type="button" class="ds-btn ds-btn-outline" onclick={() => onCopyLink(target!.verifiedSnapshot!.publicUrl)}>复制链接</button>
								<button type="button" class="ds-btn ds-btn-outline" onclick={() => onOpenPoster(target)}>生成分享海报</button>
							{/if}
						{/if}
					</div>
					<button type="button" class="ds-btn ds-btn-primary" onclick={onContinueCompose}>继续写动态</button>
				</footer>

			{:else if kind === "poster" && target}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px; display: flex; align-items: center; gap: 8px;">
						<Icon name="sparkles" size={18} />分享海报（仅已核验公开版本）
					</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					{#if canShare && shareSnapshot}
						{#if hasUnpublishedChanges(target)}<div class="ds-banner ds-banner-amber">仅分享已核验旧版 r{shareSnapshot.rev}，不包含未发布修改。</div>{/if}
						<div class="ds-poster">
							<div style="display: flex; align-items: center; gap: 10px;">
								<span class="ds-pv-avatar">D</span>
								<div>
									<strong style="font-size: 15px;">Darcy</strong>
									<div style="font-size: 12px; color: #6b5a76;">{formatShortTime(shareSnapshot.displayTime)}{shareSnapshot.location ? ` · ${shareSnapshot.location}` : ""}</div>
								</div>
							</div>
							{#if shareSnapshot.content}
								<p style="font-size: 15px; line-height: 1.72; white-space: pre-wrap;">{shareSnapshot.content}</p>
							{/if}
							{#if shareSnapshot.media[0]}
								<img class="ds-poster-cover" src={shareSnapshot.media[0].previewUrl} alt={shareSnapshot.media[0].alt} />
							{/if}
							<div class="ds-poster-foot">
								<div>
									<strong style="display: block; color: #472e59;">DcElysion · 动态</strong>
									<span>{shareSnapshot.publicUrl}</span>
								</div>
								<span class="ds-qr-mock" aria-label="模拟二维码"></span>
							</div>
						</div>
						<canvas bind:this={posterCanvas} hidden></canvas>
						{#if posterNotice}<small>{posterNotice}</small>{/if}
					{:else}
						<div class="ds-banner ds-banner-amber">
							<Icon name="lock" size={17} />
							<div class="ds-banner-body">当前动态尚无已核验的公开版本，不可生成对外分享海报。</div>
						</div>
					{/if}
				</div>
				<footer class="ds-modal-foot">
					{#if canShare && shareSnapshot}
						<button type="button" class="ds-btn ds-btn-outline" onclick={() => onCopyLink(shareSnapshot.publicUrl)}>
							<Icon name="copy" size={15} />复制公开链接
						</button>
						<button type="button" class="ds-btn ds-btn-primary" onclick={downloadPosterPng}>
							<Icon name="download" size={15} />导出 PNG 海报
						</button>
					{:else}
						<button type="button" class="ds-btn ds-btn-primary" onclick={onClose}>关闭</button>
					{/if}
				</footer>

			{:else if kind === "article" && articleDraft}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px; display: flex; align-items: center; gap: 8px;">
						<Icon name="document" size={18} />整理为文章草稿（预览）
					</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					<p style="font-size: 13.5px; color: var(--body);">
						已合并 <strong>{articleDraft.sourceIds.length}</strong> 条动态为文章草稿骨架，后续可在阶段 2 直接写入文章草稿箱。
					</p>
					{#if articleDraft.includesPrivate}
						<div class="ds-banner ds-banner-amber">
							<Icon name="lock" size={16} />
							<div class="ds-banner-body">包含「仅自己可见」动态：请再次确认是否允许带入文章草稿，发布前仍需脱敏检查。</div>
						</div>
					{/if}
					<pre style="padding: 14px; border-radius: 12px; background: var(--hover); border: 1px solid var(--line); font-size: 12.5px; white-space: pre-wrap; max-height: 44dvh; overflow: auto;">{articleDraft.markdown}</pre>
				</div>
				<footer class="ds-modal-foot">
					<button type="button" class="ds-btn ds-btn-outline" onclick={() => onCopyLink(articleDraft.markdown)}>复制 Markdown</button>
					<button type="button" class="ds-btn ds-btn-primary" onclick={onClose}>完成预览</button>
				</footer>

			{:else if kind === "comments" && target}
				<header class="ds-modal-head">
					<h2 style="font-size: 17px; display: flex; align-items: center; gap: 8px;">
						<Icon name="comment" size={18} />Waline 评论关联 · {target.slug}
					</h2>
					<button type="button" class="ds-btn-icon" aria-label="关闭" onclick={onClose}><Icon name="close" size={18} /></button>
				</header>
				<div class="ds-modal-body">
					<small>关联路径：<code>/dynamic/{target.slug}/</code>（模拟数据 · 共 {target.commentCount} 条）</small>
					{#if target.commentCount > 0}
						<div class="ds-surface" style="padding: 12px 14px; box-shadow: none;">
							<strong>路过的小伙伴</strong> <small>· 2 小时前</small>
							<p style="margin-top: 6px; font-size: 13.5px;">这张光影拍得真不错，期待完整游记！</p>
						</div>
						{#if target.commentCount > 1}
							<div class="ds-surface" style="padding: 12px 14px; box-shadow: none;">
								<strong>林间风</strong> <small>· 昨天</small>
								<p style="margin-top: 6px; font-size: 13.5px;">原位接管 slug 后评论路径完全保持一致，很稳。</p>
							</div>
						{/if}
					{:else}
						<p class="ds-empty">暂无评论</p>
					{/if}
				</div>
				<footer class="ds-modal-foot">
					<button type="button" class="ds-btn ds-btn-primary" onclick={onClose}>关闭</button>
				</footer>
			{/if}
		</div>
	</div>
{/if}
