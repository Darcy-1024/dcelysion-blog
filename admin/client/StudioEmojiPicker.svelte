<script lang="ts">
import { onMount } from "svelte";
import Icon from "./Icon.svelte";
import {
	DEFAULT_FREQUENT_EMOJIS,
	loadRecentEmojis,
	recordRecentEmoji,
	searchStudioEmojis,
	STICKER_TABS,
	UNICODE_EMOJI_GROUPS,
	type PickerSelection,
} from "./studio-emojis";
import type { WalineEmojiItem } from "../../src/utils/waline-emoji";

export let onDismiss: () => void = () => {};
export let onSelect: (snippet: string) => void = () => {};
export let containerEl: HTMLElement | undefined = undefined;

type TabId = "frequent" | string;

let activeTab: TabId = "frequent";
let query = "";
let recentItems: PickerSelection[] = [];
let searchInput: HTMLInputElement | undefined;

onMount(() => {
	recentItems = loadRecentEmojis();
	const viewport = window.visualViewport;
	if (!viewport) return;
	const fit = () => {
		const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
		containerEl?.style.setProperty("--keyboard-inset", inset + "px");
		containerEl?.style.setProperty("--available-height", viewport.height + "px");
	};
	fit();
	if (window.matchMedia("(max-width: 850px)").matches) {
		containerEl?.closest(".ds-editor-pane, .ds-quick")?.querySelector("textarea")
			?.scrollIntoView({ block: "nearest" });
	}
	viewport.addEventListener("resize", fit);
	viewport.addEventListener("scroll", fit);
	return () => {
		viewport.removeEventListener("resize", fit);
		viewport.removeEventListener("scroll", fit);
	};
});

$: trimmedQuery = query.trim();
$: searchResult = trimmedQuery ? searchStudioEmojis(trimmedQuery) : null;
$: activeUnicodeGroup = UNICODE_EMOJI_GROUPS.find((g) => g.id === activeTab);
$: activeStickerTab = STICKER_TABS.find((t) => t.id === activeTab);

function pickUnicode(char: string) {
	recentItems = recordRecentEmoji(char);
	onSelect(char);
}

function pickWaline(item: WalineEmojiItem) {
	recentItems = recordRecentEmoji(item.code);
	onSelect(item.code);
}
</script>

<div class="ds-emoji-pop" bind:this={containerEl} role="region" aria-label="表情选择器">
	<div class="ds-emoji-head">
		<div class="ds-emoji-search">
			<Icon name="search" size={14} />
			<input
				bind:this={searchInput}
				type="text"
				bind:value={query}
				placeholder="搜索表情（支持中文 / 英文，如 狗头、猫、coffee）"
				aria-label="搜索表情"
			/>
			{#if query}
				<button
					type="button"
					class="ds-emoji-clear"
					aria-label="清空搜索"
					onclick={(e) => { e.stopPropagation(); query = ""; searchInput?.focus(); }}
				>×</button>
			{/if}
		</div>
		<button type="button" class="ds-emoji-dismiss" onclick={onDismiss} aria-label="收起表情">收起</button>
	</div>

	{#if !trimmedQuery}
		<div class="ds-emoji-tabs" role="tablist" aria-label="表情分类">
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === "frequent"}
				class:active={activeTab === "frequent"}
				onclick={() => (activeTab = "frequent")}
			>常用</button>
			{#each UNICODE_EMOJI_GROUPS as group (group.id)}
				<button
					type="button"
					role="tab"
					aria-selected={activeTab === group.id}
					class:active={activeTab === group.id}
					onclick={() => (activeTab = group.id)}
				>{group.label}</button>
			{/each}
			<span class="ds-emoji-tab-sep" aria-hidden="true"></span>
			{#each STICKER_TABS as tab (tab.id)}
				<button
					type="button"
					role="tab"
					class="ds-emoji-tab-pack"
					aria-selected={activeTab === tab.id}
					class:active={activeTab === tab.id}
					title={tab.name}
					onclick={() => (activeTab = tab.id)}
				>
					<img src={tab.iconUrl} alt="" referrerpolicy="no-referrer" loading="lazy" />
					<span>{tab.name}</span>
				</button>
			{/each}
		</div>
	{/if}

	<div class="ds-emoji-body">
		{#if searchResult}
			{#if searchResult.unicode.length === 0 && searchResult.waline.length === 0}
				<div class="ds-emoji-empty">未找到与「{trimmedQuery}」匹配的表情</div>
			{:else}
				{#if searchResult.waline.length > 0}
					<div class="ds-emoji-section-label">表情包（{searchResult.waline.length}）</div>
					<div class="ds-emoji-grid ds-emoji-grid-sticker">
						{#each searchResult.waline as sticker (sticker.key)}
							<button
								type="button"
								class="ds-emoji-btn ds-emoji-sticker-btn"
								title={`${sticker.label} (${sticker.code})`}
								aria-label={`${sticker.label}`}
								onclick={() => pickWaline(sticker)}
							>
								<img src={sticker.url} alt={sticker.label} referrerpolicy="no-referrer" loading="lazy" />
							</button>
						{/each}
					</div>
				{/if}
				{#if searchResult.unicode.length > 0}
					<div class="ds-emoji-section-label">Emoji（{searchResult.unicode.length}）</div>
					<div class="ds-emoji-grid">
						{#each searchResult.unicode as item (item.char)}
							<button
								type="button"
								class="ds-emoji-btn"
								title={item.label}
								aria-label={item.label}
								onclick={() => pickUnicode(item.char)}
							>{item.char}</button>
						{/each}
					</div>
				{/if}
			{/if}
		{:else if activeTab === "frequent"}
			{#if recentItems.length > 0}
				<div class="ds-emoji-section-label">最近使用</div>
				<div class="ds-emoji-grid ds-emoji-grid-mixed">
					{#each recentItems as item (item.value)}
						{#if item.kind === "waline"}
							<button
								type="button"
								class="ds-emoji-btn ds-emoji-sticker-btn"
								title={`${item.emoji.label} (${item.emoji.code})`}
								aria-label={item.emoji.label}
								onclick={() => pickWaline(item.emoji)}
							>
								<img src={item.emoji.url} alt={item.emoji.label} referrerpolicy="no-referrer" loading="lazy" />
							</button>
						{:else}
							<button
								type="button"
								class="ds-emoji-btn"
								title={item.label}
								aria-label={item.label}
								onclick={() => pickUnicode(item.value)}
							>{item.value}</button>
						{/if}
					{/each}
				</div>
			{/if}
			<div class="ds-emoji-section-label">{recentItems.length > 0 ? "常用推荐" : "常用 Emoji"}</div>
			<div class="ds-emoji-grid">
				{#each DEFAULT_FREQUENT_EMOJIS as item (item.char)}
					<button
						type="button"
						class="ds-emoji-btn"
						title={item.label}
						aria-label={item.label}
						onclick={() => pickUnicode(item.char)}
					>{item.char}</button>
				{/each}
			</div>
		{:else if activeUnicodeGroup}
			<div class="ds-emoji-grid">
				{#each activeUnicodeGroup.items as item (item.char)}
					<button
						type="button"
						class="ds-emoji-btn"
						title={item.label}
						aria-label={item.label}
						onclick={() => pickUnicode(item.char)}
					>{item.char}</button>
				{/each}
			</div>
		{:else if activeStickerTab}
			{#each activeStickerTab.sections as section (section.label)}
				{#if section.label}
					<div class="ds-emoji-section-label">{section.label}</div>
				{/if}
				<div class="ds-emoji-grid ds-emoji-grid-sticker">
					{#each section.items as sticker (sticker.key)}
						<button
							type="button"
							class="ds-emoji-btn ds-emoji-sticker-btn"
							title={`${sticker.label} (${sticker.code})`}
							aria-label={sticker.label}
							onclick={() => pickWaline(sticker)}
						>
							<img src={sticker.url} alt={sticker.label} referrerpolicy="no-referrer" loading="lazy" />
						</button>
					{/each}
				</div>
			{/each}
		{/if}
	</div>
</div>
