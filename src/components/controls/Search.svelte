<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import { navigateToPage } from "@utils/navigation-utils";
import { onMount } from "svelte";
import Icon from "@/components/common/Icon.svelte";
import type { SearchResult } from "@/global";
import { trackDeskSearch } from "@/utils/desk-events";
import {
	FLOATING_PANEL_CLOSE_EVENT,
	returnPanelFocus,
	toggleNavbarPanel,
} from "@/utils/floating-panel-utils";
import { searchPreview } from "@/utils/search-preview";
import { url as formatUrl, getSearchUrl } from "@/utils/url-utils";

// --- State ---
let keyword = "";
let result: SearchResult[] = [];
let activeIndex = -1;
let isSearching = false;
let searchFailed = false;
let total = 0;
let panelOpen = false;
let desktopInput: HTMLInputElement | null = null;
let mobileInput: HTMLInputElement | null = null;
let mobileTrigger: HTMLButtonElement | null = null;
let focusOrigin: HTMLElement | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let searchRequestId = 0;

// --- Mocks for Dev Mode ---
const fakeResult: SearchResult[] = [
	{
		url: formatUrl("/"),
		meta: { title: "This Is a Fake Search Result" },
		excerpt:
			"Because Pagefind cannot work in the <mark>dev</mark> environment.",
	},
	{
		url: formatUrl("/"),
		meta: { title: "If You Want to Test the Search" },
		excerpt: "Try running <mark>npm build && npm preview</mark> instead.",
	},
];

// --- UI Logic ---
const togglePanel = (
	event: MouseEvent & { currentTarget: HTMLButtonElement },
) => {
	toggleNavbarPanel("search-panel");
	const isOpen = document.getElementById("search-panel")?.inert === false;
	panelOpen = isOpen;
	if (isOpen) {
		focusOrigin = event.currentTarget;
		void window.__loadPagefind?.(true);
		mobileInput?.focus();
		search(keyword);
	}
};

const handleDesktopFocus = (event: FocusEvent): void => {
	const input = event.currentTarget;
	if (
		input instanceof HTMLElement &&
		input.hasAttribute("data-floating-panel-focus-return")
	)
		return;
	if (input instanceof HTMLElement) focusOrigin = input;
	void window.__loadPagefind?.(true);
	search(keyword);
};

const setPanelVisibility = (show: boolean): void => {
	panelOpen = show;
	document
		.getElementById("search-panel")
		?.classList.toggle("float-panel-closed", !show);
};

const cancelPendingSearch = (): void => {
	clearTimeout(debounceTimer);
	searchRequestId += 1;
	isSearching = false;
	activeIndex = -1;
};

const closeSearchPanel = (): void => {
	cancelPendingSearch();
	panelOpen = false;
	document.getElementById("search-panel")?.classList.add("float-panel-closed");
	keyword = "";
	searchFailed = false;
	total = 0;
	result = [];
	activeIndex = -1;
};

const handleResultClick = (event: Event, url: string): void => {
	event.preventDefault();
	closeSearchPanel();
	navigateToPage(url);
};

const scrollActiveItemIntoView = (index: number): void => {
	const panel = document.getElementById("search-panel");
	const items = panel?.querySelectorAll<HTMLElement>("[data-search-nav-item]");
	items?.[index]?.scrollIntoView({ block: "nearest" });
};

const handleKeydown = (event: KeyboardEvent): void => {
	if (event.isComposing || event.keyCode === 229) return;

	const currentKeyword = keyword.trim();
	const panel = document.getElementById("search-panel");
	const isPanelOpen = Boolean(
		panel && !panel.classList.contains("float-panel-closed"),
	);

	if (event.key === "ArrowDown") {
		if (navUrls.length === 0) return;
		event.preventDefault();
		if (!isPanelOpen) setPanelVisibility(true);
		activeIndex = activeIndex < navUrls.length - 1 ? activeIndex + 1 : 0;
		scrollActiveItemIntoView(activeIndex);
		return;
	}

	if (event.key === "ArrowUp") {
		if (navUrls.length === 0) return;
		event.preventDefault();
		if (!isPanelOpen) setPanelVisibility(true);
		activeIndex = activeIndex > 0 ? activeIndex - 1 : navUrls.length - 1;
		scrollActiveItemIntoView(activeIndex);
		return;
	}

	if (event.key === "Escape") {
		if (!isPanelOpen) return;
		event.preventDefault();
		closeSearchPanel();
		const trigger = [focusOrigin, desktopInput, mobileTrigger].find(
			(element) => element?.isConnected && element.getClientRects().length,
		);
		if (trigger) returnPanelFocus(trigger, { preventScroll: true });
		return;
	}

	if (event.key === "Enter") {
		if (isPanelOpen && searchFailed) {
			event.preventDefault();
			retrySearch();
			return;
		}
		if (isPanelOpen && activeIndex >= 0 && activeIndex < navUrls.length) {
			event.preventDefault();
			const targetUrl = navUrls[activeIndex];
			closeSearchPanel();
			navigateToPage(targetUrl);
			return;
		}
		if (currentKeyword) {
			event.preventDefault();
			closeSearchPanel();
			navigateToPage(getSearchUrl(currentKeyword));
		}
	}
};

// --- Core Search Logic ---
const search = (value: string): void => {
	const term = value.trim();
	cancelPendingSearch();
	result = [];
	total = 0;
	searchFailed = false;
	if (!term) {
		// The mobile input lives inside the panel, so leave it open on clear.
		if (document.activeElement === desktopInput) setPanelVisibility(false);
		return;
	}
	setPanelVisibility(true);
	const requestId = searchRequestId;
	const isCurrent = () => requestId === searchRequestId;
	isSearching = true;
	debounceTimer = setTimeout(async () => {
		try {
			const preview = import.meta.env.DEV
				? { items: fakeResult, total: fakeResult.length }
				: await searchPreview(term, isCurrent);
			if (!preview || !isCurrent()) return;
			trackDeskSearch(term, preview.total === 0);
			result = preview.items;
			total = preview.total;
		} catch (error) {
			if (!isCurrent()) return;
			console.error("Search error:", error);
			searchFailed = true;
		} finally {
			if (isCurrent()) isSearching = false;
		}
	}, 300);
};

const retrySearch = () => {
	void window.__loadPagefind?.(true);
	if (desktopInput?.getClientRects().length) desktopInput.focus();
	else mobileInput?.focus();
	search(keyword);
};

onMount(() => {
	const panel = document.getElementById("search-panel");
	const handlePanelClose = () => {
		panelOpen = false;
		cancelPendingSearch();
	};
	panel?.addEventListener(FLOATING_PANEL_CLOSE_EVENT, handlePanelClose);
	return () => {
		panel?.removeEventListener(FLOATING_PANEL_CLOSE_EVENT, handlePanelClose);
		cancelPendingSearch();
	};
});

$: hasViewMore = total > result.length;
$: navUrls = isSearching
	? []
	: [
			...result.map((item) => item.url),
			...(hasViewMore ? [getSearchUrl(keyword.trim())] : []),
		];
const optionId = (index: number) => `navbar-search-option-${index}`;
$: activeOptionId =
	activeIndex >= 0 && activeIndex < navUrls.length
		? optionId(activeIndex)
		: undefined;
</script>

<!-- search bar for desktop view -->
<div id="search-bar" class="hidden lg:flex transition-colors duration-150 items-center h-11 mr-2 rounded-lg
      bg-black/4 hover:bg-black/6 focus-within:bg-black/6
      dark:bg-white/5 dark:hover:bg-white/10 dark:focus-within:bg-white/10
">
	<Icon
		icon="material-symbols:search"
		class="absolute text-[1.25rem] pointer-events-none ml-3 transition-colors duration-150 my-auto text-(--on-surface-muted)"
	/>
	<input
		id="search-input-desktop"
		bind:this={desktopInput}
		aria-label={i18n(I18nKey.search)}
		placeholder={i18n(I18nKey.search)}
		bind:value={keyword}
		role="combobox"
		aria-autocomplete="list"
		aria-expanded={panelOpen}
		aria-controls="navbar-search-results"
		aria-activedescendant={activeOptionId}
		aria-keyshortcuts="Control+K Meta+K"
		on:focus={handleDesktopFocus}
		on:input={(e) => search(e.currentTarget.value)}
		on:keydown={handleKeydown}
		class="transition-colors duration-150 pl-10 text-sm bg-transparent outline-0
         h-full w-40 text-(--on-surface) placeholder:text-(--on-surface-muted)"
	/>
</div>

<!-- toggle btn for phone/tablet view -->
<button
	bind:this={mobileTrigger}
	on:click={togglePanel}
	aria-label={i18n(I18nKey.search)}
	aria-controls="search-panel"
	aria-expanded={panelOpen}
	id="search-switch"
	class="btn-plain scale-animation lg:hidden rounded-lg w-11 h-11 active:scale-[0.94] motion-reduce:active:scale-100"
>
	<Icon icon="material-symbols:search" class="text-[1.25rem]" />
</button>

<!-- search panel -->
<div
	id="search-panel"
	class="float-panel float-panel-closed search-panel absolute md:w-120
top-21 left-4 md:left-[unset] right-4 shadow-2xl rounded-2xl p-2"
	data-floating-panel
	data-floating-panel-trigger="search-switch search-input-desktop search-input-mobile"
	inert
	aria-hidden="true"
>
	<!-- search bar inside panel for phone/tablet -->
	<div
		id="search-bar-inside"
		class="flex relative lg:hidden transition-colors duration-150 items-center h-11 rounded-xl
      bg-black/4 hover:bg-black/6 focus-within:bg-black/6
      dark:bg-white/5 dark:hover:bg-white/10 dark:focus-within:bg-white/10
  "
	>
		<Icon
			icon="material-symbols:search"
			class="absolute text-[1.25rem] pointer-events-none ml-3 transition my-auto text-(--on-surface-muted)"
		/>
		<input
			id="search-input-mobile"
			bind:this={mobileInput}
			aria-label={i18n(I18nKey.search)}
			role="combobox"
			aria-autocomplete="list"
			aria-expanded={panelOpen}
			aria-controls="navbar-search-results"
			aria-activedescendant={activeOptionId}
			placeholder={i18n(I18nKey.search)}
			bind:value={keyword}
			on:input={(e) => search(e.currentTarget.value)}
			on:keydown={handleKeydown}
			class="pl-10 absolute inset-0 text-sm bg-transparent outline-0
               focus:w-60 text-(--on-surface) placeholder:text-(--on-surface-muted)"
		/>
	</div>

	<!-- search results -->
	<div id="navbar-search-results" role="listbox" aria-label={i18n(I18nKey.search)}>
	{#if !isSearching && !searchFailed}
		{#each result as item, index}
			<a
				href={item.url}
				id={optionId(index)}
				role="option"
				aria-selected={activeIndex === index}
				tabindex="-1"
				data-search-nav-item
				on:click={(e) => handleResultClick(e, item.url)}
				class="transition-[background-color,color,transform] duration-150 ease-(--ease-snappy) first-of-type:mt-2 lg:first-of-type:mt-0 group block
           rounded-xl text-lg px-3 py-2 hover:bg-(--btn-plain-bg-hover) active:bg-(--btn-plain-bg-active) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100"
				class:search-result-active={activeIndex === index}
			>
				<div
					class="transition text-90 inline-flex font-bold group-hover:text-(--primary)"
					class:text-(--primary)={activeIndex === index}
				>
					{@html item.meta.title}
					<Icon
						icon="fa7-solid:chevron-right"
						class="transition-transform duration-150 ease-(--ease-snappy) text-[0.75rem] translate-x-1 group-hover:translate-x-2 motion-reduce:transition-none motion-reduce:group-hover:translate-x-1 my-auto text-(--primary)"
					/>
				</div>
				{#if item.excerpt.includes("<mark>")}
					<div class="transition text-sm text-50" style="display: flex; align-items: flex-start; margin-top: 0.1rem">
						<div>
							{@html item.excerpt}
						</div>
					</div>
				{/if}

				{#if item.content && item.content.includes("<mark>")}
					<div class="transition text-sm text-30" style="display: flex; align-items: flex-start; margin-top: 0.1rem">
						<span style="display: inline-block; background-color: var(--btn-plain-bg-active); color: var(--primary); padding: 0.1em 0.4em; border-radius: 5px; font-size: 0.75em; font-weight: 600; margin-right: 0.5em; flex-shrink: 0;">
							{i18n(I18nKey.searchContent)}
						</span>
						<div>
							{@html item.content}
						</div>
					</div>
				{/if}
			</a>
		{/each}
		{#if hasViewMore}
			<a
				href={getSearchUrl(keyword.trim())}
				id={optionId(result.length)}
				role="option"
				aria-selected={activeIndex === result.length}
				tabindex="-1"
				data-search-nav-item
				on:click={(e) => handleResultClick(e, getSearchUrl(keyword.trim()))}
				class="transition first-of-type:mt-2 lg:first-of-type:mt-0 group block rounded-xl text-lg px-3 py-2 hover:bg-(--btn-plain-bg-hover) active:bg-(--btn-plain-bg-active) text-(--primary) font-bold text-center"
				class:search-result-active={activeIndex === result.length}
			>
				<span class="inline-flex items-center">
					{i18n(I18nKey.searchViewMore).replace("{count}", (total - result.length).toString())}
					<Icon icon="fa7-solid:arrow-right" class="transition text-[0.75rem] ml-1" />
				</span>
			</a>
		{/if}
	{/if}
	</div>
	{#if isSearching}
		<div role="status" class="transition first-of-type:mt-2 lg:first-of-type:mt-0 block rounded-xl text-lg px-3 py-2 text-50">
			{i18n(I18nKey.searchLoading)}
		</div>
	{:else if searchFailed}
		<div role="status" class="rounded-xl px-3 py-2 text-50">
			{i18n(I18nKey.searchUnavailable)}
			<button type="button" class="text-(--primary) underline" on:click={retrySearch}>{i18n(I18nKey.searchRetry)}</button>
		</div>
	{:else if result.length === 0 && keyword.trim()}
		<div role="status" class="transition first-of-type:mt-2 lg:first-of-type:mt-0 block rounded-xl text-lg px-3 py-2 text-50">
			{i18n(I18nKey.searchNoResults)}
		</div>
	{:else if result.length === 0}
		<div role="status" class="transition first-of-type:mt-2 lg:first-of-type:mt-0 block rounded-xl text-lg px-3 py-2 text-50">
			{i18n(I18nKey.searchTypeSomething)}
		</div>
	{/if}
</div>

<style>
	input:focus {
		outline: 0;
	}

	.search-panel {
		max-height: calc(100vh - 100px);
		overflow-y: auto;
	}

	.search-result-active {
		background-color: var(--btn-plain-bg-hover);
		box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--primary) 45%, transparent);
	}
</style>
