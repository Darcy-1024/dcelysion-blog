<script lang="ts">
import { onDestroy, onMount } from "svelte";
import type { CircleArticle, CircleSnapshot } from "@/types/circleConfig";
import { formatDynamicDate, formatDynamicDateFull } from "@/utils/date-utils";
import { mediaRouter } from "@/utils/media-client";

interface CircleTexts {
	title: string;
	description: string;
	searchPlaceholder: string;
	allFriends: string;
	viewFriends: string;
	sortPublished: string;
	sortUpdated: string;
	refresh: string;
	shuffle: string;
	spotlightLabel: string;
	readArticle: string;
	updatedAt: string;
	activeFriends: string;
	lastSynced: string;
	empty: string;
	emptyHint: string;
	noResults: string;
	loadMore: string;
	noMore: string;
	loading: string;
	loadFailed: string;
	resetLabel: string;
}

interface Props {
	initialSnapshot: CircleSnapshot;
	sources: { r2?: string; tencent?: string };
	itemsPerPage: number;
	showSummary: boolean;
	allFriendsUrl: string;
	timeoutMs: number;
	timezone: string;
	texts: CircleTexts;
}

const {
	initialSnapshot,
	sources,
	itemsPerPage,
	showSummary,
	allFriendsUrl,
	timeoutMs,
	timezone,
	texts,
}: Props = $props();

let snapshot = $state<CircleSnapshot>(initialSnapshot);
let searchQuery = $state("");
let selectedAuthor = $state("all");
let sortBy = $state<"published" | "updated">("published");
let visibleCount = $state(itemsPerPage);
let syncing = $state(false);
let syncError = $state(false);
let spotlightIndex = $state(0);
let failedAvatars = $state<Record<string, boolean>>({});
let activeController: AbortController | null = null;
let alive = true;

const hasRemoteSource = $derived(
	Boolean(sources.r2?.trim() || sources.tencent?.trim()),
);

const authors = $derived(
	[...new Set(snapshot.articles.map((item) => item.author))].sort((a, b) =>
		a.localeCompare(b, "zh-CN"),
	),
);

const sortedArticles = $derived.by(() => {
	const items = [...snapshot.articles];
	items.sort((a, b) => {
		const left = Date.parse(sortBy === "updated" ? a.updated : a.published);
		const right = Date.parse(sortBy === "updated" ? b.updated : b.published);
		return (Number.isNaN(right) ? 0 : right) - (Number.isNaN(left) ? 0 : left);
	});
	return items;
});

const filteredArticles = $derived.by(() => {
	const keyword = searchQuery.trim().toLowerCase();
	return sortedArticles.filter((item) => {
		if (selectedAuthor !== "all" && item.author !== selectedAuthor) {
			return false;
		}
		if (!keyword) return true;
		return (
			item.title.toLowerCase().includes(keyword) ||
			item.author.toLowerCase().includes(keyword) ||
			item.summary.toLowerCase().includes(keyword)
		);
	});
});

const visibleArticles = $derived(filteredArticles.slice(0, visibleCount));
const hasFilter = $derived(
	searchQuery.trim().length > 0 || selectedAuthor !== "all",
);
const spotlightPool = $derived(sortedArticles.slice(0, 12));
const spotlightArticle = $derived<CircleArticle | null>(
	spotlightPool.length > 0
		? (spotlightPool[spotlightIndex % spotlightPool.length] ?? null)
		: null,
);

function isValidSnapshot(value: unknown): value is CircleSnapshot {
	if (!value || typeof value !== "object") return false;
	const candidate = value as Partial<CircleSnapshot>;
	return (
		candidate.version === 1 &&
		Array.isArray(candidate.articles) &&
		Boolean(candidate.stats)
	);
}

function orderedRemoteUrls(): string[] {
	const r2 = sources.r2?.trim() || "";
	const tencent = sources.tencent?.trim() || "";
	let preferred: "r2" | "tencent" = "r2";
	try {
		preferred = mediaRouter().preferred;
	} catch {
		preferred = "r2";
	}
	const list = preferred === "tencent" ? [tencent, r2] : [r2, tencent];
	return [...new Set(list.filter(Boolean))];
}

async function fetchSingleSource(
	targetUrl: string,
	forceFresh: boolean,
	signal: AbortSignal,
): Promise<CircleSnapshot> {
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	signal.addEventListener("abort", onAbort, { once: true });
	const timer = setTimeout(() => controller.abort(), Math.max(1500, timeoutMs));
	try {
		const response = await fetch(targetUrl, {
			signal: controller.signal,
			credentials: "omit",
			cache: forceFresh ? "no-store" : "default",
		});
		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}
		const payload: unknown = await response.json();
		if (!isValidSnapshot(payload)) {
			throw new Error("Invalid circle snapshot format");
		}
		return payload;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
	}
}

async function loadRemoteSnapshot(forceFresh: boolean) {
	const urls = orderedRemoteUrls();
	if (urls.length === 0) return;

	activeController?.abort();
	const controller = new AbortController();
	activeController = controller;
	syncing = true;
	syncError = false;

	try {
		for (const candidateUrl of urls) {
			if (!alive || controller.signal.aborted) return;
			try {
				const next = await fetchSingleSource(
					candidateUrl,
					forceFresh,
					controller.signal,
				);
				if (!alive || controller.signal.aborted) return;
				snapshot = next;
				syncError = false;
				if (forceFresh) shuffleSpotlight();
				return;
			} catch {
				// 尝试下一个可用源（R2 <-> 腾讯云单次自动降级）
			}
		}
		if (alive && !controller.signal.aborted) {
			syncError = true;
		}
	} finally {
		if (alive && activeController === controller) {
			syncing = false;
		}
	}
}

function shuffleSpotlight() {
	const total = spotlightPool.length;
	if (total <= 1) {
		spotlightIndex = 0;
		return;
	}
	let next = Math.floor(Math.random() * total);
	if (next === spotlightIndex % total) {
		next = (next + 1) % total;
	}
	spotlightIndex = next;
}

function resetFilters() {
	searchQuery = "";
	selectedAuthor = "all";
	visibleCount = itemsPerPage;
}

function handleSort(mode: "published" | "updated") {
	if (sortBy === mode) return;
	sortBy = mode;
	visibleCount = itemsPerPage;
}

function formatHost(siteUrl: string): string {
	try {
		return new URL(siteUrl).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}

function formatArticleDate(iso: string): string {
	const parsed = new Date(iso);
	return Number.isNaN(parsed.getTime()) ? "" : formatDynamicDate(parsed);
}

function formatArticleDateFull(iso: string): string {
	const parsed = new Date(iso);
	return Number.isNaN(parsed.getTime())
		? ""
		: formatDynamicDateFull(parsed, { timezone });
}

function authorInitial(name: string): string {
	const trimmed = name.trim();
	return trimmed ? trimmed.slice(0, 1).toUpperCase() : "?";
}

function markAvatarFailed(id: string) {
	failedAvatars = { ...failedAvatars, [id]: true };
}

onMount(() => {
	if (spotlightPool.length > 1) {
		spotlightIndex = Math.floor(Math.random() * spotlightPool.length);
	}
	if (hasRemoteSource) {
		void loadRemoteSnapshot(false);
	}
});

onDestroy(() => {
	alive = false;
	activeController?.abort();
});
</script>

<section class="page-shell" aria-labelledby="circle-page-title">
	<header class="page-header card-base">
		<div class="page-heading">
			<div class="page-icon" aria-hidden="true">
				<svg viewBox="0 0 24 24" fill="currentColor" width="36" height="36">
					<path d="M4 11V7q0-.825.588-1.412T6 5h10q.825 0 1.413.588T18 7v4q0 .825-.587 1.413T16 13H6q-.825 0-1.412-.587T4 11m2 0h10V7H6zm-2 8v-4q0-.825.588-1.412T6 13h10q.825 0 1.413.588T18 15v4q0 .825-.587 1.413T16 21H6q-.825 0-1.412-.587T4 19m2 0h10v-4H6zM20 7V5h2v2zm0 8v-2h2v2zm0-4V9h2v2z" />
				</svg>
			</div>
			<div>
				<h2 id="circle-page-title">{texts.title}</h2>
				{#if texts.description}
					<p>{texts.description}</p>
				{/if}
			</div>
		</div>

		<div class="circle-header-right">
			<div class="page-count" aria-label={texts.title}>
				<strong>{filteredArticles.length}</strong>
				<span>
					/ {snapshot.stats.active} {texts.activeFriends}
				</span>
			</div>

			{#if hasRemoteSource}
				<button
					type="button"
					class="circle-action-btn"
					disabled={syncing}
					onclick={() => void loadRemoteSnapshot(true)}
				>
					<svg
						class:circle-spin={syncing}
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M21 12a9 9 0 1 1-2.64-6.36" />
						<path d="M21 3v6h-6" />
					</svg>
					<span>{texts.refresh}</span>
				</button>
			{/if}

			<a class="circle-action-btn" href={allFriendsUrl}>
				<span>{texts.viewFriends}</span>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M5 12h14" />
					<path d="m12 5 7 7-7 7" />
				</svg>
			</a>
		</div>

		{#if snapshot.articles.length > 0}
			<div class="circle-filter">
				<label class="circle-search">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<circle cx="11" cy="11" r="8" />
						<path d="m21 21-4.3-4.3" />
					</svg>
					<input
						type="search"
						bind:value={searchQuery}
						oninput={() => {
							visibleCount = itemsPerPage;
						}}
						placeholder={texts.searchPlaceholder}
					/>
				</label>

				<label class="circle-select">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
						<circle cx="9" cy="7" r="4" />
					</svg>
					<select
						bind:value={selectedAuthor}
						onchange={() => {
							visibleCount = itemsPerPage;
						}}
						aria-label={texts.allFriends}
					>
						<option value="all">{texts.allFriends}</option>
						{#each authors as author}
							<option value={author}>{author}</option>
						{/each}
					</select>
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="m6 9 6 6 6-6" />
					</svg>
				</label>

				<div class="circle-sort-group" role="group" aria-label={texts.sortPublished}>
					<button
						type="button"
						class="circle-sort-btn"
						data-active={sortBy === "published"}
						onclick={() => handleSort("published")}
					>
						{texts.sortPublished}
					</button>
					<button
						type="button"
						class="circle-sort-btn"
						data-active={sortBy === "updated"}
						onclick={() => handleSort("updated")}
					>
						{texts.sortUpdated}
					</button>
				</div>

				{#if hasFilter}
					<button
						type="button"
						class="circle-filter-reset"
						onclick={resetFilters}
					>
						<svg
							viewBox="0 0 24 24"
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
						<span>{texts.resetLabel}</span>
					</button>
				{/if}
			</div>
		{/if}
	</header>

	{#if spotlightArticle}
		<div class="circle-spotlight card-base">
			<div class="circle-spotlight-main">
				<span class="circle-spotlight-badge">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
					</svg>
					{texts.spotlightLabel}
				</span>
				<a
					class="circle-spotlight-link"
					href={spotlightArticle.link}
					target="_blank"
					rel="noopener noreferrer"
				>
					<span class="circle-spotlight-author">{spotlightArticle.author}</span>
					<span class="circle-spotlight-title">{spotlightArticle.title}</span>
				</a>
			</div>

			<div class="circle-spotlight-side">
				{#if snapshot.generatedAt}
					<span
						class="circle-sync-time"
						title={formatArticleDateFull(snapshot.generatedAt)}
					>
						{texts.lastSynced} {formatArticleDate(snapshot.generatedAt)}
					</span>
				{/if}
				{#if spotlightPool.length > 1}
					<button
						type="button"
						class="circle-action-btn"
						onclick={shuffleSpotlight}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<path d="m18 14 4 4-4 4" />
							<path d="m18 2 4 4-4 4" />
							<path d="M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22" />
							<path d="M2 6h1.972a4 4 0 0 1 3.6 2.2" />
							<path d="M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45" />
						</svg>
						<span>{texts.shuffle}</span>
					</button>
				{/if}
			</div>
		</div>
	{/if}

	{#if syncing && snapshot.articles.length === 0}
		<p class="circle-status-banner card-base" role="status">
			{texts.loading}
		</p>
	{:else if syncError}
		<p class="circle-status-banner card-base" role="status">
			{texts.loadFailed}
		</p>
	{/if}

	{#if visibleArticles.length > 0}
		<div class="circle-feed">
			{#each visibleArticles as article (article.id)}
				{@const activeIso =
					sortBy === "updated" ? article.updated : article.published}
				{@const host = formatHost(article.siteUrl || article.link)}
				<article class="circle-entry card-base">
					<header class="circle-entry-header">
						<a
							class="circle-avatar"
							href={article.siteUrl || article.link}
							target="_blank"
							rel="noopener noreferrer"
							aria-label={article.author}
						>
							{#if article.avatar && !failedAvatars[article.id]}
								<img
									src={article.avatar}
									alt={article.author}
									loading="lazy"
									decoding="async"
									referrerpolicy="no-referrer"
									onerror={() => markAvatarFailed(article.id)}
								/>
							{:else}
								<span aria-hidden="true">{authorInitial(article.author)}</span>
							{/if}
						</a>

						<div class="circle-identity">
							<a
								class="circle-author"
								href={article.siteUrl || article.link}
								target="_blank"
								rel="noopener noreferrer"
							>
								{article.author}
							</a>
							<div class="circle-meta">
								<time
									class="circle-time"
									datetime={activeIso}
									title={formatArticleDateFull(activeIso)}
								>
									{#if sortBy === "updated"}
										{texts.updatedAt} {formatArticleDate(activeIso)}
									{:else}
										{formatArticleDate(activeIso)}
									{/if}
								</time>
								{#if host}
									<span class="circle-host">· {host}</span>
								{/if}
							</div>
						</div>

						<a
							class="circle-read-link"
							href={article.link}
							target="_blank"
							rel="noopener noreferrer"
						>
							<span>{texts.readArticle}</span>
							<svg
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M7 17 17 7" />
								<path d="M7 7h10v10" />
							</svg>
						</a>
					</header>

					<div class="circle-entry-body">
						<a
							class="circle-entry-title"
							href={article.link}
							target="_blank"
							rel="noopener noreferrer"
						>
							{article.title}
						</a>
						{#if showSummary && article.summary}
							<p class="circle-entry-summary">{article.summary}</p>
						{/if}
					</div>
				</article>
			{/each}
		</div>

		<div class="circle-footer">
			{#if visibleCount < filteredArticles.length}
				<button
					type="button"
					class="circle-load-more"
					onclick={() => {
						visibleCount += itemsPerPage;
					}}
				>
					{texts.loadMore} ({filteredArticles.length - visibleCount})
				</button>
			{:else}
				<p class="circle-end-text">—— {texts.noMore} ——</p>
			{/if}
		</div>
	{:else if hasFilter}
		<div class="circle-empty-card card-base" role="status">
			<div class="circle-empty-icon" aria-hidden="true">
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<circle cx="11" cy="11" r="8" />
					<path d="m21 21-4.3-4.3" />
				</svg>
			</div>
			<strong>{texts.noResults}</strong>
			<button type="button" class="circle-action-btn" onclick={resetFilters}>
				{texts.resetLabel}
			</button>
		</div>
	{:else if !syncing}
		<div class="circle-empty-card card-base" role="status">
			<div class="circle-empty-icon" aria-hidden="true">
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M4 11a9 9 0 0 1 9 9" />
					<path d="M4 4a16 16 0 0 1 16 16" />
					<circle cx="5" cy="19" r="1" />
				</svg>
			</div>
			<strong>{texts.empty}</strong>
			<p>{texts.emptyHint}</p>
			<a class="circle-action-btn" href={allFriendsUrl}>
				<span>{texts.viewFriends}</span>
			</a>
		</div>
	{/if}
</section>
