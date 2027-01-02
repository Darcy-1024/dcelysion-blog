<script lang="ts">
import { onDestroy, onMount } from "svelte";
import type { CircleArticle, CircleSnapshot } from "@/types/circleConfig";
import { fetchRemoteSnapshot } from "@/utils/remote-snapshot";

interface CircleTexts {
	title: string;
	description: string;
	viewFriends: string;
	refresh: string;
	shuffle: string;
	spotlightLabel: string;
	readArticle: string;
	lastSynced: string;
	empty: string;
	emptyHint: string;
	loadMore: string;
	noMore: string;
	loading: string;
	loadFailed: string;
	localSiteLabel: string;
}

interface Props {
	initialSnapshot: CircleSnapshot;
	localEntries?: CircleArticle[];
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
	localEntries = [],
	sources,
	itemsPerPage,
	showSummary,
	allFriendsUrl,
	timeoutMs,
	timezone,
	texts,
}: Props = $props();

let snapshot = $state<CircleSnapshot>(initialSnapshot);
let visibleCount = $state(itemsPerPage);
let syncing = $state(false);
let syncError = $state(false);
let spotlightIndex = $state(0);
let failedAvatars = $state<Record<string, boolean>>({});
let failedCovers = $state<Record<string, boolean>>({});
let activeController: AbortController | null = null;
let alive = true;

const hasRemoteSource = $derived(
	Boolean(sources.r2?.trim() || sources.tencent?.trim()),
);

const circleEntities: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ldquo: "“",
	rdquo: "”",
	lsquo: "‘",
	rsquo: "’",
	mdash: "—",
	ndash: "–",
	hellip: "…",
};

function decodeCircleText(text: string): string {
	let current = text;
	for (let pass = 0; pass < 3; pass++) {
		const decoded = current.replace(
			/&(#x[\da-f]+|#\d+|[a-z]+);/gi,
			(entity, value: string) => {
				if (!value.startsWith("#")) {
					const key = value.toLowerCase();
					return Object.hasOwn(circleEntities, key)
						? circleEntities[key]
						: entity;
				}
				const hex = value[1]?.toLowerCase() === "x";
				const code = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
				return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
					? String.fromCodePoint(code)
					: "�";
			},
		);
		if (decoded === current) break;
		current = decoded;
	}
	return current;
}

const sortedArticles = $derived.by(() => {
	const seen = new Set<string>();
	const items: CircleArticle[] = [];
	for (const entry of [...localEntries, ...snapshot.articles]) {
		if (seen.has(entry.id)) continue;
		seen.add(entry.id);
		items.push(entry);
	}
	items.sort((a, b) => {
		const left = Date.parse(a.published);
		const right = Date.parse(b.published);
		return (Number.isNaN(right) ? 0 : right) - (Number.isNaN(left) ? 0 : left);
	});
	return items;
});

const visibleArticles = $derived(sortedArticles.slice(0, visibleCount));
const groupedVisibleArticles = $derived.by(() => {
	const groups: Array<{
		key: string;
		label: string;
		items: CircleArticle[];
	}> = [];
	for (const article of visibleArticles) {
		const { key, label } = formatMonthGroup(article.published);
		const last = groups[groups.length - 1];
		if (last && last.key === key) {
			last.items.push(article);
		} else {
			groups.push({ key, label, items: [article] });
		}
	}
	return groups;
});
const spotlightPool = $derived(sortedArticles.slice(0, 12));
const spotlightArticle = $derived<CircleArticle | null>(
	spotlightPool.length > 0
		? (spotlightPool[spotlightIndex % spotlightPool.length] ?? null)
		: null,
);

function isHttpUrl(value: unknown): value is string {
	if (typeof value !== "string" || !value.trim()) return false;
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function isNonNegativeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidTimestamp(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isInternalLink(href: string): boolean {
	return href.startsWith("/");
}

function parseCircleSnapshot(
	value: unknown,
	currentGeneratedAt: string,
): CircleSnapshot | null {
	if (!value || typeof value !== "object") return null;
	const candidate = value as Partial<CircleSnapshot>;
	if (
		candidate.version !== 1 ||
		!isValidTimestamp(candidate.generatedAt) ||
		!Array.isArray(candidate.articles) ||
		!candidate.stats ||
		typeof candidate.stats !== "object"
	) {
		return null;
	}
	const currentTs = Date.parse(currentGeneratedAt);
	const nextTs = Date.parse(candidate.generatedAt);
	if (Number.isFinite(currentTs) && nextTs < currentTs) {
		return null;
	}
	const { friends, active, articles: statsArticles } = candidate.stats;
	if (
		!isNonNegativeInt(friends) ||
		!isNonNegativeInt(active) ||
		!isNonNegativeInt(statsArticles) ||
		statsArticles !== candidate.articles.length
	) {
		return null;
	}
	const seenIds = new Set<string>();
	for (const item of candidate.articles) {
		if (!item || typeof item !== "object") return null;
		const article = item as Partial<CircleArticle>;
		if (
			typeof article.id !== "string" ||
			!article.id ||
			seenIds.has(article.id) ||
			typeof article.title !== "string" ||
			!article.title.trim() ||
			typeof article.author !== "string" ||
			!article.author.trim() ||
			typeof article.summary !== "string" ||
			!isHttpUrl(article.link) ||
			!isValidTimestamp(article.published) ||
			!isValidTimestamp(article.updated) ||
			typeof article.siteUrl !== "string" ||
			typeof article.avatar !== "string" ||
			(article.cover !== undefined && !isHttpUrl(article.cover))
		) {
			return null;
		}
		seenIds.add(article.id);
	}
	return candidate as CircleSnapshot;
}

async function loadRemoteSnapshot(forceFresh: boolean) {
	if (!hasRemoteSource) return;

	activeController?.abort();
	const controller = new AbortController();
	activeController = controller;
	syncing = true;
	syncError = false;

	try {
		const next = await fetchRemoteSnapshot<CircleSnapshot>({
			sources,
			timeoutMs,
			signal: controller.signal,
			forceFresh,
			parse: (payload) => parseCircleSnapshot(payload, snapshot.generatedAt),
		});
		if (!alive || controller.signal.aborted) return;
		if (next) {
			snapshot = next;
			syncError = false;
			if (forceFresh) shuffleSpotlight();
		} else {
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

function formatHost(siteUrl: string): string {
	if (isInternalLink(siteUrl)) {
		return texts.localSiteLabel;
	}
	try {
		return new URL(siteUrl).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}

function getDateParts(
	iso: string,
): { year: string; month: string; day: string } | null {
	const parsed = new Date(iso);
	if (Number.isNaN(parsed.getTime())) return null;
	const parts = new Intl.DateTimeFormat("zh-CN", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(parsed);
	const year = parts.find((p) => p.type === "year")?.value ?? "";
	const month = parts.find((p) => p.type === "month")?.value ?? "";
	const day = parts.find((p) => p.type === "day")?.value ?? "";
	return year && month && day ? { year, month, day } : null;
}

function formatMonthGroup(iso: string): { key: string; label: string } {
	const parts = getDateParts(iso);
	if (!parts) return { key: "unknown", label: "更早" };
	return {
		key: `${parts.year}-${parts.month}`,
		label: `${parts.year} 年 ${Number(parts.month)} 月`,
	};
}

function formatArticleDate(iso: string): string {
	const parts = getDateParts(iso);
	if (!parts) return "";
	return `${Number(parts.month)}月${Number(parts.day)}日`;
}

function formatArticleDateFull(iso: string): string {
	const parts = getDateParts(iso);
	if (!parts) return "";
	return `${parts.year}-${parts.month}-${parts.day}`;
}

function getDateTimeParts(iso: string): {
	year: string;
	month: string;
	day: string;
	hour: string;
	minute: string;
} | null {
	const parsed = new Date(iso);
	if (Number.isNaN(parsed.getTime())) return null;
	const parts = new Intl.DateTimeFormat("zh-CN", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).formatToParts(parsed);
	const year = parts.find((p) => p.type === "year")?.value ?? "";
	const month = parts.find((p) => p.type === "month")?.value ?? "";
	const day = parts.find((p) => p.type === "day")?.value ?? "";
	const hour = parts.find((p) => p.type === "hour")?.value ?? "";
	const minute = parts.find((p) => p.type === "minute")?.value ?? "";
	return year && month && day && hour && minute
		? { year, month, day, hour, minute }
		: null;
}

function formatSyncTime(iso: string): string {
	const parts = getDateTimeParts(iso);
	if (!parts) return formatArticleDate(iso);
	return `${Number(parts.month)}月${Number(parts.day)}日 ${parts.hour}:${parts.minute}`;
}

function formatSyncTimeFull(iso: string): string {
	const parts = getDateTimeParts(iso);
	if (!parts) return formatArticleDateFull(iso);
	return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function authorInitial(name: string): string {
	const trimmed = name.trim();
	return trimmed ? trimmed.slice(0, 1).toUpperCase() : "?";
}

function markAvatarFailed(id: string) {
	failedAvatars = { ...failedAvatars, [id]: true };
}

function markCoverFailed(id: string) {
	failedCovers = { ...failedCovers, [id]: true };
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
	</header>

	{#if spotlightArticle}
		{@const spotlightInternal = isInternalLink(spotlightArticle.link)}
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
					target={spotlightInternal ? undefined : "_blank"}
					rel={spotlightInternal ? undefined : "noopener noreferrer"}
				>
					<span class="circle-spotlight-author">{spotlightArticle.author}</span>
					<span class="circle-spotlight-title">{decodeCircleText(spotlightArticle.title)}</span>
				</a>
			</div>

			<div class="circle-spotlight-side">
				{#if snapshot.generatedAt}
					<span
						class="circle-sync-time"
						title={formatSyncTimeFull(snapshot.generatedAt)}
					>
						{texts.lastSynced} {formatSyncTime(snapshot.generatedAt)}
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

	{#if syncing && sortedArticles.length === 0}
		<p class="circle-status-banner card-base" role="status">
			{texts.loading}
		</p>
	{:else if syncError}
		<p class="circle-status-banner card-base" role="status">
			{texts.loadFailed}
		</p>
	{/if}

	{#if groupedVisibleArticles.length > 0}
		<div class="circle-feed">
			{#each groupedVisibleArticles as group (group.key)}
				<div class="circle-month-divider" role="separator" aria-label={group.label}>
					<span class="circle-month-dot" aria-hidden="true"></span>
					<span class="circle-month-label">{group.label}</span>
					<span class="circle-month-line" aria-hidden="true"></span>
				</div>
				{#each group.items as article (article.id)}
					{@const host = formatHost(article.siteUrl || article.link)}
					{@const hasCover = Boolean(article.cover && !failedCovers[article.id])}
					{@const articleInternal = isInternalLink(article.link)}
					{@const siteHref = article.siteUrl || article.link}
					{@const siteInternal = isInternalLink(siteHref)}
					<article class="circle-entry card-base">
						<header class="circle-entry-header">
							<a
								class="circle-avatar"
								href={siteHref}
								target={siteInternal ? undefined : "_blank"}
								rel={siteInternal ? undefined : "noopener noreferrer"}
								aria-label={article.author}
							>
								{#if article.avatar && !failedAvatars[article.id]}
									<img
										src={article.avatar}
										alt={article.author}
										loading="lazy"
										decoding="async"
										referrerpolicy={siteInternal ? undefined : "no-referrer"}
										onerror={() => markAvatarFailed(article.id)}
									/>
								{:else}
									<span aria-hidden="true">{authorInitial(article.author)}</span>
								{/if}
							</a>

							<div class="circle-identity">
								<a
									class="circle-author"
									href={siteHref}
									target={siteInternal ? undefined : "_blank"}
									rel={siteInternal ? undefined : "noopener noreferrer"}
								>
									{article.author}
								</a>
								<div class="circle-meta">
									<time
										class="circle-time"
										datetime={formatArticleDateFull(article.published)}
										title={formatArticleDateFull(article.published)}
									>
										{formatArticleDate(article.published)}
									</time>
									{#if host}
										<span class="circle-host">· {host}</span>
									{/if}
								</div>
							</div>

							<a
								class="circle-read-link"
								href={article.link}
								target={articleInternal ? undefined : "_blank"}
								rel={articleInternal ? undefined : "noopener noreferrer"}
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

						<div class="circle-entry-body" class:has-cover={hasCover}>
							<div class="circle-entry-text">
								<a
									class="circle-entry-title"
									href={article.link}
									target={articleInternal ? undefined : "_blank"}
									rel={articleInternal ? undefined : "noopener noreferrer"}
								>
									{decodeCircleText(article.title)}
								</a>
								{#if showSummary && article.summary}
									<p class="circle-entry-summary">{decodeCircleText(article.summary)}</p>
								{/if}
							</div>
							{#if hasCover && article.cover}
								<a
									class="circle-entry-cover"
									href={article.link}
									target={articleInternal ? undefined : "_blank"}
									rel={articleInternal ? undefined : "noopener noreferrer"}
									aria-hidden="true"
									tabindex="-1"
								>
									<img
										src={article.cover}
										alt=""
										loading="lazy"
										decoding="async"
										referrerpolicy={articleInternal ? undefined : "no-referrer"}
										onerror={() => markCoverFailed(article.id)}
									/>
								</a>
							{/if}
						</div>
					</article>
				{/each}
			{/each}
		</div>

		<div class="circle-footer">
			{#if visibleCount < sortedArticles.length}
				<button
					type="button"
					class="circle-load-more"
					onclick={() => {
						visibleCount += itemsPerPage;
					}}
				>
					{texts.loadMore} ({sortedArticles.length - visibleCount})
				</button>
			{:else}
				<p class="circle-end-text">—— {texts.noMore} ——</p>
			{/if}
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
