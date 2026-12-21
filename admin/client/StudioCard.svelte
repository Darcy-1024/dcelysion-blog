<script lang="ts">
import Icon from "./Icon.svelte";
import type { StudioDynamic } from "./studio-types";
import { splitWalineEmojiText } from "../../src/utils/waline-emoji";
import {
	formatShortTime,
	cardSignals,
	extractTopicsFromText,
	topicKey,
	isDynamicShareable,
} from "./studio-state";

export let item: StudioDynamic;
export let allDynamics: StudioDynamic[] = [];
export let batchMode = false;
export let selected = false;
export let onToggleSelect: (id: string) => void = () => {};
export let onView: (item: StudioDynamic) => void = () => {};
export let onEdit: (item: StudioDynamic) => void = () => {};
export let onShare: (item: StudioDynamic) => void = () => {};
export let onAction: (action: string, item: StudioDynamic) => void = () => {};

let menuOpen = false;
let menuWrap: HTMLElement | undefined;

$: signals = cardSignals(item);
$: shareable = isDynamicShareable(item);
$: visibleMedia = item.media.slice(0, 9);
$: extraMediaCount = Math.max(0, item.media.length - 9);
$: refItems = item.refs.map((id) => allDynamics.find((entry) => entry.id === id)).filter((entry): entry is StudioDynamic => Boolean(entry));
$: previewText = item.media.length > 0
	? item.content.trim()
		.replace(/!\[[^\]]*\]\(<[^>]+>\)/gi, "")
		.replace(/!\[[^\]]*\]\([^\s)]+\)/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
	: item.content.trim()
		.replace(/!\[[^\]]*\]\(<[^>]+>\)/gi, "[图片]")
		.replace(/!\[[^\]]*\]\([^\s)]+\)/gi, "[图片]");
$: previewParts = previewText ? splitWalineEmojiText(previewText) : [];
$: inlineTopics = new Set(extractTopicsFromText(item.content).map(topicKey));
$: extraTopics = item.topics.filter((topic) => !inlineTopics.has(topicKey(topic)));

function run(action: string) {
	menuOpen = false;
	onAction(action, item);
}

function handleWindowClick(event: MouseEvent) {
	if (!menuOpen || !menuWrap) return;
	if (event.target instanceof Node && !menuWrap.contains(event.target)) {
		menuOpen = false;
	}
}

function handleCardMenuKeydown(event: KeyboardEvent) {
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	const menu = event.currentTarget as HTMLElement | null;
	if (!menu) return;
	const items = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
	if (!items.length) return;
	event.preventDefault();
	const idx = items.indexOf(document.activeElement as HTMLButtonElement);
	if (event.key === "Home") items[0].focus();
	else if (event.key === "End") items[items.length - 1].focus();
	else if (event.key === "ArrowDown") items[(idx + 1 + items.length) % items.length].focus();
	else if (event.key === "ArrowUp") items[(idx - 1 + items.length) % items.length].focus();
}
</script>

<svelte:window onclick={handleWindowClick} onkeydown={(event) => { if (event.key === "Escape" && menuOpen) { menuOpen = false; menuWrap?.querySelector<HTMLButtonElement>("[aria-expanded]")?.focus(); } }} />

<article class="ds-surface ds-card" class:selected data-dynamic-id={item.id}>
	<div class="ds-card-head">
		<div class="ds-card-head-left">
			{#if batchMode}
				<input
					type="checkbox"
					class="ds-card-check"
					checked={selected}
					aria-label={`选择动态 ${item.slug}`}
					onchange={() => onToggleSelect(item.id)}
				/>
			{/if}
			<strong>{formatShortTime(item.displayTime)}</strong>
			{#if item.location}
				<span>· {item.location}</span>
			{/if}
			{#if item.pinned}
				<span class="ds-chip ds-chip-accent">置顶</span>
			{/if}
		</div>
		{#if signals.length}
			<div class="ds-card-badges" aria-label="动态状态">
				{#each signals as signal}
					<span class="ds-chip ds-chip-{signal.tone}">{signal.label}</span>
				{/each}
			</div>
		{/if}
	</div>

	{#if previewParts.length > 0}
		<p class="ds-card-text">
			{#each previewParts as part}
				{#if part.type === "emoji"}
					<img
						class="ds-card-emoji"
						src={part.emoji.url}
						alt={part.emoji.label}
						title={part.emoji.label}
						referrerpolicy="no-referrer"
						loading="lazy"
					/>
				{:else}
					{part.text}
				{/if}
			{/each}
		</p>
	{/if}

	{#if item.media.length > 0}
		<div
			class="ds-card-media-strip"
			data-count={visibleMedia.length}
			data-layout={visibleMedia.length === 1 ? "single" : "grid"}
		>
			{#each visibleMedia as pic, idx (pic.id)}
				<button
					type="button"
					class="ds-card-thumb"
					title={pic.alt || pic.fileName}
					aria-label={pic.alt || pic.fileName || `查看第 ${idx + 1} 张图片`}
					onclick={() => onView(item)}
				>
					<img src={pic.previewUrl} alt={pic.alt || pic.fileName} loading="lazy" />
					{#if idx === 8 && extraMediaCount > 0}
						<span class="ds-card-thumb-more">+{extraMediaCount}</span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}

	{#if item.bilibili}
		<div class="ds-banner ds-banner-soft" style="padding: 9px 12px; align-items: center;">
			<Icon name="video" size={16} />
			<div class="ds-banner-body" style="font-size: 13px;">
				<strong>{item.bilibili.title || item.bilibili.bvid}</strong>
				<small style="margin-left: 6px;">{item.bilibili.author || "Bilibili"}{item.bilibili.duration ? ` · ${item.bilibili.duration}` : ""}</small>
			</div>
			{#if item.bilibili.fetchState === "failed"}
				<span class="ds-chip ds-chip-red">待手填</span>
			{/if}
		</div>
	{/if}

	{#if extraTopics.length > 0 || refItems.length > 0}
		<div class="ds-card-tags-line">
			{#each extraTopics as topic}
				<span class="ds-card-tag">#{topic}</span>
			{/each}
			{#if refItems.length}
				<button
					type="button"
					class="ds-card-ref-pill"
					title={refItems.map((r) => r.content.slice(0, 36) || r.slug).join(" / ")}
					onclick={() => onView(refItems.length === 1 ? refItems[0] : item)}
				>
					<Icon name="link-2" size={13} />
					<span>{refItems.length === 1 ? "查看关联动态" : `关联 ${refItems.length} 条动态`}</span>
				</button>
			{/if}
		</div>
	{/if}

	{#if item.lastError}
		<div class="ds-banner ds-banner-red" style="padding: 8px 12px;">
			<Icon name="alert" size={15} />
			<div class="ds-banner-body">
				<span>{item.lastError}</span>
				<div class="ds-banner-actions">
					<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => run("retry")}>
						<Icon name="refresh-1" size={14} />重试发布
					</button>
					<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => run("jobs")}>查看回执</button>
				</div>
			</div>
		</div>
	{/if}


	<div class="ds-card-foot">
		<div class="ds-card-stats">
			{#if item.commentCount > 0}<span>{item.commentCount} 评论</span>{/if}

		</div>

		<div class="ds-card-actions" bind:this={menuWrap}>
			<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => onView(item)}>查看</button>
			<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => onEdit(item)}>编辑</button>
			<button
				type="button"
				class="ds-btn ds-btn-sm ds-btn-ghost"
				disabled={!shareable}
				title={shareable ? "仅分享已核验的公开版本" : "仅已核验公开的版本可对外分享，避免带出未发布修改或私密内容"}
				onclick={() => onShare(item)}
			>
				分享
			</button>
			<button
				type="button"
				class="ds-btn-icon"
				class:active={menuOpen}
				aria-label="更多操作"
				aria-expanded={menuOpen}
				onclick={() => (menuOpen = !menuOpen)}
			>
				<Icon name="more-3" size={17} />
			</button>

			{#if menuOpen}
				<div class="ds-more-menu" role="menu" tabindex="-1" onkeydown={handleCardMenuKeydown}>
					<button type="button" role="menuitem" disabled={!shareable} onclick={() => run("copyLink")}>
						<Icon name="copy" size={15} />复制公开链接
					</button>
					<button type="button" role="menuitem" onclick={() => run("pin")}>
						<Icon name="bookmark" size={15} />{item.pinned ? "取消置顶" : "置顶动态"}
					</button>
					<button type="button" role="menuitem" onclick={() => run("comments")}>
						<Icon name="comment" size={15} />查看 Waline 评论
					</button>
					<button type="button" role="menuitem" onclick={() => run("toArticle")}>
						<Icon name="document" size={15} />转为文章草稿
					</button>
					<button type="button" role="menuitem" onclick={() => run("revisions")}>
						<Icon name="history" size={15} />历史版本 ({item.revisions.length})
					</button>
					<button type="button" role="menuitem" onclick={() => run("toggleVisibility")}>
						<Icon name={item.visibility === "public" ? "lock" : "globe"} size={15} />
						{item.visibility === "public" ? "设为仅自己可见" : "设为公开"}
					</button>
					<hr class="ds-nav-hr" style="margin: 4px 6px;" />
					{#if item.managementState === "normal"}
						<button type="button" role="menuitem" onclick={() => run("archive")}>
							<Icon name="folder" size={15} />归档
						</button>
					{:else if item.managementState === "archived"}
						<button type="button" role="menuitem" onclick={() => run("restore")}>
							<Icon name="restore" size={15} />取消归档
						</button>
					{/if}
					{#if ["live", "partial_live", "pending_verify", "failed"].includes(item.publishState) && item.verifiedSnapshot}
						<button type="button" role="menuitem" class="danger" onclick={() => run("withdraw")}>
							<Icon name="cloud-off" size={15} />撤回上线版本
						</button>
					{/if}
					{#if item.managementState === "trash"}
						<button type="button" role="menuitem" onclick={() => run("restore")}>
							<Icon name="restore" size={15} />从回收站恢复
						</button>
						<button type="button" role="menuitem" class="danger" onclick={() => run("deleteForever")}>
							<Icon name="delete-2" size={15} />彻底删除
						</button>
					{:else}
						<button type="button" role="menuitem" class="danger" onclick={() => run("trash")}>
							<Icon name="delete-2" size={15} />移入回收站
						</button>
					{/if}
				</div>
			{/if}
		</div>
	</div>
</article>
