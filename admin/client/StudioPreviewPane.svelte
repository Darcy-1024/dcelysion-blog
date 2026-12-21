<script lang="ts">
import Icon from "./Icon.svelte";
import { renderLivePreview } from "./live-preview.js";
import type { BilibiliCardSnapshot, StudioMediaItem } from "./studio-types";
import { formatShortTime } from "./studio-state";

export let content = "";
export let displayTime = "";
export let location = "";
export let pinned = false;
export let topics: string[] = [];
export let media: StudioMediaItem[] = [];
export let bilibili: BilibiliCardSnapshot | null = null;
export let author = "Darcy";
export let globalDark = false;
export let initialViewMode: "list" | "detail" = "list";
export let compactHeader = false;

let viewMode: "list" | "detail" = initialViewMode;
let viewport: "desktop" | "phone" = "desktop";
let previewDark = globalDark;
let userOverrodeTheme = false;

$: if (!userOverrodeTheme) previewDark = globalDark;

// Reuse live-preview.ts purely for body Markdown rendering & sanitization.
// Strip standalone image/bilibili directives when structured media/card state owns them
// so article-only placeholder cards do not pollute dynamic previews.
$: cleanMarkdownBody = content
	.replace(/^\s*::bilibili\{[^\n]*\}\s*$/gm, "")
	.trim();
$: rendered = renderLivePreview(cleanMarkdownBody);
$: listMedia = media.slice(0, 9);
$: gridExtra = Math.max(0, media.length - 9);
$: gridLayoutCount = Math.min(9, media.length);
$: displayLabel = displayTime ? formatShortTime(displayTime) : "刚刚";
</script>

<div class="ds-preview-pane">
	<div class="ds-preview-bar">
		<div class="ds-seg" role="group" aria-label="预览视图">
			<button type="button" class:selected={viewMode === "list"} onclick={() => (viewMode = "list")}>
				列表
			</button>
			<button type="button" class:selected={viewMode === "detail"} onclick={() => (viewMode = "detail")}>
				详情
			</button>
		</div>
		<div style="display: flex; align-items: center; gap: 4px;">
			{#if !compactHeader}
				<button
					type="button"
					class="ds-btn-icon"
					style="width: 32px; height: 32px; {viewport === 'desktop' ? 'background:var(--soft);color:var(--primary)' : ''}"
					aria-label="桌面宽度预览"
					title="桌面宽度预览"
					onclick={() => (viewport = "desktop")}
				>
					<Icon name="monitor" size={17} />
				</button>
				<button
					type="button"
					class="ds-btn-icon"
					style="width: 32px; height: 32px; {viewport === 'phone' ? 'background:var(--soft);color:var(--primary)' : ''}"
					aria-label="手机宽度预览"
					title="手机宽度预览"
					onclick={() => (viewport = "phone")}
				>
					<Icon name="cellphone" size={17} />
				</button>
			{/if}
			<button
				type="button"
				class="ds-btn-icon"
				style="width: 32px; height: 32px;"
				aria-label={previewDark ? "预览切到浅色" : "预览切到深色"}
				title={previewDark ? "预览切到浅色" : "预览切到深色"}
				onclick={() => {
					userOverrodeTheme = true;
					previewDark = !previewDark;
				}}
			>
				<Icon name={previewDark ? "sun" : "moon"} size={17} />
			</button>
		</div>
	</div>

	<div class="ds-preview-stage {previewDark ? 'p-dark' : 'p-light'}">
		<div class="ds-preview-frame" class:phone={viewport === "phone"}>
			<article class="ds-pv-card">
				<header class="ds-pv-header">
					<span class="ds-pv-avatar">{Array.from(author)[0] || "D"}</span>
					<div class="ds-pv-id">
						<strong>{author}</strong>
						<div class="ds-pv-meta">
							<span>{displayLabel}</span>
							{#if location}
								<span>· {location}</span>
							{/if}
						</div>
					</div>
					{#if pinned}
						<span class="ds-pv-pin">置顶</span>
					{/if}
				</header>

				<div class="ds-pv-content" class:detail={viewMode === "detail"}>
					{#if rendered.blocks.length > 0}
						{#each rendered.blocks as block (block.index)}
							<div class="lp-block">{@html block.html}</div>
						{/each}
					{:else if !media.length && !bilibili}
						<span style="color: var(--pv-meta); font-size: 13.5px;">正文预览会随输入实时更新…</span>
					{/if}
				</div>

				{#if media.length > 0}
					<div class="ds-pv-gallery" class:detail={viewMode === "detail"}>
						{#if viewMode === "list"}
							<div class="ds-pv-grid" data-count={gridLayoutCount}>
								{#each listMedia as pic, idx (pic.id)}
									<div class="ds-pv-tile" title={pic.alt || pic.fileName}>
										<img src={pic.previewUrl} alt={pic.alt || pic.fileName} />
										{#if idx === 8 && gridExtra > 0}
											<span class="ds-pv-more">+{gridExtra}</span>
										{/if}
									</div>
								{/each}
							</div>
						{:else}
							<div class="ds-pv-detail-list">
								{#each media as pic, idx (pic.id)}
									<figure class="ds-pv-detail-img">
										<img src={pic.previewUrl} alt={pic.alt || pic.fileName} />
										<figcaption>
											{idx + 1}/{media.length} · {pic.alt || pic.fileName}
											{#if pic.uploadState !== "uploaded"}
												<span>（预览中 · {pic.uploadState === "failed" ? "上传失败" : "待上传"}）</span>
											{/if}
										</figcaption>
									</figure>
								{/each}
							</div>
						{/if}
					</div>
				{/if}

				{#if bilibili && (bilibili.title || bilibili.bvid)}
					{#if viewMode === "list"}
						<div class="ds-pv-bili-card">
							<div class="ds-pv-bili-cover">
								{#if bilibili.cover}
									<img src={bilibili.cover} alt={bilibili.title || bilibili.bvid} />
								{/if}
								<span class="ds-pv-bili-badge">B站视频</span>
								<span class="ds-pv-bili-play"><Icon name="play" size={14} /></span>
								{#if bilibili.duration}
									<span class="ds-pv-bili-dur">{bilibili.duration}</span>
								{/if}
							</div>
							<div class="ds-pv-bili-info">
								<div class="ds-pv-bili-title">{bilibili.title || `BV 视频 ${bilibili.bvid}`}</div>
								{#if bilibili.desc}
									<div style="font-size: 11.5px; color: var(--pv-meta); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">
										{bilibili.desc}
									</div>
								{/if}
								<div class="ds-pv-bili-meta">
									<span>UP · {bilibili.author || "待填写"}</span>
									{#if bilibili.views}<span>播放 {bilibili.views}</span>{/if}
									{#if bilibili.danmaku}<span>弹幕 {bilibili.danmaku}</span>{/if}
								</div>
							</div>
						</div>
					{:else}
						<div class="ds-pv-bili-player" aria-label="B 站详情内嵌播放器预览">
							{#if bilibili.cover}
								<img src={bilibili.cover} alt={bilibili.title || bilibili.bvid} />
							{/if}
							<div class="ds-pv-player-overlay">
								<span class="ds-pv-player-btn"><Icon name="play" size={24} /></span>
								<strong style="font-size: 14px;">{bilibili.title || bilibili.bvid}</strong>
								<small style="color: rgba(255,255,255,0.78);">
									视频播放预览
								</small>
							</div>
						</div>
					{/if}
				{/if}

				{#if topics.length > 0}
					<div class="ds-pv-topics" class:detail={viewMode === "detail"}>
						{#each topics as topic}
							<span class="ds-pv-topic">#{topic}</span>
						{/each}
					</div>
				{/if}

				<div class="ds-pv-actions" class:detail={viewMode === "detail"}>
					<span>点赞</span>
					<span>评论</span>
					<span>分享</span>
				</div>
			</article>
		</div>
	</div>

</div>
