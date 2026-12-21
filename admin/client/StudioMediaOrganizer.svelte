<script lang="ts">
import Icon from "./Icon.svelte";
import type { StudioMediaItem } from "./studio-types";
import {
	findDuplicateGroups,
	getMediaLeaveStatus,
	invertSelection,
	moveMediaItem,
	moveSelectedMedia,
	naturalSortMedia,
	restoreInitialOrder,
	reverseMedia,
	sortMediaByExif,
	sortMediaBySelection,
	toggleSelectRange,
} from "./studio-media";

export let media: StudioMediaItem[] = [];
export let initialOrder: string[] = [];
export let canUndoSort = false;
export let lastSortLabel = "";
export let onClose: () => void = () => {};
export let onCommitOrder: (next: StudioMediaItem[], label: string) => void = () => {};
export let onUndoSort: () => void = () => {};
export let onAddFiles: (files: FileList) => void = () => {};
export let onRetryItem: (item: StudioMediaItem) => void = () => {};
export let onReplaceItem: (itemId: string, file?: File) => void = () => {};
export let onUpdateAlt: (itemId: string, alt: string) => void = () => {};
export let onRemoveItem: (itemId: string) => void = () => {};
export let onRemoveSelected: (ids: Set<string>) => void = () => {};

let selected = new Set<string>();
let sortOpen = false;
let sortTrigger: HTMLButtonElement;
let menuId = "";
let anchorId: string | null = null;
let targetPosition = "1";
let dragFromIndex: number | null = null;
let dropOverIndex: number | null = null;
let lightboxIndex: number | null = null;
let editingAltId: string | null = null;
let editingAltText = "";
let addInput: HTMLInputElement | undefined;
let replaceInput: HTMLInputElement | undefined;
let replaceTargetId: string | null = null;

$: dupInfo = findDuplicateGroups(media);
$: leave = getMediaLeaveStatus(media);
$: selectedCount = selected.size;
$: activeLightboxItem = lightboxIndex !== null ? media[lightboxIndex] ?? null : null;

function toggleCard(id: string, event: MouseEvent | Event) {
	const shift = event instanceof MouseEvent && event.shiftKey;
	if (shift && anchorId) {
		selected = toggleSelectRange(media, selected, anchorId, id);
	} else {
		const next = new Set(selected);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		selected = next;
		anchorId = id;
	}
}

function selectAll() {
	selected = new Set(media.map((m) => m.id));
}

function selectInvert() {
	selected = invertSelection(media, selected);
}

function clearSelection() {
	selected = new Set();
	anchorId = null;
}

function applySort(next: StudioMediaItem[], label: string) {
	onCommitOrder(next, label);
	sortOpen = false;
	sortTrigger?.focus();
}

function moveBatch(target: "start" | "end" | number) {
	if (!selected.size) return;
	applySort(
		moveSelectedMedia(media, selected, target),
		target === "start" ? "移到开头" : target === "end" ? "移到末尾" : `移到第 ${target} 位`,
	);
}

function onDragStart(index: number, event: DragEvent) {
	dragFromIndex = index;
	if (event.dataTransfer) {
		event.dataTransfer.effectAllowed = "move";
		event.dataTransfer.setData("text/plain", String(index));
	}
}

function onDropCard(toIndex: number) {
	if (dragFromIndex !== null && dragFromIndex !== toIndex) {
		applySort(moveMediaItem(media, dragFromIndex, toIndex), `拖拽 #${dragFromIndex + 1} → #${toIndex + 1}`);
	}
	dragFromIndex = null;
	dropOverIndex = null;
}

function beginAltEdit(item: StudioMediaItem) {
	editingAltId = item.id;
	editingAltText = item.alt;
}

function saveAltEdit() {
	if (editingAltId) {
		onUpdateAlt(editingAltId, editingAltText.trim());
		editingAltId = null;
	}
}

function triggerReplace(id: string) {
	replaceTargetId = id;
	replaceInput?.click();
}

function handleOrgWindowClick(event: MouseEvent) {
	const target = event.target as HTMLElement | null;
	if (!target) return;
	if (sortOpen && !sortTrigger?.contains(target) && !target.closest(".ds-org-sort-menu")) {
		sortOpen = false;
	}
	if (menuId && !target.closest(`#media-menu-${menuId}`) && !target.closest(".ds-org-item-menu")) {
		menuId = "";
	}
}

function handleLightboxKey(event: KeyboardEvent) {
	if (event.key === "Escape") {
		if (lightboxIndex !== null) lightboxIndex = null;
		else if (sortOpen) { sortOpen = false; sortTrigger?.focus(); }
		else if (menuId) { document.getElementById("media-menu-" + menuId)?.focus(); menuId = ""; }
		else onClose();
	}
	if (lightboxIndex === null) return;
	if (event.key === "ArrowLeft") lightboxIndex = (lightboxIndex - 1 + media.length) % media.length;
	if (event.key === "ArrowRight") lightboxIndex = (lightboxIndex + 1) % media.length;
}
</script>

<svelte:window onclick={handleOrgWindowClick} onkeydown={handleLightboxKey} />

<div class="ds-overlay" role="dialog" aria-modal="true" aria-label="独立图片整理模式">
	<div class="ds-organizer">
		<header class="ds-org-head">
			<div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
				<h2 style="font-size: 18px; display: flex; align-items: center; gap: 8px;">
					<Icon name="layout-grid" size={20} />图片整理模式
				</h2>
				<span class="ds-chip ds-chip-accent">{media.length} 张</span>
				<span class="ds-chip ds-chip-{leave.blocking ? 'amber' : 'green'}">
					<Icon name={leave.blocking ? "cloud-alert" : "cloud-check"} size={13} />
					{leave.statusLabel}
				</span>
			</div>
			<div style="display: flex; align-items: center; gap: 8px;">
				<button type="button" class="ds-btn ds-btn-primary" onclick={onClose}>完成整理</button>
			</div>
		</header>

		<div class="ds-org-tools">
			<div class="ds-org-row">
				<input
					bind:this={addInput}
					type="file"
					accept="image/*"
					multiple
					hidden
					onchange={() => {
						if (addInput?.files?.length) onAddFiles(addInput.files);
						if (addInput) addInput.value = "";
					}}
				/>
				<input
					bind:this={replaceInput}
					type="file"
					accept="image/*"
					hidden
					onchange={() => {
						if (replaceTargetId && replaceInput?.files?.[0]) {
							onReplaceItem(replaceTargetId, replaceInput.files[0]);
						}
						replaceTargetId = null;
						if (replaceInput) replaceInput.value = "";
					}}
				/>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={() => addInput?.click()}>
					<Icon name="image-plus" size={15} />添加图片
				</button>
				<div class="ds-filter-tools">
					<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" class:active={sortOpen} bind:this={sortTrigger} aria-expanded={sortOpen} onclick={() => (sortOpen = !sortOpen)}>排序 <Icon name="down" size={15} /></button>
					{#if sortOpen}
						<div class="ds-more-menu ds-org-sort-menu">
							<button type="button" onclick={() => applySort(naturalSortMedia(media), "自然排序")}>自然排序 (1,2,10)</button>
							<button type="button" onclick={() => applySort(sortMediaByExif(media), "按拍摄时间")}>拍摄时间</button>
							<button type="button" onclick={() => applySort(sortMediaBySelection(media), "按选择顺序")}>选择顺序</button>
							<button type="button" onclick={() => applySort(reverseMedia(media), "一键倒序")}>倒序</button>
							<button type="button" disabled={!initialOrder.length} onclick={() => applySort(restoreInitialOrder(media, initialOrder), "恢复初始顺序")}>恢复初始顺序</button>
						</div>
					{/if}
				</div>
				<button
					type="button"
					class="ds-btn ds-btn-sm ds-btn-ghost"
					disabled={!canUndoSort}
					title={lastSortLabel ? `撤销：${lastSortLabel}` : "暂无可撤销排序"}
					onclick={onUndoSort}
				>
					<Icon name="back" size={15} />撤销排序
				</button>

			</div>

			<div class="ds-org-row">
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={selectAll}>全选</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={selectInvert}>反选</button>
				{#if selectedCount > 0}
					<span class="ds-chip ds-chip-accent">已选 {selectedCount}</span>
					<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => moveBatch("start")}>移到开头</button>
					<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => moveBatch("end")}>移到末尾</button>
					<span style="display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px;">
						移到第
						<input
							class="ds-org-move-input"
							type="number"
							min="1"
							max={Math.max(1, media.length)}
							bind:value={targetPosition}
							aria-label="目标序号"
						/>
						位
						<button
							type="button"
							class="ds-btn ds-btn-sm ds-btn-soft"
							onclick={() => moveBatch(Math.max(1, Number.parseInt(targetPosition, 10) || 1))}
						>执行</button>
					</span>
					<button type="button" class="ds-btn ds-btn-sm ds-btn-danger" onclick={() => { onRemoveSelected(selected); clearSelection(); }}>
						删除所选
					</button>
					<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={clearSelection}>取消选择</button>
				{:else}
					<small>提示：点击卡片勾选，按住 Shift 点击可连续区间多选；可直接拖拽调整顺序（上传完成顺序不影响用户排序）。</small>
				{/if}
			</div>

			<small>隐私保护：公开图片剥离 GPS 元数据。</small>
			{#if dupInfo.groups.length > 0}
				<div class="ds-banner ds-banner-amber" style="padding: 8px 12px;">
					<Icon name="warning" size={16} />
					<div class="ds-banner-body">
						<strong>检测到 {dupInfo.groups.length} 组完全相同的重复图片：</strong>
						{#each dupInfo.groups as g, gi}
							<span>第 {g.indices.join("、")} 张{gi < dupInfo.groups.length - 1 ? "；" : ""}</span>
						{/each}
						<small style="margin-left: 6px; color: inherit;">（按文件摘要与大小查重，允许保留并分别填写描述）</small>
					</div>
				</div>
			{/if}
		</div>

		{#if media.length === 0}
			<div class="ds-empty" style="flex: 1;">
				<Icon name="photo-album" size={42} />
				<strong>还没有添加图片</strong>
				<p>支持一次选择 30+ 张本地图片，不等待上传即可排序与编辑。</p>
				<div style="display: flex; gap: 8px; flex-wrap: wrap;">
					<button type="button" class="ds-btn ds-btn-primary" onclick={() => addInput?.click()}>选择本地图片</button>
				</div>
			</div>
		{:else}
			<div class="ds-org-grid">
				{#each media as item, idx (item.id)}
					{@const isSelected = selected.has(item.id)}
					{@const isDup = dupInfo.duplicateIds.has(item.id)}
					<div
						class="ds-org-card"
						class:selected={isSelected}
						class:dup={isDup}
						class:fail={item.uploadState === "failed"}
						class:dragging={dragFromIndex === idx}
						class:drop-target={dropOverIndex === idx && dragFromIndex !== idx}
						draggable="true"
						role="group"
						aria-label={`第 ${idx + 1} 张 ${item.fileName}`}
						ondragstart={(e) => onDragStart(idx, e)}
						ondragover={(e) => { e.preventDefault(); dropOverIndex = idx; }}
						ondragleave={() => { if (dropOverIndex === idx) dropOverIndex = null; }}
						ondrop={(e) => { e.preventDefault(); onDropCard(idx); }}
						ondragend={() => { dragFromIndex = null; dropOverIndex = null; }}
					>
						<div class="ds-org-thumb">
							<img src={item.previewUrl} alt={item.alt || item.fileName} loading="lazy" />
							<span class="ds-org-index">#{String(idx + 1).padStart(2, "0")}</span>
							<input
								type="checkbox"
								class="ds-org-check"
								checked={isSelected}
								aria-label={`勾选第 ${idx + 1} 张`}
								onclick={(e) => toggleCard(item.id, e)}
							/>
							{#if item.uploadState !== "uploaded"}<span
								class="ds-org-state-badge"
								class:fail={item.uploadState === "failed"}
							>
								{#if item.uploadState === "uploading"}上传 {item.uploadProgress}%
								{:else if item.uploadState === "failed"}失败
								{:else}待上传{/if}
							</span>{/if}
							{#if isDup}
								<span class="ds-org-state-badge dup">重复</span>
							{/if}
						</div>

						<div class="ds-org-info">
							{#if item.uploadState === "uploading"}<div class="ds-org-progress"><i style="width: {item.uploadProgress}%"></i></div>{/if}
							{#if item.animatedUnsupported}
								<span class="ds-chip ds-chip-amber" style="height: 20px; font-size: 12px;">动图提示：需确认静态处理</span>
							{/if}
							{#if item.uploadError}
								<small style="color: var(--red); font-size: 12px;">{item.uploadError}</small>
							{/if}

							{#if editingAltId === item.id}
								<div style="display: flex; gap: 4px; margin-top: 2px;">
									<input
										type="text"
										bind:value={editingAltText}
										placeholder="图片描述 (alt)"
										style="padding: 4px 6px; font-size: 12px; border-radius: 6px;"
										onkeydown={(e) => { if (e.key === "Enter") saveAltEdit(); }}
									/>
									<button type="button" class="ds-btn ds-btn-sm ds-btn-primary" style="height: 26px; padding: 0 7px;" onclick={saveAltEdit}>存</button>
								</div>
							{/if}

							<div class="ds-org-actions">
								<button type="button" class="ds-btn-icon" title="全屏预览" aria-label="全屏预览" onclick={() => (lightboxIndex = idx)}><Icon name="fullscreen" size={18} /></button>
								{#if item.uploadState === "failed"}<button type="button" class="ds-btn ds-btn-sm ds-btn-danger" onclick={() => onRetryItem(item)}>重试</button>{/if}
								<div class="ds-filter-tools">
									<button type="button" id={"media-menu-" + item.id} class="ds-btn-icon" class:active={menuId === item.id} aria-label="图片操作" aria-expanded={menuId === item.id} onclick={() => (menuId = menuId === item.id ? "" : item.id)}><Icon name="more-3" size={18} /></button>
									{#if menuId === item.id}
										<div class="ds-more-menu ds-org-item-menu">
											<small>{item.fileName}</small><small>{item.exifTime ? "拍摄 " + item.exifTime.slice(0, 16).replace("T", " ") : "原序 #" + (item.selectedIndex + 1)}</small>
											<button type="button" onclick={() => { menuId = ""; beginAltEdit(item); }}>编辑描述</button>
											<button type="button" onclick={() => { menuId = ""; triggerReplace(item.id); }}>原位替换</button>
											<button type="button" class="danger" onclick={() => { menuId = ""; onRemoveItem(item.id); const next = new Set(selected); next.delete(item.id); selected = next; }}>移除</button>
										</div>
									{/if}
								</div>
							</div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>

{#if activeLightboxItem && lightboxIndex !== null}
	<div class="ds-lightbox" role="dialog" aria-modal="true" aria-label="全屏预览图片">
		<div class="ds-lightbox-head">
			<strong>#{String(lightboxIndex + 1).padStart(2, "0")} / {media.length} · {activeLightboxItem.fileName}</strong>
			<button type="button" class="ds-btn-icon" style="color: #fff;" aria-label="关闭全屏预览" onclick={() => (lightboxIndex = null)}>
				<Icon name="close" size={22} />
			</button>
		</div>
		<div class="ds-lightbox-stage">
			<button
				type="button"
				class="ds-lightbox-nav prev"
				aria-label="上一张"
				onclick={() => (lightboxIndex = (lightboxIndex! - 1 + media.length) % media.length)}
			>
				<Icon name="left" size={24} />
			</button>
			<img src={activeLightboxItem.previewUrl} alt={activeLightboxItem.alt || activeLightboxItem.fileName} />
			<button
				type="button"
				class="ds-lightbox-nav next"
				aria-label="下一张"
				onclick={() => (lightboxIndex = (lightboxIndex! + 1) % media.length)}
			>
				<Icon name="right" size={24} />
			</button>
		</div>
		<div class="ds-lightbox-foot">
			<span style="font-size: 13px; color: rgba(255,255,255,0.8);">
				{activeLightboxItem.width}×{activeLightboxItem.height}
			</span>
			<input
				type="text"
				value={activeLightboxItem.alt}
				placeholder="编辑描述 (alt)…"
				style="max-width: 340px; background: rgba(255,255,255,0.12); border-color: rgba(255,255,255,0.22); color: #fff;"
				oninput={(e) => onUpdateAlt(activeLightboxItem.id, (e.currentTarget as HTMLInputElement).value)}
			/>
		</div>
	</div>
{/if}
