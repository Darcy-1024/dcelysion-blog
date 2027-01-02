<script lang="ts">
import "@/styles/pages/common.css";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import { onMount } from "svelte";
import Icon from "@/components/common/Icon.svelte";
import type { SearchResult } from "@/global";
import { trackDeskSearch } from "@/utils/desk-events";
import { searchArticles } from "@/utils/search-preview";
import { replacePageUrl } from "@/utils/swup-history";
import { url as formatUrl } from "@/utils/url-utils";

// --- Props ---
export let title = i18n(I18nKey.search);
export let description = "";

// --- State ---
let keyword = "";
let results: SearchResult[] = [];
let isSearching = false;
let searchFailed = false;
let requestId = 0;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let searchInput: HTMLInputElement | undefined;

// 在客户端获取 URL 参数
const getInitialKeyword = (): string => {
	if (typeof window !== "undefined") {
		const searchParams = new URLSearchParams(window.location.search);
		return searchParams.get("q") || "";
	}
	return "";
};

const syncQueryToUrl = (value: string): void => {
	if (typeof window === "undefined") return;
	const nextUrlObj = new URL(window.location.href);
	const trimmed = value.trim();
	if (trimmed) {
		nextUrlObj.searchParams.set("q", trimmed);
	} else {
		nextUrlObj.searchParams.delete("q");
	}
	replacePageUrl(nextUrlObj);
};

// --- Mocks for Dev Mode ---
const fakeResult: SearchResult[] = [
	{
		url: formatUrl("/"),
		meta: { title: "Dev Mode Search Result 1" },
		excerpt: "This is a <mark>mock</mark> result for development.",
	},
	{
		url: formatUrl("/"),
		meta: { title: "Dev Mode Search Result 2" },
		excerpt: "Pagefind only works in <mark>production</mark> build.",
	},
];

// --- Core Search Logic ---
const search = async () => {
	const id = ++requestId;
	const term = keyword.trim();
	searchFailed = false;
	if (!term) {
		results = [];
		isSearching = false;
		return;
	}
	isSearching = true;

	try {
		if (import.meta.env.PROD) {
			const matches = await searchArticles(term, () => id === requestId);
			if (matches && id === requestId) {
				results = matches;
				trackDeskSearch(term, matches.length === 0);
			}
		} else if (import.meta.env.DEV) {
			// 开发模式下的模拟结果
			results = fakeResult.filter(
				(item) =>
					item.excerpt.toLowerCase().includes(keyword.toLowerCase()) ||
					item.meta.title.toLowerCase().includes(keyword.toLowerCase()),
			);
		}
	} catch (error) {
		if (id !== requestId) return;
		console.error("Search error:", error);
		searchFailed = true;
		results = [];
	} finally {
		if (id === requestId) isSearching = false;
	}
};

// --- Initialization onMount ---
onMount(() => {
	const handlePopState = () => {
		clearTimeout(debounceTimer);
		keyword = getInitialKeyword();
		void search();
	};

	handlePopState();
	window.addEventListener("popstate", handlePopState);
	return () => {
		++requestId;
		clearTimeout(debounceTimer);
		window.removeEventListener("popstate", handlePopState);
	};
});

const handleInput = (event: Event & { currentTarget: HTMLInputElement }) => {
	keyword = event.currentTarget.value;
	searchFailed = false;
	isSearching = Boolean(keyword.trim());
	++requestId;
	clearTimeout(debounceTimer);
	if (!keyword.trim()) {
		results = [];
		isSearching = false;
		debounceTimer = setTimeout(() => {
			syncQueryToUrl("");
		}, 300);
		return;
	}
	debounceTimer = setTimeout(() => {
		syncQueryToUrl(keyword);
		void search();
	}, 300);
};

const clearSearch = (): void => {
	++requestId;
	clearTimeout(debounceTimer);
	keyword = "";
	searchFailed = false;
	results = [];
	isSearching = false;
	syncQueryToUrl("");
	searchInput?.focus();
};

const retrySearch = () => {
	void window.__loadPagefind?.(true);
	void search();
	searchInput?.focus();
};

const handleSubmit = (event: Event) => {
	event.preventDefault();
	clearTimeout(debounceTimer);
	syncQueryToUrl(keyword);
	void search();
};

const formatResultPath = (rawUrl: string): string => {
	try {
		const parsed = new URL(rawUrl, "https://example.invalid");
		const cleaned = decodeURIComponent(parsed.pathname).replace(/\/$/, "");
		return cleaned || "/";
	} catch {
		return rawUrl;
	}
};
</script>

<section class="page-shell">
	<header class="card-base page-header rounded-(--radius-large)">
		<div class="page-heading">
			<div class="page-icon" aria-hidden="true">
				<Icon icon="material-symbols:search" />
			</div>
			<div>
				<h2>{title}</h2>
				{#if description}
					<p>{description}</p>
				{/if}
			</div>
		</div>

		<!-- Search Bar -->
		<form
			role="search"
			class="col-span-full relative flex"
			on:submit={handleSubmit}
		>
			<div class="relative flex-1">
				<div class="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none">
					<Icon icon="material-symbols:search" class="text-xl text-50" />
				</div>
				<input
					bind:this={searchInput}
					type="search"
					enterkeyhint="search"
					class="search-page-input block w-full py-3.5 pl-10 pr-11 text-sm bg-transparent border border-(--line-divider) rounded-xl focus:ring-2 focus:ring-(--primary)/30 focus:border-(--primary) hover:border-(--primary)/40 text-90 placeholder:text-(--on-surface-muted) placeholder:opacity-70 transition-colors outline-hidden"
					aria-label={i18n(I18nKey.search)}
					placeholder={i18n(I18nKey.search)}
					value={keyword}
					on:input={handleInput}
				/>
				{#if keyword}
					<button
						type="button"
						on:click={clearSearch}
						aria-label={i18n(I18nKey.announcementClose)}
						class="absolute inset-y-0 right-2 my-auto h-8 w-8 flex items-center justify-center rounded-lg text-50 hover:text-90 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							width="1.125rem"
							height="1.125rem"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<path d="M18 6 6 18" />
							<path d="m6 6 12 12" />
						</svg>
					</button>
				{/if}
			</div>
		</form>
	</header>

	<div class="grid grid-cols-1 gap-4">
		<!-- Results Area -->
		<div>
			{#if isSearching}
				<div role="status" class="flex justify-center py-10">
					<span class="sr-only">{i18n(I18nKey.searchLoading)}</span>
					<Icon icon="svg-spinners:ring-resize" class="text-4xl text-(--primary)" />
				</div>
			{:else if searchFailed}
				<div role="status" class="card-base p-8 sm:p-10 text-center rounded-(--radius-large)">
					<div class="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-(--primary)/10 text-(--primary)" aria-hidden="true">
						<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
							<circle cx="12" cy="12" r="9" />
							<path d="M12 8v4" />
							<path d="M12 16h.01" />
						</svg>
					</div>
					<p class="text-sm text-75 mb-4">{i18n(I18nKey.searchUnavailable)}</p>
					<button
						type="button"
						class="inline-flex items-center gap-1.5 rounded-lg bg-(--primary) px-4 py-2 text-sm font-medium text-(--on-primary) hover:bg-(--primary-hover) transition-colors cursor-pointer"
						on:click={retrySearch}
					>
						{i18n(I18nKey.searchRetry)}
					</button>
				</div>
			{:else if results.length > 0}
				<div class="flex items-center gap-2 px-1 mb-3 text-sm text-50">
					<span>{i18n(I18nKey.search)}</span>
					<span class="inline-flex items-center justify-center px-2 py-0.5 text-xs font-semibold rounded-full bg-(--btn-regular-bg) text-(--primary)">
						{results.length}
					</span>
				</div>
				<div class="space-y-3">
					{#each results as result}
						<article class="card-base rounded-(--radius-large) border border-(--line-divider) hover:border-(--primary)/45 transition-colors overflow-hidden">
							<a href={result.url} class="focus-ring-inset block p-5 sm:p-6 group">
								<div class="flex flex-wrap items-center justify-between gap-2 mb-1.5">
									<h3 class="text-lg font-bold tracking-tight text-90 group-hover:text-(--primary) transition-colors">
										{@html result.meta.title}
									</h3>
									<span class="text-xs font-mono text-(--on-surface-muted) bg-(--surface-container)/70 px-2 py-0.5 rounded-md max-w-full truncate">
										{formatResultPath(result.url)}
									</span>
								</div>
								<p class="text-sm leading-relaxed text-75 line-clamp-3">
									{@html result.excerpt}
								</p>
							</a>
						</article>
					{/each}
				</div>
			{:else if keyword.trim()}
				<div role="status" class="card-base p-8 sm:p-10 text-center rounded-(--radius-large) flex flex-col items-center">
					<div class="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-(--primary)/10 text-(--primary)" aria-hidden="true">
						<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
							<circle cx="11" cy="11" r="7" />
							<path d="m21 21-4.35-4.35" />
							<path d="m8.5 8.5 5 5" />
							<path d="m13.5 8.5-5 5" />
						</svg>
					</div>
					<p class="text-base font-medium text-90 mb-1.5">{i18n(I18nKey.searchNoResults)}</p>
					<p class="text-xs text-(--on-surface-muted) mb-5">
						<kbd class="search-kbd">Ctrl</kbd>
						<span class="mx-0.5">+</span>
						<kbd class="search-kbd">K</kbd>
					</p>
					<div class="flex flex-wrap items-center justify-center gap-2.5">
						<button
							type="button"
							on:click={clearSearch}
							class="inline-flex items-center gap-1.5 rounded-lg bg-(--primary) px-4 py-2 text-sm font-medium text-(--on-primary) hover:bg-(--primary-hover) transition-colors cursor-pointer"
						>
							<Icon icon="fa7-solid:arrow-rotate-left" class="text-xs" />
							<span>{i18n(I18nKey.search)}</span>
						</button>
						<a
							href={formatUrl("/archive/")}
							class="btn-regular inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium"
						>
							{i18n(I18nKey.archive)}
						</a>
						<a
							href={formatUrl("/")}
							class="btn-regular inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium"
						>
							{i18n(I18nKey.home)}
						</a>
					</div>
				</div>
			{:else}
				<div role="status" class="card-base p-8 sm:p-10 text-center rounded-(--radius-large) flex flex-col items-center">
					<div class="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-(--primary)/10 text-(--primary)" aria-hidden="true">
						<Icon icon="material-symbols:search" class="text-2xl" />
					</div>
					<p class="text-base font-medium text-75 mb-2">{i18n(I18nKey.searchTypeSomething)}</p>
					<p class="text-xs text-(--on-surface-muted) mb-5">
						<kbd class="search-kbd">Ctrl</kbd>
						<span class="mx-0.5">+</span>
						<kbd class="search-kbd">K</kbd>
					</p>
					<div class="flex flex-wrap items-center justify-center gap-2.5">
						<a
							href={formatUrl("/archive/")}
							class="btn-regular inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium"
						>
							{i18n(I18nKey.archive)}
						</a>
						<a
							href={formatUrl("/")}
							class="btn-regular inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium"
						>
							{i18n(I18nKey.home)}
						</a>
					</div>
				</div>
			{/if}
		</div>
	</div>
</section>

<style>
    /* 关键字高亮效果 - 主题色 */
    :global(mark) {
        background: transparent;
        color: var(--primary);
        font-weight: 600;
        padding: 0 0.1em;
    }

    .search-page-input::-webkit-search-cancel-button {
        -webkit-appearance: none;
        appearance: none;
    }

    .search-kbd {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 1.5rem;
        padding: 0.1rem 0.4rem;
        border-radius: 0.375rem;
        border: 1px solid var(--line-divider);
        background: var(--surface-container);
        color: var(--on-surface-muted);
        font-family: var(--font-code);
        font-size: 0.7rem;
        line-height: 1.3;
    }
</style>
