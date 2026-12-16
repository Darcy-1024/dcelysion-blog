export interface RecommendationPost {
	id: string;
	data: {
		title: string;
		published: Date;
		draft?: boolean;
		encrypted?: boolean;
		tags?: readonly string[];
		category?: string | null;
		series?: string;
		seriesOrder?: number;
		related?: readonly string[];
		recommend?: boolean;
	};
}

export interface RecommendationPlan<Post extends RecommendationPost> {
	items: { post: Post; tier: "manual" | "related" | "explore" }[];
	headingKind: "furtherReading" | "continueReading" | "browseMore";
}

export type PostNeighbors = {
	nextSlug?: string;
	nextTitle?: string;
	prevSlug?: string;
	prevTitle?: string;
};

function compareNewest(a: RecommendationPost, b: RecommendationPost): number {
	return (
		b.data.published.getTime() - a.data.published.getTime() ||
		a.id.localeCompare(b.id)
	);
}

export function getChronologicalPostNeighbors(
	posts: readonly RecommendationPost[],
): Map<string, PostNeighbors> {
	const chronological = posts
		.filter(({ data }) => data.category?.trim() !== "公告")
		.sort(compareNewest);
	return new Map(
		chronological.map((post, index) => {
			const next = chronological[index - 1];
			const prev = chronological[index + 1];
			return [
				post.id,
				{
					nextSlug: next?.id,
					nextTitle: next?.data.title,
					prevSlug: prev?.id,
					prevTitle: prev?.data.title,
				},
			];
		}),
	);
}

export function compareSeriesOrder(
	a: RecommendationPost,
	b: RecommendationPost,
): number {
	const aOrder = a.data.seriesOrder ?? Number.POSITIVE_INFINITY;
	const bOrder = b.data.seriesOrder ?? Number.POSITIVE_INFINITY;
	if (aOrder !== bOrder) return aOrder - bOrder;
	return (
		b.data.published.getTime() - a.data.published.getTime() ||
		a.data.title.localeCompare(b.data.title)
	);
}

function normalizeId(id: string): string {
	return id
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.replace(/\.mdx?$/i, "");
}

function normalizeTags(tags: readonly string[] = []): Set<string> {
	return new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean));
}

const titleSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const titleStopWords = new Set(
	`the an and or but of in on at to for from with as by is are was were be been being it its this that these those
	you your he she we they them our their can could would should has have had will what how when where which who why about not than then
	我们 我們 他们 他們 它们 它們 一个 一個 这个 這個 那个 那個 以及 因为 因為 所以 如果 不是 还是 還是 可以 什么 什麼 如何 为什么 為什麼`.split(
		/\s+/,
	),
);

function tokenizeTitle(title: string): Set<string> {
	const tokens = new Set<string>();
	for (const { segment, isWordLike } of titleSegmenter.segment(title)) {
		const word = segment.toLowerCase();
		if (
			isWordLike &&
			word.length > 1 &&
			/\p{L}/u.test(word) &&
			!titleStopWords.has(word)
		) {
			tokens.add(word);
		}
	}
	return tokens;
}

function countShared(a: Set<string>, b: Set<string>): number {
	let shared = 0;
	for (const token of a) {
		if (b.has(token)) shared++;
	}
	return shared;
}

function explorationScore(
	currentId: string,
	post: RecommendationPost,
	latestPublished: number,
): number {
	let hash = 2166136261;
	const seed = `${currentId}\0${normalizeId(post.id)}`;
	for (let index = 0; index < seed.length; index++) {
		hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619);
	}
	// Mix the hash so similar IDs do not cluster in exploration results.
	hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
	hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
	const random = ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32;
	const ageInDays =
		(latestPublished - post.data.published.getTime()) / 86400000;
	return random + 0.15 * Math.exp((-Math.LN2 * ageInDays) / 180);
}

function itemLimit(availableCount: number): number {
	if (availableCount < 2) return availableCount;
	if (availableCount < 5) return 2;
	if (availableCount < 8) return 3;
	return 4;
}

export function planPostRecommendations<Post extends RecommendationPost>(
	currentPost: RecommendationPost,
	candidates: readonly Post[],
	excludeIds: ReadonlySet<string> = new Set(),
): RecommendationPlan<Post> {
	const currentId = normalizeId(currentPost.id);
	const excludedIds = new Set(Array.from(excludeIds, normalizeId));
	excludedIds.add(currentId);
	const publicPosts = new Map<string, Post>();
	for (const post of candidates) {
		const id = normalizeId(post.id);
		if (
			id &&
			!post.data.draft &&
			!post.data.encrypted &&
			!publicPosts.has(id)
		) {
			publicPosts.set(id, post);
		}
	}

	const items: RecommendationPlan<Post>["items"] = [];
	for (const reference of currentPost.data.related ?? []) {
		const id = normalizeId(reference);
		const post = publicPosts.get(id);
		if (!post || excludedIds.has(id)) continue;
		items.push({ post, tier: "manual" });
		excludedIds.add(id);
	}

	const automaticPosts = Array.from(publicPosts).filter(
		([id, { data }]) =>
			!excludedIds.has(id) &&
			data.recommend !== false &&
			(data.category?.trim() !== "公告" || data.recommend === true),
	);
	const limit = itemLimit(items.length + automaticPosts.length);
	if (items.length >= limit) {
		return {
			items: items.slice(0, limit),
			headingKind: limit ? "furtherReading" : "browseMore",
		};
	}

	const seriesPositions = new Map<string, number>();
	const series = currentPost.data.series?.trim();
	if (series) {
		const seriesPosts: RecommendationPost[] = [...publicPosts.values()].filter(
			(post) =>
				normalizeId(post.id) !== currentId &&
				post.data.series?.trim() === series,
		);
		seriesPosts.push(currentPost);
		seriesPosts
			.sort((a, b) => compareSeriesOrder(a, b) || a.id.localeCompare(b.id))
			.forEach((post, index) => {
				seriesPositions.set(normalizeId(post.id), index);
			});
	}
	const currentPosition = seriesPositions.get(currentId) ?? 0;
	const currentTags = normalizeTags(currentPost.data.tags);
	const currentCategory = currentPost.data.category?.trim();
	const currentTitle = tokenizeTitle(currentPost.data.title);
	const latestPublished = automaticPosts.reduce(
		(latest, [, post]) => Math.max(latest, post.data.published.getTime()),
		Number.NEGATIVE_INFINITY,
	);
	const ranked = automaticPosts.map(([id, post]) => {
		const position = seriesPositions.get(id);
		if (position !== undefined) {
			return {
				post,
				priority: 4,
				score: -Math.abs(position - currentPosition),
				tiebreak: -position,
			};
		}
		const tags = normalizeTags(post.data.tags);
		const commonTags = countShared(currentTags, tags);
		if (commonTags) {
			return {
				post,
				priority: 3,
				score: commonTags,
				tiebreak: commonTags / (currentTags.size + tags.size - commonTags),
			};
		}
		if (currentCategory && currentCategory === post.data.category?.trim()) {
			return { post, priority: 2, score: 0, tiebreak: 0 };
		}
		const title = tokenizeTitle(post.data.title);
		const commonTitleWords = countShared(currentTitle, title);
		if (commonTitleWords) {
			return {
				post,
				priority: 1,
				score:
					commonTitleWords /
					(currentTitle.size + title.size - commonTitleWords),
				tiebreak: 0,
			};
		}
		return {
			post,
			priority: 0,
			score: explorationScore(currentId, post, latestPublished),
			tiebreak: 0,
		};
	});
	ranked.sort(
		(a, b) =>
			b.priority - a.priority ||
			b.score - a.score ||
			b.tiebreak - a.tiebreak ||
			compareNewest(a.post, b.post),
	);
	for (const { post, priority } of ranked.slice(0, limit - items.length)) {
		items.push({ post, tier: priority > 0 ? "related" : "explore" });
	}

	const hasExplore = items.some(({ tier }) => tier === "explore");
	return {
		items,
		headingKind: hasExplore
			? items[0]?.tier === "explore"
				? "browseMore"
				: "continueReading"
			: "furtherReading",
	};
}
