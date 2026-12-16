<script lang="ts">
import { onMount, tick } from "svelte";
import ClientPagination from "@/components/common/ClientPagination.svelte";
import {
	consumeDynamicAuthReturn,
	type DynamicAuthReturn,
} from "@/scripts/content-like-auth";
import type {
	DynamicAcgRelation,
	DynamicEntry,
	DynamicImage,
} from "@/types/dynamic";
import {
	acgOfficialHref,
	isAcgCollectionHref,
	isAcgCover,
} from "@/utils/content-relations";
import { formatDynamicDate, formatDynamicDateFull } from "@/utils/date-utils";
import { dynamicPermalink, findDynamicTarget } from "@/utils/dynamic-share";
import {
	collectDynamicTopicStats,
	filterDynamicEntries,
	getDynamicImageSizes,
	normalizeDynamicTopic,
} from "@/utils/dynamic-utils";
import { fetchWithDedup } from "@/utils/fetch-dedup";
import { assignMedia, backupMedia, mediaRouter } from "@/utils/media-client";
import { url } from "@/utils/url-utils";
import { registerDynamicGallery } from "./dynamic-gallery";
import { registerDynamicInlineComments } from "./dynamic-inline-comments";

interface MemosConfig {
	enable: boolean;
	apiUrl: string;
	parent?: string;
}

interface Props {
	source: string;
	itemsPerPage: number;
	showComments: boolean;
	emptyText: string;
	noResultsText: string;
	loadingText: string;
	linkMissingText: string;
	shareFailedText: string;
	allYearsText: string;
	timezone: string;
	authorName: string;
	siteTitle: string;
	memos?: MemosConfig;
	prerenderedCount?: number;
	initialTotal?: number;
}

const {
	source,
	itemsPerPage,
	showComments,
	emptyText,
	noResultsText,
	loadingText,
	linkMissingText,
	shareFailedText,
	allYearsText,
	timezone,
	authorName,
	siteTitle,
	memos,
	prerenderedCount,
	initialTotal,
}: Props = $props();

const hasPrerendered = prerenderedCount !== undefined;

let entries = $state<DynamicEntry[]>([]);
let filtered = $state<DynamicEntry[]>([]);
let entriesLoaded = $state(hasPrerendered && (initialTotal ?? 0) === 0);
let ssrPageActive = $state(hasPrerendered && (prerenderedCount ?? 0) > 0);
let currentPage = $state(1);
let loading = $state(!hasPrerendered);
let failed = $state(false);
let templateReady = $state(false);
let anchorEl: HTMLElement;
let list: HTMLElement | null = null;
let missingEl: HTMLElement | null = null;
let template: HTMLTemplateElement | null = null;
let searchInput: HTMLInputElement | null = null;
let yearSelect: HTMLSelectElement | null = null;
let topicFilter: HTMLElement | null = null;
let selectedTopic = $state("");
let topicNames = new Map<string, string>();
let resetButton: HTMLButtonElement | null = null;
let countEl: HTMLElement | null = null;
let restoreAnchorAfterRender = false;
let authAnchorAfterRender: string | undefined;
let targetMissing = $state(false);
let selected = $state<{
	description: string;
	image: string | null;
	avatar: string | null;
	pubDate: string;
	url: string;
} | null>(null);
let SharePoster = $state<
	typeof import("@/components/misc/SharePoster.svelte").default | null
>(null);
let alive = true;
let shareRequest = 0;
let shareError = $state("");
let entriesLoadPromise: Promise<boolean> | null = null;

const totalFilteredCount = $derived(
	entriesLoaded ? filtered.length : (initialTotal ?? 0),
);

async function shareFromRoot(root: HTMLElement, entry?: DynamicEntry) {
	const request = ++shareRequest;
	const content = root.querySelector<HTMLElement>("[data-dynamic-content]");
	const text = document.createElement("div");
	if (entry) {
		text.innerHTML = entry.html;
	} else if (content) {
		text.innerHTML = content.innerHTML;
	}
	text
		.querySelectorAll(
			"script,style,img,[data-bilibili-card],[data-tq-copy-ignore],[data-tq-engine-break]:not([data-tq-engine-break='MandatoryBreak'])",
		)
		.forEach((node) => {
			node.remove();
		});
	text.querySelectorAll("[data-tq-src]").forEach((node) => {
		if (node.hasAttribute("data-tq-hard-break")) {
			node.remove();
		} else {
			node.replaceWith(
				document.createTextNode(node.getAttribute("data-tq-src") ?? ""),
			);
		}
	});
	text.querySelectorAll("br,p,div,li,blockquote").forEach((node) => {
		node.append("\n");
	});
	const description = (text.textContent || "").trim().slice(0, 2000);
	const firstImage =
		root.querySelector<HTMLImageElement>(
			"dynamic-gallery img[data-original-src], dynamic-gallery img",
		) || content?.querySelector<HTMLImageElement>("img:not([data-no-gallery])");
	const image =
		firstImage?.dataset.originalSrc ||
		firstImage?.currentSrc ||
		firstImage?.src ||
		entry?.images[0]?.src ||
		null;
	const avatar = root.querySelector<HTMLImageElement>(".page-avatar img");
	const timeEl = root.querySelector<HTMLTimeElement>("[data-dynamic-time]");
	const pubDate = entry
		? new Date(entry.published).toISOString()
		: timeEl?.dateTime || new Date().toISOString();
	const permalinkEl = root.querySelector<HTMLAnchorElement>(
		"[data-dynamic-permalink]",
	);
	const shareUrl = entry
		? dynamicPermalink(window.location.href, entry.id, entry.detailUrl)
		: permalinkEl?.href || window.location.href;
	try {
		const module = await import("@/components/misc/SharePoster.svelte");
		if (!alive || request !== shareRequest) return;
		selected = null;
		await tick();
		if (!alive || request !== shareRequest) return;
		SharePoster = module.default;
		selected = {
			description,
			image,
			avatar: avatar?.currentSrc || avatar?.src || null,
			pubDate,
			url: shareUrl,
		};
		shareError = "";
	} catch (error) {
		console.error("Failed to load sharing", error);
		shareError = shareFailedText;
	}
}

function attachPreviewFallback(
	element: HTMLImageElement,
	previewSrc: string | undefined,
	originalSrc: string,
) {
	if (!previewSrc || element.dataset.fallbackBound) return;
	element.dataset.fallbackBound = "true";
	element.addEventListener(
		"error",
		() => {
			if (mediaRouter().entry(previewSrc)) {
				backupMedia(element);
				return;
			}
			element.removeAttribute("srcset");
			element.removeAttribute("sizes");
			element.dataset.previewFallback = "true";
			assignMedia(element, originalSrc);
		},
		{ once: true },
	);
}

function bindCardInteractions(root: HTMLElement, entry?: DynamicEntry) {
	if (root.dataset.boundInteractions) return;
	root.dataset.boundInteractions = "true";

	if (root.dataset.clickable === "true") {
		root.addEventListener("click", (event) => {
			if (
				event.defaultPrevented ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey ||
				window.getSelection()?.toString().trim()
			)
				return;
			const target = event.target;
			if (
				!(target instanceof Element) ||
				target.closest(
					'a, button, input, textarea, select, label, summary, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"]), audio, video, iframe, [data-gallery-viewer], dynamic-inline-comments, content-like',
				)
			)
				return;
			root
				.querySelector<HTMLAnchorElement>("[data-dynamic-permalink]")
				?.click();
		});
	}

	root
		.querySelector<HTMLButtonElement>("[data-dynamic-share]")
		?.addEventListener("click", () => {
			void shareFromRoot(root, entry);
		});

	if (root.dataset.clickable !== "true") {
		root
			.querySelectorAll<HTMLAnchorElement>("[data-dynamic-permalink]")
			.forEach((link) => {
				link.dataset.noSwup = "";
				link.addEventListener("click", (event) => {
					if (
						event.button !== 0 ||
						event.metaKey ||
						event.ctrlKey ||
						event.shiftKey ||
						event.altKey
					)
						return;
					event.preventDefault();
					event.stopPropagation();
					if (link.href) history.replaceState(history.state, "", link.href);
				});
			});
	}

	root
		.querySelectorAll<HTMLImageElement>("img[data-original-src]")
		.forEach((img) => {
			const originalSrc = img.dataset.originalSrc;
			const previewSrc = img.getAttribute("src") || undefined;
			if (originalSrc && previewSrc && previewSrc !== originalSrc) {
				attachPreviewFallback(img, previewSrc, originalSrc);
			}
		});
}

function syncMissingBanner(missing: boolean) {
	targetMissing = missing;
	if (missingEl) missingEl.hidden = !missing;
}

function scrollToCard(card: HTMLElement, openComments = false) {
	if (openComments) {
		card
			.querySelector<HTMLButtonElement>(
				'dynamic-inline-comments:not([data-expanded="true"]) [data-comment-toggle]',
			)
			?.click();
	}
	card.scrollIntoView({ behavior: "auto", block: "start" });
}

function findRenderedCard(id: string | null) {
	return Array.from(
		list?.querySelectorAll<HTMLElement>("[data-entry-id]") ?? [],
	).find((node) => node.dataset.entryId === id);
}

function tryLocateInPrerendered(currentUrl: URL): boolean {
	if (!list || !ssrPageActive) return false;
	const entryParam = currentUrl.searchParams.get("entry");
	const nodes = Array.from(
		list.querySelectorAll<HTMLElement>("[data-dynamic-entry]"),
	);
	let matched: HTMLElement | undefined;
	if (entryParam !== null) {
		matched = nodes.find((node) => node.dataset.entryId === entryParam);
	} else if (currentUrl.hash.startsWith("#dynamic-")) {
		try {
			const anchor = decodeURIComponent(currentUrl.hash.slice(1));
			matched = nodes.find((node) => {
				const id = node.dataset.entryId || "";
				return `dynamic-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}` === anchor;
			});
		} catch {
			syncMissingBanner(true);
			return true;
		}
	}
	if (!matched) return false;
	syncMissingBanner(false);
	if (matched.dataset.clickable === "true") {
		const link = matched.querySelector<HTMLAnchorElement>(
			"[data-dynamic-permalink]",
		);
		if (
			link?.href &&
			new URL(link.href).pathname !== window.location.pathname
		) {
			window.location.replace(link.href);
			return true;
		}
	}
	scrollToCard(matched);
	return true;
}

function locateSharedEntry() {
	const target = findDynamicTarget(entries, new URL(window.location.href));
	syncMissingBanner(target === -1);
	if (target === null || target < 0) return;
	const entry = entries[target];
	if (entry.detailUrl) {
		const destination = dynamicPermalink(
			window.location.href,
			entry.id,
			entry.detailUrl,
		);
		if (new URL(destination).pathname !== window.location.pathname) {
			window.location.replace(destination);
			return;
		}
	}
	if (searchInput) searchInput.value = "";
	if (yearSelect) yearSelect.value = "all";
	selectedTopic = "";
	ssrPageActive = false;
	filtered = [...entries];
	syncFilterUi();
	currentPage = Math.floor(target / itemsPerPage) + 1;
	restoreAnchorAfterRender = true;
	updateUrl();
}

const pageEntries = $derived(
	filtered.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage),
);

function pageFromUrl(current: URL) {
	const page = Number(current.searchParams.get("page"));
	return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function updateUrl(clearHash = false, push = false) {
	const current = new URL(window.location.href);
	if (selectedTopic) current.searchParams.set("topic", selectedTopic);
	else current.searchParams.delete("topic");
	if (currentPage > 1) current.searchParams.set("page", String(currentPage));
	else current.searchParams.delete("page");
	if (clearHash) {
		current.hash = "";
		current.searchParams.delete("entry");
		syncMissingBanner(false);
	}
	const state = {
		...history.state,
		// Swup reads this URL when restoring a history entry.
		url: current.pathname + current.search + current.hash,
		dynamicFilters: {
			year: yearSelect?.value || "all",
			search: searchInput?.value || "",
		},
	};
	if (push && current.href !== window.location.href) {
		history.pushState(state, "", current);
	} else {
		history.replaceState(state, "", current);
	}
}

function syncFilterUi() {
	const query = searchInput?.value.trim() || "";
	const year = yearSelect?.value || "all";
	const isFiltered = query !== "" || year !== "all" || selectedTopic !== "";
	topicFilter
		?.querySelectorAll<HTMLButtonElement>("[data-dynamic-topic]")
		.forEach((button) => {
			button.setAttribute(
				"aria-pressed",
				String(button.dataset.dynamicTopic === selectedTopic),
			);
		});
	if (resetButton) {
		resetButton.hidden = !isFiltered;
	}
	if (entriesLoaded && countEl) {
		countEl.textContent = isFiltered
			? `${filtered.length} / ${entries.length}`
			: String(entries.length);
	}
}

function applyFilters(resetPage = true, push = false) {
	selectedTopic =
		topicNames.get(normalizeDynamicTopic(selectedTopic).toLocaleLowerCase()) ??
		selectedTopic;
	ssrPageActive = false;
	filtered = filterDynamicEntries(entries, {
		year: yearSelect?.value || "all",
		topic: selectedTopic,
		search: searchInput?.value,
	});
	syncFilterUi();
	if (resetPage) currentPage = 1;
	const totalPages = Math.max(1, Math.ceil(filtered.length / itemsPerPage));
	currentPage = Math.min(currentPage, totalPages);
	updateUrl(resetPage, push);
}

function populateTopics() {
	const stats = collectDynamicTopicStats(entries);
	topicNames = new Map(
		stats.map(({ topic }) => [topic.toLocaleLowerCase(), topic]),
	);
	if (!topicFilter) return;
	const buttons = topicFilter.querySelectorAll<HTMLButtonElement>(
		"[data-dynamic-topic]",
	);
	const all = buttons[0];
	const existing = Array.from(buttons).slice(1);
	if (
		existing.length !== stats.length ||
		existing.some(
			(button, index) => button.dataset.dynamicTopic !== stats[index].topic,
		)
	) {
		const chips = stats.map(({ topic }) => {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "page-topic-chip";
			button.dataset.dynamicTopic = topic;
			button.textContent = `#${topic}`;
			return button;
		});
		topicFilter.replaceChildren(all, ...chips);
	}
	topicFilter.hidden = stats.length === 0;
}

function populateYears() {
	if (!yearSelect) return;
	const previous = yearSelect.value || "all";
	yearSelect.replaceChildren();
	const all = document.createElement("option");
	all.value = "all";
	all.textContent = allYearsText;
	yearSelect.append(all);
	const years = [
		...new Set(
			entries.map((entry) => new Date(entry.published).getUTCFullYear()),
		),
	];
	for (const year of years) {
		const option = document.createElement("option");
		option.value = String(year);
		option.textContent = String(year);
		yearSelect.append(option);
	}
	if ([...yearSelect.options].some((opt) => opt.value === previous)) {
		yearSelect.value = previous;
	}
}

function setImageSource(
	element: HTMLImageElement,
	image: DynamicImage,
	imageCount: number,
	index: number,
) {
	element.alt = image.alt;
	element.loading = "lazy";
	element.decoding = "async";
	element.dataset.originalSrc = image.src;
	if (image.title) element.title = image.title;

	if (!image.preview) {
		assignMedia(element, image.src);
		return;
	}

	element.width = image.preview.width;
	element.height = image.preview.height;
	element.sizes = getDynamicImageSizes(imageCount, index);
	attachPreviewFallback(element, image.preview.src, image.src);
	assignMedia(element, image.preview.src, image.preview.srcSet);
}

function createAcgCard(
	template: HTMLTemplateElement,
	relation: DynamicAcgRelation,
) {
	const href = acgOfficialHref(relation.source, relation.id);
	if (!href || typeof relation.title !== "string" || !relation.title.trim())
		return null;
	const card = template.content.firstElementChild?.cloneNode(true);
	if (!(card instanceof HTMLElement)) return null;
	const main = card.querySelector<HTMLAnchorElement>(".dynamic-acg-main");
	const title = card.querySelector<HTMLElement>("[data-acg-title]");
	const source = card.querySelector<HTMLElement>("[data-acg-source]");
	if (!main || !title || !source) return null;
	const label = relation.source === "bangumi" ? "bangumiLabel" : "vndbLabel";
	main.href = href;
	title.textContent = relation.title;
	source.textContent = source.dataset[label] ?? "";
	for (const [selector, value] of [
		["[data-acg-badge]", relation.badge],
		["[data-acg-status]", relation.statusText],
		["[data-acg-score]", relation.score],
	] as const) {
		const field = card.querySelector<HTMLElement>(selector);
		if (!field || typeof value !== "string" || !value.trim()) continue;
		field.textContent = value;
		const wrapper = field.closest<HTMLElement>(".dynamic-acg-score") ?? field;
		wrapper.hidden = false;
	}
	const list = card.querySelector<HTMLAnchorElement>(".dynamic-acg-list-link");
	const listLabel = list?.querySelector<HTMLElement>("[data-acg-list-label]");
	if (
		list &&
		listLabel &&
		isAcgCollectionHref(relation.source, relation.collectionHref)
	) {
		list.href = relation.collectionHref;
		listLabel.textContent = listLabel.dataset[label] ?? "";
		list.hidden = false;
	}
	const cover = card.querySelector<HTMLImageElement>("img[data-no-gallery]");
	const placeholder = card.querySelector<HTMLElement>(
		"[data-acg-cover-placeholder]",
	);
	if (cover && placeholder && isAcgCover(relation.source, relation.cover)) {
		cover.classList.toggle(
			"dynamic-acg-cover-blur",
			relation.nsfwBlur === true,
		);
		cover.src = relation.cover;
		cover.hidden = false;
		placeholder.hidden = true;
	}
	return card;
}

function fillRelations(fragment: DocumentFragment, entry: DynamicEntry) {
	const container = fragment.querySelector<HTMLElement>(
		"[data-dynamic-relations]",
	);
	const card = fragment.querySelector<HTMLTemplateElement>(
		"[data-dynamic-relation-card]",
	);
	const acgTemplate = fragment.querySelector<HTMLTemplateElement>(
		"[data-dynamic-acg-template]",
	);
	if (!container || !card || !hasPrerendered || !Array.isArray(entry.relations))
		return;

	for (const relation of entry.relations) {
		if (relation?.kind === "acg") {
			const acgCard = acgTemplate && createAcgCard(acgTemplate, relation);
			if (acgCard) container.append(acgCard);
			continue;
		}
		if (
			(relation?.kind !== "post" && relation?.kind !== "gallery") ||
			typeof relation.id !== "string" ||
			typeof relation.title !== "string"
		)
			continue;

		// Rebuild the local URL from the ID so API data cannot set an arbitrary href.
		const segments = relation.id.split("/");
		if (
			segments.some(
				(part) => !part || part === "." || part === ".." || part.includes("\\"),
			) ||
			(relation.kind === "gallery" && segments.length !== 1)
		)
			continue;
		const path = segments
			.map((part) => encodeURIComponent(part.toWellFormed()))
			.join("/");
		const route = relation.kind === "post" ? "posts" : "gallery";
		const link = card.content.querySelector("a")?.cloneNode(true);
		if (!(link instanceof HTMLAnchorElement)) continue;
		link.href = url(`/${route}/${path}/`);
		link.querySelectorAll("[data-relation-icon]").forEach((icon) => {
			if (icon.getAttribute("data-relation-icon") !== relation.kind)
				icon.remove();
		});
		const kind = link.querySelector<HTMLElement>(".dynamic-relation-kind");
		const title = link.querySelector<HTMLElement>(".dynamic-relation-title");
		if (kind)
			kind.textContent =
				relation.kind === "post"
					? (kind.dataset.postLabel ?? "")
					: (kind.dataset.galleryLabel ?? "");
		if (title) title.textContent = relation.title;

		if (relation.kind === "gallery" && typeof relation.cover === "string") {
			const cover = URL.parse(relation.cover, window.location.origin);
			if (
				cover &&
				(cover.protocol === "https:" ||
					cover.origin === window.location.origin) &&
				!cover.username &&
				!cover.password
			) {
				const image = document.createElement("img");
				image.src = cover.href;
				image.alt = "";
				image.loading = "lazy";
				image.decoding = "async";
				image.referrerPolicy = "no-referrer";
				image.dataset.noGallery = "";
				link.querySelector(".dynamic-relation-media")?.replaceChildren(image);
			}
		}
		container.append(link);
	}
	container.hidden = !container.childElementCount;
}

function createItem(entry: DynamicEntry) {
	if (!template) return null;
	const fragment = template.content.cloneNode(true) as DocumentFragment;
	const root = fragment.querySelector<HTMLElement>("[data-dynamic-entry]");
	if (!root) return null;
	fillRelations(fragment, entry);
	const anchorId = `dynamic-${encodeURIComponent(entry.id)}`;
	const permalink = dynamicPermalink(
		window.location.href,
		entry.id,
		entry.detailUrl,
	);
	root.id = anchorId;
	root.dataset.entryId = entry.id;
	if (entry.detailUrl) {
		root.dataset.clickable = "true";
	} else {
		delete root.dataset.clickable;
	}
	root.dataset.year = String(new Date(entry.published).getUTCFullYear());

	const author = root.querySelector<HTMLElement>("[data-dynamic-author]");
	if (author) {
		author.id = `${anchorId}-author`;
		root.querySelector("article")?.setAttribute("aria-labelledby", author.id);
	}
	root
		.querySelectorAll<HTMLAnchorElement>("[data-dynamic-permalink]")
		.forEach((link) => {
			link.href = permalink;
		});
	const time = root.querySelector<HTMLTimeElement>("[data-dynamic-time]");
	if (time) {
		const date = new Date(entry.published);
		const useLocalTimeZone =
			source.startsWith("http") || Boolean(memos?.enable);
		time.dateTime = date.toISOString();
		time.textContent = formatDynamicDate(date, { useLocalTimeZone });
		time.title = formatDynamicDateFull(date, {
			timezone,
			useLocalTimeZone,
		});
	}
	const location = root.querySelector<HTMLElement>("[data-dynamic-location]");
	if (location) {
		const locationText = entry.location?.trim();
		if (locationText) {
			const text = location.querySelector<HTMLElement>(
				"[data-dynamic-location-text]",
			);
			if (text) text.textContent = locationText;
			location.title = locationText;
			location.removeAttribute("hidden");
		} else {
			location.setAttribute("hidden", "");
		}
	}

	const content = root.querySelector<HTMLElement>("[data-dynamic-content]");
	if (content) {
		content.id = `${anchorId}-content`;
		content.innerHTML = entry.html;
		entry.images.forEach((image, index) => {
			const element = document.createElement("img");
			setImageSource(element, image, entry.images.length, index);
			content.append(element);
		});
		const gallery = root.querySelector<HTMLElement>("dynamic-gallery");
		if (gallery) gallery.dataset.sourceId = content.id;
	}

	const topicsList = root.querySelector<HTMLElement>(
		"[data-dynamic-topics-list]",
	);
	if (topicsList) {
		const topics = entry.topics ?? [];
		topicsList.replaceChildren(
			...topics.map((topic) => {
				const link = document.createElement("a");
				link.className = "dynamic-topic-chip";
				link.href = url(`/dynamic/?topic=${encodeURIComponent(topic)}`);
				link.dataset.dynamicTopicLink = topic;
				link.dataset.noSwup = "";
				link.textContent = `#${topic}`;
				return link;
			}),
		);
		topicsList.hidden = topics.length === 0;
	}

	const pinned = root.querySelector<HTMLElement>("[data-dynamic-pinned]");
	if (pinned) {
		if (entry.pinned) {
			pinned.removeAttribute("hidden");
		} else {
			pinned.setAttribute("hidden", "");
		}
	}

	const detailLink = root.querySelector<HTMLAnchorElement>(
		"[data-dynamic-detail-link]",
	);
	const decoration = root.querySelector<HTMLElement>(
		"[data-dynamic-decoration]",
	);
	if (entry.detailUrl) {
		if (detailLink) {
			detailLink.href = permalink;
			detailLink.removeAttribute("hidden");
		}
		decoration?.setAttribute("hidden", "");
	} else {
		if (detailLink) {
			detailLink.removeAttribute("href");
			detailLink.setAttribute("hidden", "");
		}
		decoration?.removeAttribute("hidden");
	}

	const like = root.querySelector<HTMLElement>("content-like");
	if (like) like.dataset.path = `/dynamic/${entry.id}`;

	const comments = root.querySelector<HTMLElement>("dynamic-inline-comments");
	if (comments) {
		if (showComments) {
			comments.dataset.src = `/dynamic/comments/?path=${encodeURIComponent(
				`/dynamic/${entry.id}/`,
			)}`;
		} else {
			comments.remove();
		}
	}

	bindCardInteractions(root, entry);
	return fragment;
}

async function renderItems(items: DynamicEntry[]) {
	await tick();
	if (!alive || !list || !template || ssrPageActive) return;
	list.replaceChildren();
	for (const entry of items) {
		const item = createItem(entry);
		if (item) list.append(item);
	}
	document.dispatchEvent(
		new CustomEvent("media:images-added", { detail: list }),
	);
	if (authAnchorAfterRender) {
		const card = findRenderedCard(authAnchorAfterRender);
		if (card) {
			authAnchorAfterRender = undefined;
			scrollToCard(card, true);
		}
	}
	if (restoreAnchorAfterRender) {
		restoreAnchorAfterRender = false;
		const index = findDynamicTarget(entries, new URL(window.location.href));
		const id = index !== null && index >= 0 ? entries[index].id : null;
		const card = findRenderedCard(id);
		if (card) scrollToCard(card);
	}
}

async function ensureEntriesLoaded(showSpinner = false): Promise<boolean> {
	if (entriesLoaded) return true;
	if (entriesLoadPromise) return entriesLoadPromise;

	if (showSpinner) loading = true;
	entriesLoadPromise = (async () => {
		try {
			let fetched: DynamicEntry[];
			if (memos?.enable) {
				const { fetchMemos } = await import("@/utils/memos-adapter");
				fetched = await fetchMemos(memos.apiUrl, { parent: memos.parent });
			} else {
				fetched = await fetchWithDedup<DynamicEntry[]>(source);
			}
			if (!alive) return false;
			entries = fetched;
			filtered = [...fetched];
			entriesLoaded = true;
			failed = false;
			populateYears();
			populateTopics();
			syncFilterUi();
			return true;
		} catch (error) {
			console.error("Failed to load dynamics", error);
			if (!hasPrerendered) failed = true;
			return false;
		} finally {
			entriesLoadPromise = null;
			loading = false;
		}
	})();

	return entriesLoadPromise;
}

async function goToPage(page: number) {
	if (!entriesLoaded) {
		const ok = await ensureEntriesLoaded();
		if (!ok) return;
	}
	ssrPageActive = false;
	currentPage = page;
	updateUrl(true, true);
	document
		.querySelector(".page-shell")
		?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function restoreAuthTarget(context: DynamicAuthReturn): Promise<boolean> {
	if (
		ssrPageActive &&
		context.page === 1 &&
		!context.search &&
		!context.topic &&
		!new URL(window.location.href).searchParams.has("topic") &&
		context.year === "all"
	) {
		const card = findRenderedCard(context.cardId);
		if (card) {
			scrollToCard(card, true);
			return true;
		}
	}
	if (!(await ensureEntriesLoaded(true)) || !alive) return false;
	if (!entries.some((entry) => entry.id === context.cardId)) return false;
	if (searchInput) searchInput.value = context.search;
	if (yearSelect) yearSelect.value = context.year;
	selectedTopic = context.topic ?? "";
	currentPage = context.page;
	applyFilters(false);
	let index = filtered.findIndex((entry) => entry.id === context.cardId);
	if (index < 0) {
		if (searchInput) searchInput.value = "";
		if (yearSelect) yearSelect.value = "all";
		selectedTopic = "";
		applyFilters(false);
		index = filtered.findIndex((entry) => entry.id === context.cardId);
	}
	authAnchorAfterRender = context.cardId;
	currentPage = Math.floor(index / itemsPerPage) + 1;
	updateUrl();
	return true;
}

$effect(() => {
	if (!templateReady || ssrPageActive || !entriesLoaded) return;
	void renderItems(pageEntries);
});

onMount(() => {
	registerDynamicGallery();
	registerDynamicInlineComments();
	const page = anchorEl.closest(".page-shell");
	list = page?.querySelector<HTMLElement>("[data-dynamic-feed-list]") ?? null;
	missingEl =
		page?.querySelector<HTMLElement>("[data-dynamic-link-missing]") ?? null;
	template =
		page?.querySelector<HTMLTemplateElement>("[data-dynamic-item-template]") ??
		null;
	templateReady = template !== null;
	searchInput =
		page?.querySelector<HTMLInputElement>("[data-dynamic-search]") ?? null;
	yearSelect =
		page?.querySelector<HTMLSelectElement>("[data-year-select]") ?? null;
	topicFilter =
		page?.querySelector<HTMLElement>("[data-dynamic-topics]") ?? null;
	resetButton =
		page?.querySelector<HTMLButtonElement>("[data-dynamic-filter-reset]") ??
		null;
	countEl =
		page?.querySelector<HTMLElement>("[data-dynamic-page-count]") ?? null;

	if (ssrPageActive && list) {
		list
			.querySelectorAll<HTMLElement>("[data-dynamic-entry]")
			.forEach((node) => {
				bindCardInteractions(node);
			});
	}

	const prewarm = () => {
		if (!entriesLoaded) void ensureEntriesLoaded();
	};
	const filter = async () => {
		const ok = await ensureEntriesLoaded();
		if (ok && alive) applyFilters();
	};
	const resetFilters = async () => {
		if (searchInput) searchInput.value = "";
		if (yearSelect) yearSelect.value = "all";
		selectedTopic = "";
		const ok = await ensureEntriesLoaded();
		if (ok && alive) applyFilters(true, true);
		else syncFilterUi();
	};
	const selectTopic = async (event: MouseEvent) => {
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey ||
			!(event.target instanceof Element)
		)
			return;
		const chip = event.target.closest<HTMLElement>(
			"[data-dynamic-topic], [data-dynamic-topics-list] [data-dynamic-topic-link]",
		);
		if (!chip) return;
		const topic =
			chip.dataset.dynamicTopic ?? chip.dataset.dynamicTopicLink ?? "";
		event.preventDefault();
		const previous = selectedTopic.toLocaleLowerCase();
		selectedTopic = topic.toLocaleLowerCase() === previous ? "" : topic;
		if ((await ensureEntriesLoaded()) && alive) applyFilters(true, true);
	};
	searchInput?.addEventListener("focus", prewarm, { passive: true });
	yearSelect?.addEventListener("focus", prewarm, { passive: true });
	yearSelect?.addEventListener("pointerenter", prewarm, { passive: true });
	searchInput?.addEventListener("input", filter);
	yearSelect?.addEventListener("change", filter);
	resetButton?.addEventListener("click", resetFilters);
	topicFilter?.addEventListener("click", selectTopic);
	list?.addEventListener("click", selectTopic);

	const handleNavigationTarget = async () => {
		const currentUrl = new URL(window.location.href);
		if (
			!currentUrl.searchParams.has("topic") &&
			tryLocateInPrerendered(currentUrl)
		)
			return;
		const hasTarget =
			currentUrl.searchParams.has("entry") ||
			currentUrl.hash.startsWith("#dynamic-");
		if (!hasTarget) return;
		const ok = await ensureEntriesLoaded();
		if (ok && alive) locateSharedEntry();
	};

	const hashChange = () => {
		if (!loading) void handleNavigationTarget();
	};
	const feedPath = window.location.pathname;
	const popState = () => {
		if (window.location.pathname === feedPath) void loadLocation(false);
	};
	window.addEventListener("popstate", popState);
	window.addEventListener("hashchange", hashChange);

	const loadLocation = async (initial: boolean) => {
		const initialUrl = new URL(window.location.href);
		const requestedPage = pageFromUrl(initialUrl);
		const hasTopic = initialUrl.searchParams.has("topic");
		const hasTarget =
			initialUrl.searchParams.has("entry") ||
			initialUrl.hash.startsWith("#dynamic-");
		const savedFilters = history.state?.dynamicFilters;
		const search = savedFilters?.search ?? "";
		const year = savedFilters?.year ?? "all";

		if (initial && hasPrerendered && !hasTopic && !search && year === "all") {
			if (hasTarget && tryLocateInPrerendered(initialUrl)) return;
			if (requestedPage === 1 && !hasTarget) return;
		}

		selectedTopic = initialUrl.searchParams.get("topic")?.trim() ?? "";
		syncFilterUi();
		if (searchInput) searchInput.value = search;
		if (
			!(await ensureEntriesLoaded(true)) ||
			!alive ||
			window.location.href !== initialUrl.href
		)
			return;
		if (yearSelect) yearSelect.value = year;
		currentPage = requestedPage;
		applyFilters(false);
		if (hasTarget) locateSharedEntry();
	};
	const init = async () => {
		const authTarget = consumeDynamicAuthReturn();
		if (authTarget && (await restoreAuthTarget(authTarget))) return;
		if (alive) await loadLocation(true);
	};
	void init();

	return () => {
		alive = false;
		shareRequest++;
		window.removeEventListener("popstate", popState);
		window.removeEventListener("hashchange", hashChange);
		searchInput?.removeEventListener("focus", prewarm);
		yearSelect?.removeEventListener("focus", prewarm);
		yearSelect?.removeEventListener("pointerenter", prewarm);
		searchInput?.removeEventListener("input", filter);
		yearSelect?.removeEventListener("change", filter);
		resetButton?.removeEventListener("click", resetFilters);
		topicFilter?.removeEventListener("click", selectTopic);
		list?.removeEventListener("click", selectTopic);
	};
});
</script>

<div bind:this={anchorEl} hidden></div>

{#if loading}
	<div class="page-loading card-base" role="status">
		<span class="page-loading-spinner" aria-hidden="true"></span>
		<p>{loadingText}</p>
	</div>
{:else if failed || (entriesLoaded && entries.length === 0 && !selectedTopic)}
	<div class="page-empty card-base">
		<p>{emptyText}</p>
	</div>
{:else if entriesLoaded && filtered.length === 0}
	<div class="page-no-results card-base">
		<p>{noResultsText}</p>
	</div>
{/if}

{#if targetMissing && !missingEl}<p class="page-no-results card-base" role="status">{linkMissingText}</p>{/if}
{#if shareError}<p role="status">{shareError}</p>{/if}
{#if SharePoster && selected}
 {#key selected}
  <SharePoster title="" author={authorName} description={selected.description} pubDate={selected.pubDate} coverImage={selected.image} avatar={selected.avatar} url={selected.url} {siteTitle} autoOpen hideTrigger dynamicMode dateUTC={!source.startsWith("http") && !memos?.enable} onclose={() => { selected = null; }} />
 {/key}
{/if}

{#if !loading && !failed}
	<ClientPagination
		totalItems={totalFilteredCount}
		{itemsPerPage}
		{currentPage}
		onPageChange={goToPage}
	/>
{/if}
