<script lang="ts">
import Icon from "./Icon.svelte";
import StudioPreviewPane from "./StudioPreviewPane.svelte";
import type {
	BilibiliCardSnapshot,
	DisplayTimeMode,
	PublishPlan,
	StudioComposerDraft,
	StudioDynamic,
	StudioMediaItem,
	Visibility,
} from "./studio-types";
import { findDuplicateGroups, getMediaLeaveStatus } from "./studio-media";
import {
	detectBilibiliInput,
	deviceSyncMeta,
	extractTopicsFromText,
	pushContentHistory,
	redoContentHistory,
	resolveDisplayTime,
	simulateFetchBilibili,
	undoContentHistory,
	validateComposerForPublish,
} from "./studio-state";

export let draft: StudioComposerDraft;
export let expanded = false;
export let allDynamics: StudioDynamic[] = [];
export let topicSuggestions: string[] = [];
export let globalDark = false;
export let mobileShell = false;

export let onDraftChange: (next: StudioComposerDraft) => void = () => {};
export let onExpand: () => void = () => {};
export let onOpenOrganizer: () => void = () => {};
export let onAddFiles: (files: FileList) => void = () => {};
export let onQuickFocusChange: (focused: boolean) => void = () => {};
export let onRetryMedia: (item: StudioMediaItem) => void = () => {};
export let onSaveDraft: () => void = () => {};
export let onPublish: (plan: PublishPlan) => void = () => {};
export let onCancelEdit: () => void = () => {};
export let onFetchBilibili: ((bvid: string) => Promise<BilibiliCardSnapshot>) | null = null;

const emojiGroups: { label: string; items: string[] }[] = [
	{
		label: "常用",
		items: ["✨", "🌿", "📷", "🎮", "☕", "🌙", "🎵", "🍜", "📝", "🎉", "🌸", "🔥", "🥲", "🙌", "❤️", "👍", "😂", "🥳"],
	},
	{
		label: "表情",
		items: ["😀", "😄", "😁", "🥹", "😅", "🤣", "😊", "😌", "😍", "🥰", "😋", "😎", "🤔", "🫡", "😮", "😳", "🥺", "😭", "😤", "😴", "🤯", "🫠", "🫶", "👏"],
	},
	{
		label: "生活",
		items: ["🍵", "🧋", "🍰", "🍣", "🍕", "🍔", "🍦", "🍺", "🏠", "🛋️", "💻", "📱", "🎧", "📚", "✏️", "🛍️", "✈️", "🚆"],
	},
	{
		label: "游戏/ACG",
		items: ["🕹️", "🎲", "🏆", "⚔️", "🛡️", "🪄", "🎯", "🧩", "🎬", "📺", "🎤", "🎸", "🎹", "🎨", "🌟", "💫", "⚡", "👑"],
	},
	{
		label: "自然/符号",
		items: ["☀️", "🌤️", "⛅", "🌧️", "❄️", "🌈", "🌊", "⛰️", "🌲", "🍀", "🌻", "🐱", "🐶", "🐾", "💡", "📌", "✅", "❗"],
	},
];

const displayTimeOptions: { value: DisplayTimeMode; label: string }[] = [
	{ value: "now", label: "当前时间（立即发布）" },
	{ value: "custom", label: "自定义显示时间" },
	{ value: "first_photo", label: "取第 1 张照片拍摄时间" },
	{ value: "earliest_photo", label: "取最早照片拍摄时间" },
	{ value: "scheduled", label: "定时发布（预约时间）" },
];

let emojiTab = 0;
let showEmoji = false;
let visMenuOpen = false;
let timeMenuOpen = false;
let visWrap: HTMLElement | undefined;
let timeWrap: HTMLElement | undefined;
let quickSection: HTMLElement | undefined;
let emojiWrap: HTMLElement | undefined;
let quickFocused = false;
let mobileTab: "edit" | "preview" = "edit";
let editBili = false;
let showBiliPanel = false;
let biliInput = "";
export let demoForceFail = false;
let refSearch = "";
let topicInput = "";
let filePicker: HTMLInputElement | undefined;
let quickTextarea: HTMLTextAreaElement | undefined;
let fullTextarea: HTMLTextAreaElement | undefined;
let dragFromIndex: number | null = null;
let dropOverIndex: number | null = null;
let fileDragDepth = 0;
let fileDropActive = false;

function isExternalFileDrag(event: DragEvent): boolean {
	if (dragFromIndex !== null) return false;
	const types = event.dataTransfer?.types;
	return Boolean(types && Array.from(types).includes("Files"));
}

function handleComposerDragEnter(event: DragEvent) {
	if (!isExternalFileDrag(event)) return;
	event.preventDefault();
	fileDragDepth += 1;
	fileDropActive = true;
}

function handleComposerDragOver(event: DragEvent) {
	if (!isExternalFileDrag(event)) return;
	event.preventDefault();
	if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
	fileDropActive = true;
}

function handleComposerDragLeave(event: DragEvent) {
	if (!isExternalFileDrag(event)) return;
	fileDragDepth = Math.max(0, fileDragDepth - 1);
	if (fileDragDepth === 0) fileDropActive = false;
}

function handleComposerDrop(event: DragEvent) {
	if (!isExternalFileDrag(event)) return;
	event.preventDefault();
	fileDragDepth = 0;
	fileDropActive = false;
	const files = event.dataTransfer?.files;
	if (files?.length) onAddFiles(files);
}

function handlePasteFiles(event: ClipboardEvent) {
	const files = event.clipboardData?.files;
	if (!files?.length) return;
	const hasImage = Array.from(files).some((f) => f.type.startsWith("image/"));
	if (hasImage) {
		event.preventDefault();
		onAddFiles(files);
	}
}

function startThumbDrag(idx: number, event: DragEvent) {
	dragFromIndex = idx;
	dropOverIndex = idx;
	if (event.dataTransfer) {
		event.dataTransfer.effectAllowed = "move";
		event.dataTransfer.setData("text/plain", String(idx));
	}
}

function overThumbDrag(idx: number, event: DragEvent) {
	if (dragFromIndex === null) return;
	event.preventDefault();
	event.stopPropagation();
	if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
	dropOverIndex = idx;
}

function dropThumbDrag(idx: number, event: DragEvent) {
	if (dragFromIndex === null) return;
	event.preventDefault();
	event.stopPropagation();
	const from = dragFromIndex;
	dragFromIndex = null;
	dropOverIndex = null;
	if (from === idx || from < 0 || idx < 0 || from >= draft.media.length || idx >= draft.media.length) return;
	const next = [...draft.media];
	const [moved] = next.splice(from, 1);
	next.splice(idx, 0, moved);
	patch({ media: next });
}

function endThumbDrag() {
	dragFromIndex = null;
	dropOverIndex = null;
}

function removeThumbInline(id: string) {
	patch({ media: draft.media.filter((m) => m.id !== id) });
}

function moveThumbBy(idx: number, delta: -1 | 1) {
	const to = idx + delta;
	if (to < 0 || to >= draft.media.length) return;
	const next = [...draft.media];
	const [moved] = next.splice(idx, 1);
	next.splice(to, 0, moved);
	patch({ media: next });
}

function handleThumbKeydown(idx: number, event: KeyboardEvent) {
	if (event.key === "ArrowLeft") {
		event.preventDefault();
		moveThumbBy(idx, -1);
	} else if (event.key === "ArrowRight") {
		event.preventDefault();
		moveThumbBy(idx, 1);
	}
}

function handleQuickTextareaKeydown(event: KeyboardEvent) {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		if (!hasAnyBlocker) onPublish(targetPlan);
	}
}

function handleFullTextareaKeydown(event: KeyboardEvent) {
	if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
		event.preventDefault();
		if (!hasAnyBlocker) onPublish(targetPlan);
	}
}

function handleMenuKeydown(event: KeyboardEvent) {
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	const menu = event.currentTarget as HTMLElement | null;
	if (!menu) return;
	const items = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
	if (!items.length) return;
	event.preventDefault();
	const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
	if (event.key === "Home") items[0].focus();
	else if (event.key === "End") items[items.length - 1].focus();
	else if (event.key === "ArrowDown") items[(currentIdx + 1 + items.length) % items.length].focus();
	else if (event.key === "ArrowUp") items[(currentIdx - 1 + items.length) % items.length].focus();
}

function handleComposerWindowClick(event: MouseEvent) {
	const target = event.target as Node | null;
	if (!target) return;
	if (visMenuOpen && visWrap && !visWrap.contains(target)) {
		visMenuOpen = false;
	}
	if (timeMenuOpen && timeWrap && !timeWrap.contains(target)) {
		timeMenuOpen = false;
	}
	if (showEmoji && emojiWrap && !emojiWrap.contains(target)) {
		const btn = (target as HTMLElement).closest?.('[aria-label="插入 Emoji"], .ds-emoji-toggle');
		if (!btn) showEmoji = false;
	}
	if (mobileShell && !expanded && quickFocused && !hasContent && !draft.editingId && quickSection && !quickSection.contains(target)) {
		quickFocused = false;
		onQuickFocusChange(false);
	}
}

function handleComposerWindowKey(event: KeyboardEvent) {
	if (event.key !== "Escape") return;
	if (visMenuOpen) {
		visMenuOpen = false;
		visWrap?.querySelector<HTMLButtonElement>("button")?.focus();
	} else if (timeMenuOpen) {
		timeMenuOpen = false;
		timeWrap?.querySelector<HTMLButtonElement>("button")?.focus();
	} else if (showEmoji) {
		showEmoji = false;
	}
}

$: leave = getMediaLeaveStatus(draft.media);
$: dupInfo = findDuplicateGroups(draft.media);
$: syncMeta = deviceSyncMeta(draft.deviceSync);
$: detectedBili = !draft.bilibili ? detectBilibiliInput(draft.content) : null;
$: effectiveDisplayTime = resolveDisplayTime(draft);
$: extractedTopics = extractTopicsFromText(draft.content);
$: mergedTopics = Array.from(new Set([...draft.topics, ...extractedTopics]));
$: availableRefOptions = allDynamics
	.filter((d) => d.id !== draft.editingId && d.managementState !== "trash")
	.filter((d) => !refSearch.trim() || `${d.content} ${d.slug} ${d.topics.join(" ")}`.toLowerCase().includes(refSearch.trim().toLowerCase()))
	.slice(0, 6);
$: validation = validateComposerForPublish(
	{ ...draft, topics: mergedTopics },
	draft.displayTimeMode === "scheduled" ? "scheduled" : "immediate",
);
$: hasAnyBlocker = !validation.ok;
$: visibleBlockers = validation.blockers.filter((issue) => issue.code !== "empty_content");
$: hasContent = Boolean(draft.content.trim() || draft.media.length || draft.bilibili);
$: targetPlan = (draft.displayTimeMode === "scheduled" ? "scheduled" : "immediate") as PublishPlan;

function patch(partial: Partial<StudioComposerDraft>) {
	onDraftChange({ ...draft, ...partial });
}

function handleTextInput(value: string) {
	onDraftChange(pushContentHistory(draft, value));
}

function insertText(snippet: string) {
	const el = expanded ? fullTextarea : quickTextarea;
	if (!el) {
		handleTextInput(draft.content + snippet);
		return;
	}
	const start = el.selectionStart ?? draft.content.length;
	const end = el.selectionEnd ?? start;
	const next = draft.content.slice(0, start) + snippet + draft.content.slice(end);
	handleTextInput(next);
	requestAnimationFrame(() => {
		el.focus();
		el.setSelectionRange(start + snippet.length, start + snippet.length);
	});
}

function addTopic(topic: string) {
	const clean = topic.trim().replace(/^#+/, "");
	if (!clean) return;
	if (!draft.topics.includes(clean)) {
		patch({ topics: [...draft.topics, clean] });
	}
	topicInput = "";
}

function removeTopic(topic: string) {
	patch({ topics: draft.topics.filter((t) => t !== topic) });
}

function toggleRef(id: string) {
	if (draft.refs.includes(id)) patch({ refs: draft.refs.filter((r) => r !== id) });
	else patch({ refs: [...draft.refs, id] });
}

async function fetchBili(raw?: string) {
	const detected = detectBilibiliInput(raw ?? (biliInput || draft.content));
	if (!detected) {
		patch({
			bilibili: {
				bvid: "MANUAL",
				url: biliInput.trim() || "https://www.bilibili.com/",
				title: "",
				author: "",
				cover: "",
				duration: "",
				fetchState: "failed",
				fetchError: "未识别到有效的 BV 号或 B 站视频链接，可手动填写卡片信息",
				manual: true,
			},
		});
		showBiliPanel = true;
		return;
	}
	const loadingCard: BilibiliCardSnapshot = {
		bvid: detected.bvid,
		url: detected.url,
		title: "",
		author: "",
		cover: "",
		duration: "",
		fetchState: "loading",
	};
	patch({ bilibili: loadingCard });
	showBiliPanel = true;
	const result = onFetchBilibili
		? await onFetchBilibili(detected.bvid)
		: await simulateFetchBilibili(detected.bvid, demoForceFail);
	patch({ bilibili: result });
}

function updateBiliField(field: keyof BilibiliCardSnapshot, value: string) {
	if (!draft.bilibili) return;
	patch({
		bilibili: {
			...draft.bilibili,
			[field]: value,
			manual: true,
		},
	});
}
</script>

<svelte:window onclick={handleComposerWindowClick} onkeydown={handleComposerWindowKey} />

<input
	bind:this={filePicker}
	type="file"
	accept="image/*"
	multiple
	hidden
	onchange={() => {
		if (filePicker?.files?.length) onAddFiles(filePicker.files);
		if (filePicker) filePicker.value = "";
	}}
/>

{#if !expanded}
	<!-- Collapsed Desktop / Mobile Quick Composer (Minimal) -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<section
		bind:this={quickSection}
		class="ds-surface ds-quick"
		class:compact={mobileShell && !quickFocused && !hasContent && !draft.editingId}
		class:drop-active={fileDropActive}
		aria-label="快捷发动态"
		ondragenter={handleComposerDragEnter}
		ondragover={handleComposerDragOver}
		ondragleave={handleComposerDragLeave}
		ondrop={handleComposerDrop}
	>
		{#if fileDropActive}
			<div class="ds-drop-overlay" aria-live="polite">
				<Icon name="image-plus" size={22} />
				<span>松开即可自动上传图片</span>
			</div>
		{/if}
		{#if draft.editingId || draft.hasLiveVerifiedBase || leave.blocking}
			<div class="ds-quick-top">
				<div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
					{#if draft.editingId}
						<small style="font-weight: 560; color: var(--body);">正在编辑动态</small>
					{/if}
					{#if draft.hasLiveVerifiedBase}
						<span class="ds-chip ds-chip-amber">基于已上线版本修改</span>
					{/if}
					{#if leave.blocking}
						<span class="ds-chip ds-chip-amber">{leave.statusLabel}</span>
					{/if}
				</div>
				{#if draft.editingId}
					<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={onCancelEdit}>取消编辑</button>
				{/if}
			</div>
		{/if}

		<textarea
			bind:this={quickTextarea}
			onfocus={() => { quickFocused = true; onQuickFocusChange(true); }}
			class="ds-quick-textarea"
			placeholder="写点此刻的想法…"
			value={draft.content}
			oninput={(e) => handleTextInput((e.currentTarget as HTMLTextAreaElement).value)}
			onkeydown={handleQuickTextareaKeydown}
			onpaste={handlePasteFiles}
		></textarea>

		{#if detectedBili}
			<div class="ds-banner ds-banner-blue" style="padding: 8px 11px; align-items: center;">
				<Icon name="video" size={16} />
				<div class="ds-banner-body">识别到 B 站视频 <strong>{detectedBili.bvid}</strong></div>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={() => void fetchBili(detectedBili!.url)}>生成视频卡片</button>
			</div>
		{/if}

		{#if draft.media.length > 0}
			<div class="ds-quick-thumbs" aria-label="已选图片，可直接拖拽调整顺序">
				{#each draft.media.slice(0, 12) as pic, idx (pic.id)}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<div
						class="ds-mini-thumb"
						class:dragging={dragFromIndex === idx}
						class:drop-over={dropOverIndex === idx && dragFromIndex !== null && dragFromIndex !== idx}
						tabindex="0"
						role="group"
						aria-label={`第 ${idx + 1} 张图片，按左右方向键或拖动调整顺序`}
						draggable={true}
						title={`${pic.fileName}（拖动或按 ←/→ 调整顺序）`}
						ondragstart={(e) => startThumbDrag(idx, e)}
						ondragover={(e) => overThumbDrag(idx, e)}
						ondrop={(e) => dropThumbDrag(idx, e)}
						ondragend={endThumbDrag}
						onkeydown={(e) => handleThumbKeydown(idx, e)}
					>
						<img src={pic.previewUrl} alt={pic.alt || pic.fileName} draggable={false} />
						<span class="ds-mini-thumb-num">{idx + 1}</span>
						<button
							type="button"
							class="ds-mini-thumb-del"
							aria-label={`移除第 ${idx + 1} 张图片`}
							onclick={(e) => { e.stopPropagation(); removeThumbInline(pic.id); }}
						>×</button>
						{#if mobileShell && draft.media.length > 1}
							<div class="ds-mini-thumb-nudge">
								<button type="button" aria-label="左移" disabled={idx === 0} onclick={(e) => { e.stopPropagation(); moveThumbBy(idx, -1); }}>‹</button>
								<button type="button" aria-label="右移" disabled={idx === draft.media.length - 1} onclick={(e) => { e.stopPropagation(); moveThumbBy(idx, 1); }}>›</button>
							</div>
						{/if}
						<span
							class="ds-mini-thumb-state"
							class:ok={pic.uploadState === "uploaded"}
							class:fail={pic.uploadState === "failed"}
						>
							<i style="width: {pic.uploadState === 'uploaded' ? 100 : pic.uploadState === 'failed' ? 100 : pic.uploadProgress}%"></i>
						</span>
					</div>
				{/each}
				{#if draft.media.length > 12}
					<button type="button" class="ds-mini-thumb" style="font-size: 12px; font-weight: 650; color: var(--primary);" onclick={onOpenOrganizer}>
						+{draft.media.length - 12}
					</button>
				{/if}
				{#if draft.media.length >= 4}
					<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={onOpenOrganizer}>整理 {draft.media.length} 张</button>
				{/if}
			</div>
		{/if}

		{#if showEmoji}
			<div class="ds-emoji-pop" bind:this={emojiWrap}>
				<div class="ds-emoji-tabs" role="tablist" aria-label="表情分类">
					{#each emojiGroups as group, gIdx}
						<button type="button" role="tab" aria-selected={emojiTab === gIdx} class:active={emojiTab === gIdx} onclick={() => (emojiTab = gIdx)}>{group.label}</button>
					{/each}
				</div>
				<div class="ds-emoji-grid">
					{#each emojiGroups[emojiTab].items as emoji}
						<button type="button" class="ds-emoji-btn" onclick={() => { insertText(emoji); showEmoji = false; }}>{emoji}</button>
					{/each}
				</div>
			</div>
		{/if}

		{#if dupInfo.groups.length > 0}
			<div class="ds-banner ds-banner-amber" style="padding: 7px 11px; font-size: 12.5px;">
				<Icon name="warning" size={15} />
				<span>检测到 {dupInfo.groups.length} 组重复图片（允许保留，可在整理模式核对）。</span>
			</div>
		{/if}

		{#if visibleBlockers.length}<div class="ds-banner ds-banner-red">{visibleBlockers[0].message}</div>{/if}
		<div class="ds-quick-bar">
			<div class="ds-quick-tools">
				<button type="button" class="ds-btn-icon" title="添加图片" aria-label="添加图片" onclick={() => filePicker?.click()}>
					<Icon name="pic" size={18} />
				</button>
				<button
					type="button"
					class="ds-btn-icon"
					class:active={showEmoji}
					aria-pressed={showEmoji}
					title="插入 Emoji"
					aria-label="插入 Emoji"
					onclick={() => (showEmoji = !showEmoji)}
				>
					<Icon name="sparkles" size={17} />
				</button>
				<button type="button" class="ds-btn-icon" title="插入 #话题" aria-label="插入话题" onclick={() => insertText("#")}>
					<Icon name="tag" size={17} />
				</button>

				<div class="ds-vis-wrap" bind:this={visWrap}>
					<button
						type="button"
						class="ds-vis-trigger"
						class:active={visMenuOpen}
						aria-label="可见性"
						aria-haspopup="menu"
						aria-expanded={visMenuOpen}
						onclick={() => (visMenuOpen = !visMenuOpen)}
					>
						<Icon name={draft.visibility === "public" ? "globe" : "lock"} size={14} />
						<span>{draft.visibility === "public" ? "公开" : "仅自己可见"}</span>
						<Icon name="down" size={14} />
					</button>
					{#if visMenuOpen}
						<div class="ds-vis-menu" role="menu" tabindex="-1" aria-label="选择可见性" onkeydown={handleMenuKeydown}>
							<button
								type="button"
								role="menuitemradio"
								aria-checked={draft.visibility === "public"}
								class:selected={draft.visibility === "public"}
								onclick={() => { patch({ visibility: "public" }); visMenuOpen = false; }}
							>
								<Icon name="globe" size={15} />
								<span>公开</span>
								{#if draft.visibility === "public"}<Icon name="check" size={14} />{/if}
							</button>
							<button
								type="button"
								role="menuitemradio"
								aria-checked={draft.visibility === "private"}
								class:selected={draft.visibility === "private"}
								onclick={() => { patch({ visibility: "private" }); visMenuOpen = false; }}
							>
								<Icon name="lock" size={15} />
								<span>仅自己可见</span>
								{#if draft.visibility === "private"}<Icon name="check" size={14} />{/if}
							</button>
						</div>
					{/if}
				</div>
			</div>

			<div class="ds-quick-submit">
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={onExpand}>
					{mobileShell ? "展开" : "展开编辑"}
				</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-primary" disabled={hasAnyBlocker} title={validation.blockers[0]?.message || "发布"} onclick={() => onPublish(targetPlan)}>
					发布
				</button>
			</div>
		</div>
	</section>
{:else}
	<!-- Expanded Full Two-Column Composer + Live Preview -->
	<div class="ds-composer-grid">
		{#if mobileShell}<div class="ds-seg ds-mobile-tabs"><button type="button" class:selected={mobileTab === "edit"} onclick={() => (mobileTab = "edit")}>编辑</button><button type="button" class:selected={mobileTab === "preview"} onclick={() => (mobileTab = "preview")}>预览</button></div>{/if}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<section
			class="ds-surface ds-editor-pane"
			class:ds-hidden={mobileShell && mobileTab === "preview"}
			class:drop-active={fileDropActive}
			aria-label="完整动态编辑器"
			ondragenter={handleComposerDragEnter}
			ondragover={handleComposerDragOver}
			ondragleave={handleComposerDragLeave}
			ondrop={handleComposerDrop}
		>
			{#if fileDropActive}
				<div class="ds-drop-overlay" aria-live="polite">
					<Icon name="image-plus" size={24} />
					<span>松开即可自动上传图片</span>
				</div>
			{/if}
			<div class="ds-editor-head">
				<div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
					<div class="ds-seg" role="group" aria-label="编辑模式">
						<button type="button" class:selected={draft.mode === "structured"} onclick={() => patch({ mode: "structured" })}>
							普通编辑
						</button>
						<button type="button" class:selected={draft.mode === "markdown"} onclick={() => patch({ mode: "markdown" })}>
							Markdown
						</button>
					</div>
					{#if draft.isLegacyMixed}
						<span class="ds-chip ds-chip-accent">图文混排历史动态 · 默认 Markdown</span>
					{/if}
					{#if draft.hasLiveVerifiedBase}
						<span class="ds-chip ds-chip-amber">已上线有未发布修改</span>
					{/if}
				</div>

				<div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
					{#if hasContent}<small>{draft.autosaving ? "正在保存…" : syncMeta.label}</small>{/if}
					{#if draft.lastSavedAt}
						<small>草稿已保存</small>
					{/if}
				</div>
			</div>

			{#if leave.blocking}
				<div class="ds-banner ds-banner-amber">
					<Icon name="cloud-alert" size={17} />
					<div class="ds-banner-body">
						<strong>{leave.statusLabel}</strong> · {leave.detail}
					</div>
				</div>

			{/if}

			<div class="ds-toolbar-strip">
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" disabled={!draft.undoStack.length} title="撤销" onclick={() => onDraftChange(undoContentHistory(draft))}>
					<Icon name="back" size={15} />撤销
				</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" disabled={!draft.redoStack.length} title="重做" onclick={() => onDraftChange(redoContentHistory(draft))}>
					<Icon name="right" size={15} />重做
				</button>
				<span class="sep" style="height: 18px;"></span>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost ds-emoji-toggle" class:active={showEmoji} aria-pressed={showEmoji} onclick={() => (showEmoji = !showEmoji)}>
					<Icon name="sparkles" size={15} />Emoji
				</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => insertText("#")}>
					<Icon name="tag" size={15} />#话题
				</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" class:active={showBiliPanel} aria-pressed={showBiliPanel} onclick={() => (showBiliPanel = !showBiliPanel)}>
					<Icon name="video" size={15} />B站视频
				</button>
				<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => filePicker?.click()}>
					<Icon name="image-plus" size={15} />加图
				</button>
				{#if draft.media.length >= 4}<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={onOpenOrganizer}>整理 {draft.media.length} 张</button>{/if}
			</div>

			{#if showEmoji}
				<div class="ds-emoji-pop" bind:this={emojiWrap}>
					<div class="ds-emoji-tabs" role="tablist" aria-label="表情分类">
						{#each emojiGroups as group, gIdx}
							<button type="button" role="tab" aria-selected={emojiTab === gIdx} class:active={emojiTab === gIdx} onclick={() => (emojiTab = gIdx)}>{group.label}</button>
						{/each}
					</div>
					<div class="ds-emoji-grid">
						{#each emojiGroups[emojiTab].items as emoji}
							<button type="button" class="ds-emoji-btn" onclick={() => insertText(emoji)}>{emoji}</button>
						{/each}
					</div>
				</div>
			{/if}

			<textarea
				bind:this={fullTextarea}
				class="ds-editor-textarea"
				class:markdown={draft.mode === "markdown"}
				placeholder={draft.mode === "markdown"
					? "直接编辑原始 Markdown（保持标点、表情与图片顺序原样，不做脆弱双向解析）…"
					: "写下这一刻想记录的话… 可直接粘贴 URL 或 BV 号，或拖入图片自动上传。"}
				value={draft.content}
				oninput={(e) => handleTextInput((e.currentTarget as HTMLTextAreaElement).value)}
				onkeydown={handleFullTextareaKeydown}
				onpaste={handlePasteFiles}
			></textarea>

			<!-- Bilibili auto-detect / card editor -->
			{#if detectedBili && !showBiliPanel}
				<div class="ds-banner ds-banner-blue" style="align-items: center;">
					<Icon name="video" size={16} />
					<div class="ds-banner-body">正文检测到 B 站视频 <strong>{detectedBili.bvid}</strong>，可一键生成卡片快照（失败可手填）。</div>
					<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={() => void fetchBili(detectedBili!.url)}>抓取卡片</button>
				</div>
			{/if}

			{#if showBiliPanel || draft.bilibili}
				<div class="ds-bili-box">
					<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
						<strong style="font-size: 13px; display: flex; align-items: center; gap: 6px;">
							<Icon name="video" size={15} />B 站视频卡片
						</strong>
						<div style="display: flex; align-items: center; gap: 8px; flex: none;">

							{#if draft.bilibili}
								<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => (editBili = !editBili)}>编辑</button>
								<button type="button" class="ds-btn ds-btn-sm ds-btn-ghost" onclick={() => { patch({ bilibili: null }); editBili = false; }}>移除</button>
							{/if}
						</div>
					</div>
					{#if !draft.bilibili || editBili || draft.bilibili.fetchState === "failed"}
					<div style="display: flex; gap: 8px; flex-wrap: wrap;">
						<input
							type="text"
							bind:value={biliInput}
							placeholder="粘贴 bilibili.com/video/BV... 或 BV 号"
							style="flex: 1; min-width: 190px; padding: 7px 10px; font-size: 13px;"
						/>
						<button type="button" class="ds-btn ds-btn-sm ds-btn-primary" onclick={() => void fetchBili()}>识别并抓取</button>
					</div>
					{:else}<strong>{draft.bilibili.title}</strong>{/if}
					{#if draft.bilibili?.fetchState === "loading"}
						<small>正在模拟抓取视频信息…</small>
					{:else if draft.bilibili?.fetchState === "failed"}
						<div class="ds-banner ds-banner-red" style="padding: 7px 10px; font-size: 12.5px;">
							<Icon name="alert" size={15} />
							<span>{draft.bilibili.fetchError || "抓取失败，请手动填写标题、UP 主与时长。"}</span>
						</div>
					{/if}
					{#if draft.bilibili && (editBili || draft.bilibili.fetchState === "failed")}
						<div class="ds-meta-grid" style="padding: 10px; background: var(--card);">
							<label class="ds-field">
								<span class="ds-field-label">视频标题</span>
								<input type="text" value={draft.bilibili.title} oninput={(e) => updateBiliField("title", (e.currentTarget as HTMLInputElement).value)} placeholder="手填视频标题" />
							</label>
							<label class="ds-field">
								<span class="ds-field-label">UP 主</span>
								<input type="text" value={draft.bilibili.author} oninput={(e) => updateBiliField("author", (e.currentTarget as HTMLInputElement).value)} placeholder="手填 UP 主" />
							</label>
							<label class="ds-field">
								<span class="ds-field-label">时长</span>
								<input type="text" value={draft.bilibili.duration} oninput={(e) => updateBiliField("duration", (e.currentTarget as HTMLInputElement).value)} placeholder="如 12:34" />
							</label>
							<label class="ds-field">
								<span class="ds-field-label">BV 号</span>
								<input type="text" value={draft.bilibili.bvid} oninput={(e) => updateBiliField("bvid", (e.currentTarget as HTMLInputElement).value)} />
							</label>
						</div>
					{/if}
				</div>
			{/if}

			<!-- Attached media strip -->
			{#if draft.media.length}<div class="ds-media-panel">
				<div class="ds-media-head">
					<strong style="font-size: 13.5px;">图片附件 ({draft.media.length})</strong>
					<div style="display: flex; gap: 6px; flex-wrap: wrap;">
						<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => filePicker?.click()}>添加图片</button>
						<button type="button" class="ds-btn ds-btn-sm ds-btn-soft" onclick={onOpenOrganizer}>
							<Icon name="layout-grid" size={14} />进入整理模式
						</button>
					</div>
				</div>

				{#if dupInfo.groups.length > 0}
					<div class="ds-banner ds-banner-amber" style="padding: 7px 10px; font-size: 12.5px;">
						<Icon name="warning" size={15} />
						<span>重复图提醒：第 {dupInfo.groups.map((g) => g.indices.join("、")).join("；第 ")} 张完全相同（可保留或进入整理模式处理）。</span>
					</div>
				{/if}

				{#if draft.media.length > 0}
					<div class="ds-quick-thumbs" aria-label="已选图片，可直接拖拽调整顺序">
						{#each draft.media as pic, idx (pic.id)}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<div
								class="ds-mini-thumb"
								class:dragging={dragFromIndex === idx}
								class:drop-over={dropOverIndex === idx && dragFromIndex !== null && dragFromIndex !== idx}
								tabindex="0"
								role="group"
								aria-label={`第 ${idx + 1} 张图片，按左右方向键或拖动调整顺序`}
								draggable={true}
								title={`${pic.fileName}（拖动或按 ←/→ 调整顺序）`}
								ondragstart={(e) => startThumbDrag(idx, e)}
								ondragover={(e) => overThumbDrag(idx, e)}
								ondrop={(e) => dropThumbDrag(idx, e)}
								ondragend={endThumbDrag}
								onkeydown={(e) => handleThumbKeydown(idx, e)}
							>
								<img src={pic.previewUrl} alt={pic.alt || pic.fileName} draggable={false} />
								<span class="ds-mini-thumb-num">{idx + 1}</span>
								<button
									type="button"
									class="ds-mini-thumb-del"
									aria-label={`移除第 ${idx + 1} 张图片`}
									onclick={(e) => { e.stopPropagation(); removeThumbInline(pic.id); }}
								>×</button>
								{#if mobileShell && draft.media.length > 1}
									<div class="ds-mini-thumb-nudge">
										<button type="button" aria-label="左移" disabled={idx === 0} onclick={(e) => { e.stopPropagation(); moveThumbBy(idx, -1); }}>‹</button>
										<button type="button" aria-label="右移" disabled={idx === draft.media.length - 1} onclick={(e) => { e.stopPropagation(); moveThumbBy(idx, 1); }}>›</button>
									</div>
								{/if}
								{#if pic.uploadState === "failed"}
									<button
										type="button"
										style="position:absolute;inset:0;background:rgba(160,20,20,0.68);color:#fff;font-size:10px;border-radius:0;"
										onclick={() => onRetryMedia(pic)}
									>重试</button>
								{/if}
								<span
									class="ds-mini-thumb-state"
									class:ok={pic.uploadState === "uploaded"}
									class:fail={pic.uploadState === "failed"}
								>
									<i style="width: {pic.uploadState === 'uploaded' ? 100 : pic.uploadState === 'failed' ? 100 : pic.uploadProgress}%"></i>
								</span>
							</div>
						{/each}
					</div>
				{:else}
					<small>选图后立即生成本地缩略图，不等待上传即可排序与写正文。</small>
				{/if}
			</div>{/if}

			<!-- Collapsible Structured Metadata Panel (Keeps Editor Airy) -->
			<details class="ds-meta-details" >
				<summary class="ds-meta-summary">
					<span style="display: inline-flex; align-items: center; gap: 6px; font-weight: 540;">
						<Icon name="settings-horizontal" size={15} />更多设置
					</span>
					<small>
						{draft.visibility === "public" ? "公开" : "仅自己可见"}
						{draft.pinned ? " · 置顶" : ""}
						{draft.location ? ` · ${draft.location}` : ""}
						{mergedTopics.length ? ` · ${mergedTopics.length} 话题` : ""}
					</small>
				</summary>
				<div class="ds-meta-grid">
				<div class="ds-field">
					<span class="ds-field-label"><Icon name="globe" size={13} />可见性</span>
					<div class="ds-seg ds-vis-seg" role="group" aria-label="可见性">
						<button type="button" class:selected={draft.visibility === "public"} onclick={() => patch({ visibility: "public" })}>
							<Icon name="globe" size={14} />公开
						</button>
						<button type="button" class:selected={draft.visibility === "private"} onclick={() => patch({ visibility: "private" })}>
							<Icon name="lock" size={14} />仅自己可见
						</button>
					</div>
				</div>

				<label class="ds-field">
					<span class="ds-field-label"><Icon name="bookmark" size={13} />位置与置顶</span>
					<div style="display: flex; gap: 6px; align-items: center;">
						<input
							type="text"
							placeholder="如：杭州 · 西湖"
							value={draft.location}
							oninput={(e) => patch({ location: (e.currentTarget as HTMLInputElement).value })}
						/>
						<label style="display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; font-size: 12.5px;">
							<input
								type="checkbox"
								checked={draft.pinned}
								onchange={(e) => patch({ pinned: (e.currentTarget as HTMLInputElement).checked })}
							/>置顶
						</label>
					</div>
				</label>

				<div class="ds-field">
					<span class="ds-field-label"><Icon name="time" size={13} />显示时间 / 发布计划</span>
					<div class="ds-vis-wrap ds-time-wrap" bind:this={timeWrap}>
						<button
							type="button"
							class="ds-vis-trigger ds-time-trigger"
							class:active={timeMenuOpen}
							aria-haspopup="menu"
							aria-expanded={timeMenuOpen}
							onclick={() => (timeMenuOpen = !timeMenuOpen)}
						>
							<span>{displayTimeOptions.find((o) => o.value === draft.displayTimeMode)?.label ?? "当前时间（立即发布）"}</span>
							<Icon name="down" size={14} />
						</button>
						{#if timeMenuOpen}
							<div class="ds-vis-menu ds-time-menu" role="menu" tabindex="-1" aria-label="选择显示时间或发布计划" onkeydown={handleMenuKeydown}>
								{#each displayTimeOptions as opt}
									<button
										type="button"
										role="menuitemradio"
										aria-checked={draft.displayTimeMode === opt.value}
										class:selected={draft.displayTimeMode === opt.value}
										onclick={() => { patch({ displayTimeMode: opt.value }); timeMenuOpen = false; }}
									>
										<span>{opt.label}</span>
										{#if draft.displayTimeMode === opt.value}<Icon name="check" size={14} />{/if}
									</button>
								{/each}
							</div>
						{/if}
					</div>
				</div>

				{#if draft.displayTimeMode === "custom"}
					<label class="ds-field">
						<span class="ds-field-label">自定义显示时间</span>
						<input
							type="datetime-local"
							value={draft.customDisplayTime.slice(0, 16)}
							oninput={(e) => {
								const v = (e.currentTarget as HTMLInputElement).value;
								patch({ customDisplayTime: v ? new Date(v).toISOString() : "" });
							}}
						/>
					</label>
				{:else if draft.displayTimeMode === "scheduled"}
					<label class="ds-field">
						<span class="ds-field-label"><Icon name="calendar" size={13} />定时发布时间</span>
						<input
							type="datetime-local"
							value={draft.scheduledAt.slice(0, 16)}
							oninput={(e) => {
								const v = (e.currentTarget as HTMLInputElement).value;
								patch({ scheduledAt: v ? new Date(v).toISOString() : "" });
							}}
						/>
					</label>
				{:else}
					<div class="ds-field">
						<span class="ds-field-label">当前解析显示时间</span>
						<small style="padding: 8px 0;">{effectiveDisplayTime ? effectiveDisplayTime.slice(0, 16).replace("T", " ") : "随发布生成"}</small>
					</div>
				{/if}

				<div class="ds-field full">
					<span class="ds-field-label"><Icon name="tag" size={13} />话题</span>
					<div style="display: flex; gap: 6px; flex-wrap: wrap;">
						<input
							type="text"
							bind:value={topicInput}
							placeholder="输入话题后回车添加"
							style="flex: 1; min-width: 150px;"
							onkeydown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									addTopic(topicInput);
								}
							}}
						/>
						<button type="button" class="ds-btn ds-btn-sm ds-btn-outline" onclick={() => addTopic(topicInput)}>添加</button>
					</div>
					<div class="ds-topic-chips" style="margin-top: 2px;">
						{#each mergedTopics as t}
							<button type="button" class="ds-topic-chip" onclick={() => removeTopic(t)}>#{t} ×</button>
						{/each}
						{#each topicSuggestions.filter((t) => !mergedTopics.includes(t)).slice(0, 6) as sug}
							<button type="button" class="ds-topic-chip suggest" onclick={() => addTopic(sug)}>+ {sug}</button>
						{/each}
					</div>
				</div>

				<div class="ds-field full">
					<span class="ds-field-label"><Icon name="link-2" size={13} />关联动态</span>
					<input
						type="text"
						bind:value={refSearch}
						placeholder="搜索正文、话题或 slug 以关联系列动态…"
					/>
					<div class="ds-topic-chips" style="margin-top: 4px;">
						{#each availableRefOptions as opt (opt.id)}
							{@const linked = draft.refs.includes(opt.id)}
							<button
								type="button"
								class="ds-chip ds-chip-{linked ? 'accent' : 'neutral'}"
								onclick={() => toggleRef(opt.id)}
							>
								{linked ? "✓ " : "+ "}{opt.content.slice(0, 18) || opt.slug}
							</button>
						{/each}
					</div>
				</div>
			</div>
			</details>

			{#if visibleBlockers.length > 0}
				<div class="ds-banner ds-banner-red">
					<Icon name="alert" size={16} />
					<div class="ds-banner-body">
						<strong>发布前需处理：</strong>
						{#each visibleBlockers as b}
							<div>· {b.message}</div>
						{/each}
					</div>
				</div>
			{/if}

			{#if validation.warnings.length > 0}
				<div class="ds-banner ds-banner-amber">
					<Icon name="warning" size={16} />
					<div class="ds-banner-body">
						{#each validation.warnings as w}
							<div>· {w.message}</div>
						{/each}
					</div>
				</div>
			{/if}

			<footer class="ds-composer-footer">
				<div style="display: flex; gap: 8px; flex-wrap: wrap;">
					<button type="button" class="ds-btn ds-btn-outline" onclick={onSaveDraft}>存为草稿</button>
					{#if draft.editingId}
						<button type="button" class="ds-btn ds-btn-ghost" onclick={onCancelEdit}>放弃本次编辑</button>
					{/if}
				</div>
				<button
					type="button"
					class="ds-btn ds-btn-primary"
					disabled={hasAnyBlocker}
					title={hasAnyBlocker ? validation.blockers[0]?.message : "一次点击进入发布队列"}
					onclick={() => onPublish(targetPlan)}
				>
					<Icon name={targetPlan === "scheduled" ? "calendar" : "send-plane"} size={15} />
					{targetPlan === "scheduled" ? "预约定时发布" : draft.hasLiveVerifiedBase ? "发布更新" : "立即发布"}
				</button>
			</footer>
		</section>

		<div class:ds-hidden={mobileShell && mobileTab === "edit"}><StudioPreviewPane
			content={draft.content}
			displayTime={effectiveDisplayTime}
			location={draft.location}
			pinned={draft.pinned}
			topics={mergedTopics}
			media={draft.media}
			bilibili={draft.bilibili}
			{globalDark}
		/></div>
	</div>
{/if}
