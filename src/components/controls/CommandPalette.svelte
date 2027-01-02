<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import { navigateToPage } from "@utils/navigation-utils";
import { onMount, tick } from "svelte";
import { cubicOut } from "svelte/easing";
import { fade, scale } from "svelte/transition";
import { DARK_MODE, LIGHT_MODE } from "@/constants/constants";
import type { SearchResult } from "@/global";
import { trackDeskSearch } from "@/utils/desk-events";
import { closeMobileMenu } from "@/utils/floating-panel-utils";
import { prefersReducedMotion } from "@/utils/glide-spring";
import {
	getPageState,
	onBeforeSwap,
	onContentReplace,
} from "@/utils/page-lifecycle";
import { searchPreview } from "@/utils/search-preview";
import { getStoredTheme, resolveTheme, setTheme } from "@/utils/setting-utils";
import { getSearchUrl } from "@/utils/url-utils";

export interface PaletteNavItem {
	id: string;
	label: string;
	href: string;
	keywords: string;
}

interface Props {
	navItems: PaletteNavItem[];
	musicEnabled: boolean;
	immersiveEnabled: boolean;
}

type PaletteEntry =
	| {
			kind: "search";
			id: string;
			label: string;
			url: string;
			excerptParts: Array<{ text: string; mark: boolean }>;
	  }
	| {
			kind: "search-more";
			id: string;
			label: string;
			url: string;
	  }
	| {
			kind: "nav";
			id: string;
			label: string;
			href: string;
			hint: string;
	  }
	| {
			kind: "action";
			id: string;
			label: string;
			hint?: string;
			run: () => void;
	  };

const { navItems, musicEnabled, immersiveEnabled }: Props = $props();

let open = $state(false);
let query = $state("");
let activeIndex = $state(0);
let isSearching = $state(false);
let searchFailed = $state(false);
let total = $state(0);
let focusOrigin: HTMLElement | null = null;
let searchResults = $state<SearchResult[]>([]);
let isPostPage = $state(false);
let isDark = $state(false);
let musicPlaying = $state(false);
let musicTrackTitle = $state("");

let inputEl = $state<HTMLInputElement | null>(null);
let listEl = $state<HTMLDivElement | null>(null);
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let searchRequestId = 0;
let suppressLeadingSlashUntil = 0;

function parseExcerpt(raw: string): Array<{ text: string; mark: boolean }> {
	if (!raw) return [];
	const parts: Array<{ text: string; mark: boolean }> = [];
	const pattern = /<mark>([\s\S]*?)<\/mark>/gi;
	let cursor = 0;
	let match: RegExpExecArray | null = pattern.exec(raw);
	const decodeText = (fragment: string) =>
		fragment
			.replace(/<[^>]+>/g, "")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&amp;/g, "&");
	while (match) {
		if (match.index > cursor) {
			const plain = decodeText(raw.slice(cursor, match.index));
			if (plain) parts.push({ text: plain, mark: false });
		}
		const marked = decodeText(match[1] ?? "");
		if (marked) parts.push({ text: marked, mark: true });
		cursor = match.index + match[0].length;
		match = pattern.exec(raw);
	}
	if (cursor < raw.length) {
		const tail = decodeText(raw.slice(cursor));
		if (tail) parts.push({ text: tail, mark: false });
	}
	return parts;
}

function isEditableTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		target.isContentEditable ||
		Boolean(target.closest("[contenteditable='true']"))
	);
}

function syncRuntimeState(): void {
	isPostPage = getPageState().pageKind === "post";
	isDark =
		typeof document !== "undefined"
			? document.documentElement.classList.contains("dark")
			: false;
	const musicState = window.__fireflyMusic?.getState?.();
	musicPlaying = Boolean(musicState?.isPlaying);
	musicTrackTitle = musicState?.track?.name ?? "";
}

function cancelPendingSearch(): void {
	clearTimeout(debounceTimer);
	searchRequestId += 1;
	isSearching = false;
	searchFailed = false;
	total = 0;
}

function closePalette(): void {
	if (!open) return;
	open = false;
	cancelPendingSearch();
	query = "";
	searchResults = [];
	activeIndex = 0;
}

function dismissPalette(): void {
	closePalette();
	if (focusOrigin?.isConnected) focusOrigin.focus({ preventScroll: true });
}

async function openPalette(fromSlashShortcut = false): Promise<void> {
	syncRuntimeState();
	if (!open) {
		const mobileMenu = document.getElementById("nav-menu-panel");
		const visibleModal = document.querySelector(
			'dialog:modal, [role="dialog"][aria-modal="true"]:not([inert], [inert] *, [aria-hidden="true"], #nav-menu-panel *)',
		);
		if (visibleModal) return;
		if (mobileMenu) closeMobileMenu(mobileMenu, true);
		focusOrigin =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
	}
	void window.__loadPagefind?.(true);
	query = "";
	searchResults = [];
	suppressLeadingSlashUntil = fromSlashShortcut ? performance.now() + 250 : 0;
	open = true;
	activeIndex = 0;
	await tick();
	requestAnimationFrame(() => {
		if (!open) return;
		if (fromSlashShortcut && inputEl && inputEl.value === "/") {
			inputEl.value = "";
			query = "";
		}
		inputEl?.focus();
		inputEl?.select();
	});
}

function handleQueryInput(event: Event): void {
	const input = event.currentTarget as HTMLInputElement | null;
	if (
		input &&
		suppressLeadingSlashUntil > 0 &&
		performance.now() <= suppressLeadingSlashUntil &&
		input.value === "/"
	) {
		suppressLeadingSlashUntil = 0;
		input.value = "";
		query = "";
		return;
	}
	suppressLeadingSlashUntil = 0;
}

function toggleThemeAction(): void {
	const current = resolveTheme(getStoredTheme());
	const next = current === DARK_MODE ? LIGHT_MODE : DARK_MODE;
	setTheme(next);
	closePalette();
}

function toggleImmersiveAction(): void {
	const win = window as Window & { toggleImmersiveReading?: () => void };
	closePalette();
	win.toggleImmersiveReading?.();
}

function toggleMusicAction(): void {
	window.__fireflyMusic?.togglePlay?.();
	closePalette();
}

function nextTrackAction(): void {
	window.__fireflyMusic?.playNext?.();
	closePalette();
}

function scrollTopAction(): void {
	closePalette();
	window.scrollTo({ top: 0, behavior: "smooth" });
}

const normalizedQuery = $derived(query.trim().toLowerCase());

const matchedNavEntries = $derived.by<PaletteEntry[]>(() => {
	const items = normalizedQuery
		? navItems.filter(
				(item) =>
					item.label.toLowerCase().includes(normalizedQuery) ||
					item.keywords.toLowerCase().includes(normalizedQuery) ||
					item.href.toLowerCase().includes(normalizedQuery),
			)
		: navItems;
	return items.map((item) => ({
		kind: "nav",
		id: `nav:${item.id}`,
		label: item.label,
		href: item.href,
		hint: item.href,
	}));
});

const matchedActionEntries = $derived.by<PaletteEntry[]>(() => {
	const list: Array<{
		id: string;
		label: string;
		hint?: string;
		keywords: string;
		run: () => void;
	}> = [
		{
			id: "action:theme",
			label: i18n(I18nKey.commandPaletteToggleTheme),
			hint: isDark ? i18n(I18nKey.lightMode) : i18n(I18nKey.darkMode),
			keywords: "theme dark light mode 主题 深色 浅色 暗黑 夜间",
			run: toggleThemeAction,
		},
	];

	if (immersiveEnabled && isPostPage) {
		list.push({
			id: "action:immersive",
			label: i18n(I18nKey.commandPaletteToggleImmersive),
			keywords: "immersive reading focus 沉浸 阅读 专注",
			run: toggleImmersiveAction,
		});
	}

	if (musicEnabled) {
		list.push(
			{
				id: "action:music-toggle",
				label: i18n(I18nKey.commandPaletteMusicToggle),
				hint: musicTrackTitle
					? `${musicPlaying ? "▶ " : ""}${musicTrackTitle}`
					: undefined,
				keywords: "music play pause bgm audio 音乐 播放 暂停 歌",
				run: toggleMusicAction,
			},
			{
				id: "action:music-next",
				label: i18n(I18nKey.commandPaletteMusicNext),
				keywords: "music next track skip 下一首 切歌 音乐",
				run: nextTrackAction,
			},
		);
	}

	list.push({
		id: "action:scroll-top",
		label: i18n(I18nKey.commandPaletteScrollTop),
		keywords: "top scroll up 顶部 回到顶部 返回顶部",
		run: scrollTopAction,
	});

	const filtered = normalizedQuery
		? list.filter(
				(item) =>
					item.label.toLowerCase().includes(normalizedQuery) ||
					item.keywords.toLowerCase().includes(normalizedQuery),
			)
		: list;

	return filtered.map((item) => ({
		kind: "action",
		id: item.id,
		label: item.label,
		hint: item.hint,
		run: item.run,
	}));
});

const searchEntries = $derived.by<PaletteEntry[]>(() => {
	if (!normalizedQuery) return [];
	const items: PaletteEntry[] = searchResults.map((item, idx) => ({
		kind: "search",
		id: `search:${idx}:${item.url}`,
		label: item.meta?.title || item.url,
		url: item.url,
		excerptParts: parseExcerpt(item.excerpt || ""),
	}));
	if (total > searchResults.length) {
		items.push({
			kind: "search-more",
			id: "search:more",
			label: i18n(I18nKey.searchViewMore).replace(
				"{count}",
				String(total - searchResults.length),
			),
			url: getSearchUrl(query.trim()),
		});
	}
	return items;
});

const allEntries = $derived<PaletteEntry[]>([
	...searchEntries,
	...matchedNavEntries,
	...matchedActionEntries,
]);

function runEntry(entry: PaletteEntry): void {
	if (entry.kind === "search" || entry.kind === "search-more") {
		const target = entry.url;
		closePalette();
		navigateToPage(target);
		return;
	}
	if (entry.kind === "nav") {
		const target = entry.href;
		closePalette();
		navigateToPage(target);
		return;
	}
	entry.run();
}

function scrollActiveIntoView(): void {
	const items = listEl?.querySelectorAll<HTMLElement>("[data-palette-item]");
	items?.[activeIndex]?.scrollIntoView({ block: "nearest" });
}

function handleInputKeydown(event: KeyboardEvent): void {
	if (event.isComposing || event.keyCode === 229) return;

	if (event.key === "Escape") {
		event.preventDefault();
		dismissPalette();
		return;
	}

	if (event.key === "ArrowDown") {
		if (allEntries.length === 0) return;
		event.preventDefault();
		activeIndex = activeIndex < allEntries.length - 1 ? activeIndex + 1 : 0;
		scrollActiveIntoView();
		return;
	}

	if (event.key === "ArrowUp") {
		if (allEntries.length === 0) return;
		event.preventDefault();
		activeIndex = activeIndex > 0 ? activeIndex - 1 : allEntries.length - 1;
		scrollActiveIntoView();
		return;
	}

	if (event.key === "Enter") {
		event.preventDefault();
		const selected = allEntries[activeIndex];
		if (selected) {
			runEntry(selected);
		} else if (searchFailed) {
			retrySearch();
		} else if (query.trim()) {
			const target = getSearchUrl(query.trim());
			closePalette();
			navigateToPage(target);
		}
	}
}

function scheduleSearch(q: string) {
	cancelPendingSearch();
	searchResults = [];
	activeIndex = 0;
	if (!open || !q || import.meta.env.DEV) return;

	const reqId = searchRequestId;
	const isCurrent = () => reqId === searchRequestId;
	isSearching = true;
	debounceTimer = setTimeout(async () => {
		try {
			const preview = await searchPreview(q, isCurrent);
			if (!preview || !isCurrent()) return;
			trackDeskSearch(q, preview.total === 0);
			searchResults = preview.items;
			total = preview.total;
			activeIndex = 0;
		} catch (error) {
			if (!isCurrent()) return;
			console.error("[CommandPalette] Search failed:", error);
			searchFailed = true;
		} finally {
			if (isCurrent()) isSearching = false;
		}
	}, 200);
}

function retrySearch() {
	void window.__loadPagefind?.(true);
	scheduleSearch(query.trim());
	inputEl?.focus();
}

$effect(() => scheduleSearch(query.trim()));

$effect(() => {
	if (activeIndex >= allEntries.length) {
		activeIndex = Math.max(0, allEntries.length - 1);
	}
});

onMount(() => {
	syncRuntimeState();

	const handleGlobalKeydown = (event: KeyboardEvent): void => {
		if (event.isComposing || event.keyCode === 229) return;

		if ((event.ctrlKey || event.metaKey) && !event.altKey) {
			if (event.key.toLowerCase() === "k") {
				event.preventDefault();
				if (open) dismissPalette();
				else void openPalette();
				return;
			}
		}

		if (
			event.key === "/" &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			!open &&
			!isEditableTarget(event.target) &&
			!document.querySelector(".fancybox__container")
		) {
			event.preventDefault();
			event.stopPropagation();
			void openPalette(true);
			return;
		}

		if (event.key === "Escape" && open) {
			event.preventDefault();
			event.stopPropagation();
			dismissPalette();
		}
	};

	const handleCustomOpen = () => {
		void openPalette();
	};

	window.addEventListener("keydown", handleGlobalKeydown, true);
	window.addEventListener("dc:open-command-palette", handleCustomOpen);
	window.addEventListener("theme-change", syncRuntimeState);
	onBeforeSwap("command-palette-close", closePalette);
	onContentReplace("command-palette-sync", syncRuntimeState);

	return () => {
		window.removeEventListener("keydown", handleGlobalKeydown, true);
		window.removeEventListener("dc:open-command-palette", handleCustomOpen);
		window.removeEventListener("theme-change", syncRuntimeState);
		cancelPendingSearch();
	};
});

function entryGlobalIndex(entry: PaletteEntry): number {
	return allEntries.findIndex((item) => item.id === entry.id);
}
</script>

{#if open}
	<div
		class="cp-backdrop"
		role="presentation"
		transition:fade={{ duration: prefersReducedMotion() ? 0 : 150 }}
		onclick={(e) => {
			if (e.target === e.currentTarget) dismissPalette();
		}}
	>
		<div
			class="cp-dialog"
			role="dialog"
			aria-modal="true"
			aria-label={i18n(I18nKey.commandPaletteTitle)}
			in:scale={{
				duration: prefersReducedMotion() ? 0 : 190,
				start: 0.96,
				opacity: 0,
				easing: cubicOut,
			}}
			out:scale={{
				duration: prefersReducedMotion() ? 0 : 130,
				start: 0.97,
				opacity: 0,
				easing: cubicOut,
			}}
		>
			<div class="cp-header">
				<svg
					class="cp-search-icon"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<circle cx="11" cy="11" r="7" />
					<path d="m20 20-3.5-3.5" />
				</svg>
				<input
					bind:this={inputEl}
					bind:value={query}
					type="search"
					class="cp-input"
					role="combobox"
					aria-label={i18n(I18nKey.commandPalettePlaceholder)}
					aria-expanded="true"
					aria-controls="cp-results"
					aria-activedescendant={allEntries[activeIndex] ? `cp-item-${activeIndex}` : undefined}
					placeholder={i18n(I18nKey.commandPalettePlaceholder)}
					autocomplete="off"
					spellcheck="false"
					oninput={handleQueryInput}
					onkeydown={handleInputKeydown}
				/>
				<button
					type="button"
					class="cp-close-btn"
					aria-label={i18n(I18nKey.commandPaletteHintClose)}
					onclick={dismissPalette}
				>
					Esc
				</button>
			</div>

			{#if isSearching}
				<div role="status" class="cp-status">{i18n(I18nKey.searchLoading)}</div>
			{:else if searchFailed}
				<div role="status" class="cp-status">
					{i18n(I18nKey.searchUnavailable)}
					<button type="button" class="text-(--primary) underline" onclick={retrySearch}>{i18n(I18nKey.searchRetry)}</button>
				</div>
			{/if}
			<div id="cp-results" class="cp-body" bind:this={listEl} role="listbox" aria-label={i18n(I18nKey.commandPaletteTitle)}>

				{#if searchEntries.length > 0}
					<div class="cp-group-label">{i18n(I18nKey.commandPaletteGroupSearch)}</div>
					{#each searchEntries as entry (entry.id)}
						{@const idx = entryGlobalIndex(entry)}
						<button
							type="button"
							role="option"
							aria-selected={idx === activeIndex}
							id={`cp-item-${idx}`}
							data-palette-item
							class="cp-item"
							class:cp-item-active={idx === activeIndex}
							onmouseenter={() => (activeIndex = idx)}
							onclick={() => runEntry(entry)}
						>
							<div class="cp-item-main">
								<span class="cp-item-title">{entry.label}</span>
								{#if entry.kind === "search" && entry.excerptParts.length > 0}
									<span class="cp-item-excerpt">
										{#each entry.excerptParts as part}
											{#if part.mark}
												<mark class="cp-mark">{part.text}</mark>
											{:else}
												{part.text}
											{/if}
										{/each}
									</span>
								{/if}
							</div>
							<span class="cp-item-arrow" aria-hidden="true">↵</span>
						</button>
					{/each}
				{/if}

				{#if matchedNavEntries.length > 0}
					<div class="cp-group-label">{i18n(I18nKey.commandPaletteGroupNavigation)}</div>
					{#each matchedNavEntries as entry (entry.id)}
						{@const idx = entryGlobalIndex(entry)}
						<button
							type="button"
							role="option"
							aria-selected={idx === activeIndex}
							id={`cp-item-${idx}`}
							data-palette-item
							class="cp-item"
							class:cp-item-active={idx === activeIndex}
							onmouseenter={() => (activeIndex = idx)}
							onclick={() => runEntry(entry)}
						>
							<span class="cp-item-title">{entry.label}</span>
							{#if entry.kind === "nav"}
								<span class="cp-item-hint">{entry.hint}</span>
							{/if}
						</button>
					{/each}
				{/if}

				{#if matchedActionEntries.length > 0}
					<div class="cp-group-label">{i18n(I18nKey.commandPaletteGroupActions)}</div>
					{#each matchedActionEntries as entry (entry.id)}
						{@const idx = entryGlobalIndex(entry)}
						<button
							type="button"
							role="option"
							aria-selected={idx === activeIndex}
							id={`cp-item-${idx}`}
							data-palette-item
							class="cp-item"
							class:cp-item-active={idx === activeIndex}
							onmouseenter={() => (activeIndex = idx)}
							onclick={() => runEntry(entry)}
						>
							<span class="cp-item-title">{entry.label}</span>
							{#if entry.kind === "action" && entry.hint}
								<span class="cp-item-hint">{entry.hint}</span>
							{/if}
						</button>
					{/each}
				{/if}

				{#if !isSearching && !searchFailed && allEntries.length === 0}
					<div class="cp-status">{i18n(I18nKey.commandPaletteEmpty)}</div>
				{/if}
			</div>

			<div class="cp-footer">
				<span class="cp-kbd-group">
					<kbd class="cp-kbd">↑</kbd><kbd class="cp-kbd">↓</kbd>
					<span>{i18n(I18nKey.commandPaletteHintNavigate)}</span>
				</span>
				<span class="cp-kbd-group">
					<kbd class="cp-kbd">↵</kbd>
					<span>{i18n(I18nKey.commandPaletteHintOpen)}</span>
				</span>
				<span class="cp-kbd-group">
					<kbd class="cp-kbd">Esc</kbd>
					<span>{i18n(I18nKey.commandPaletteHintClose)}</span>
				</span>
			</div>
		</div>
	</div>
{/if}

<style>
	.cp-backdrop {
		position: fixed;
		inset: 0;
		z-index: var(--z-modal);
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding: min(14vh, 6.5rem) 1rem 1.5rem;
		background: color-mix(in oklab, black 46%, transparent);
		backdrop-filter: blur(6px);
	}

	.cp-dialog {
		width: 100%;
		max-width: 38rem;
		max-height: min(74vh, 36rem);
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border-radius: var(--radius-large, 1rem);
		background: color-mix(in oklab, var(--surface-elevated, var(--card-bg)) 94%, transparent);
		backdrop-filter: blur(20px);
		border: 1px solid var(--outline-variant, var(--line-divider));
		box-shadow: 0 24px 60px color-mix(in oklab, black 34%, transparent);
		color: var(--on-surface);
	}

	.cp-header {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.85rem 1rem;
		border-bottom: 1px solid var(--outline-variant, var(--line-divider));
	}

	.cp-search-icon {
		width: 1.2rem;
		height: 1.2rem;
		flex-shrink: 0;
		color: var(--primary);
		opacity: 0.9;
	}

	.cp-input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		font-size: 0.98rem;
		color: var(--on-surface);
		outline: none;
	}

	.cp-input::placeholder {
		color: var(--on-surface-muted);
		opacity: 0.82;
	}

	.cp-close-btn {
		flex-shrink: 0;
		padding: 0.2rem 0.48rem;
		border-radius: 0.45rem;
		border: 1px solid var(--outline, var(--line-divider));
		background: transparent;
		color: var(--on-surface-muted);
		font-size: 0.74rem;
		font-family: var(--font-code, ui-monospace, monospace);
		cursor: pointer;
		transition:
			color var(--duration-normal) var(--ease-standard),
			border-color var(--duration-normal) var(--ease-standard),
			transform var(--duration-fast) var(--ease-snappy);
	}

	.cp-close-btn:hover {
		color: var(--on-surface);
		border-color: var(--primary);
	}

	.cp-close-btn:active {
		transform: scale(var(--press-scale-sm));
	}

	.cp-body {
		flex: 1;
		overflow-y: auto;
		padding: 0.5rem;
		overscroll-behavior: contain;
	}

	.cp-group-label {
		padding: 0.45rem 0.65rem 0.3rem;
		font-size: 0.74rem;
		font-weight: 600;
		letter-spacing: 0.03em;
		color: var(--on-surface-muted);
	}

	.cp-item {
		width: 100%;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.62rem 0.75rem;
		border: 0;
		border-radius: 0.65rem;
		background: transparent;
		color: var(--on-surface);
		text-align: left;
		cursor: pointer;
		transition:
			background-color var(--duration-fast) var(--ease-standard),
			color var(--duration-fast) var(--ease-standard),
			transform var(--duration-fast) var(--ease-snappy);
	}

	.cp-item:active {
		transform: scale(0.99);
	}

	.cp-item-active {
		background: color-mix(in oklab, var(--primary) 16%, transparent);
		color: var(--primary);
	}

	.cp-item-active .cp-item-arrow {
		transform: translateX(2px);
		color: var(--primary);
	}

	.cp-item-main {
		display: flex;
		flex-direction: column;
		gap: 0.18rem;
		min-width: 0;
		flex: 1;
	}

	.cp-item-title {
		font-size: 0.92rem;
		font-weight: 500;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.cp-item-excerpt {
		font-size: 0.78rem;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		line-height: 1.45;
		color: var(--on-surface-muted);
	}

	.cp-mark {
		background: transparent;
		color: var(--primary);
		font-weight: 600;
	}

	.cp-item-hint {
		flex-shrink: 0;
		max-width: 12rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.76rem;
		color: var(--on-surface-muted);
		font-family: var(--font-code, ui-monospace, monospace);
	}

	.cp-item-arrow {
		flex-shrink: 0;
		font-size: 0.8rem;
		color: var(--on-surface-muted);
		transition:
			transform var(--duration-normal) var(--ease-snappy),
			color var(--duration-normal) var(--ease-standard);
	}

	.cp-status {
		padding: 1.5rem 0.75rem;
		text-align: center;
		font-size: 0.88rem;
		color: var(--on-surface-muted);
	}

	.cp-footer {
		display: flex;
		align-items: center;
		gap: 1rem;
		padding: 0.6rem 1rem;
		border-top: 1px solid var(--outline-variant, var(--line-divider));
		font-size: 0.74rem;
		color: var(--on-surface-muted);
	}

	.cp-kbd-group {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
	}

	.cp-kbd {
		padding: 0.08rem 0.36rem;
		border-radius: 0.35rem;
		border: 1px solid var(--outline, var(--line-divider));
		color: var(--on-surface);
		font-family: var(--font-code, ui-monospace, monospace);
		font-size: 0.7rem;
	}

	@media (max-width: 640px) {
		.cp-backdrop {
			padding: 4.5rem 0.75rem 1rem;
		}
		.cp-footer {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.cp-close-btn,
		.cp-item,
		.cp-item-arrow {
			transition: none;
		}
		.cp-close-btn:active,
		.cp-item:active,
		.cp-item-active .cp-item-arrow {
			transform: none;
		}
	}
</style>
