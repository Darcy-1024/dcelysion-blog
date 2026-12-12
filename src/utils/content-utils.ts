import { type CollectionEntry, getCollection } from "astro:content";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import { getCategoryUrl, getSeriesSlug } from "@utils/url-utils";

// // Retrieve posts and sort them by publication date
async function getRawSortedPosts() {
	const allBlogPosts = await getCollection("posts", ({ data }) => {
		return import.meta.env.PROD ? data.draft !== true : true;
	});

	const sorted = allBlogPosts.sort((a, b) => {
		// 首先按置顶状态排序，置顶文章在前
		if (a.data.pinned && !b.data.pinned) return -1;
		if (!a.data.pinned && b.data.pinned) return 1;

		// 如果置顶状态相同，则按发布日期排序
		const dateA = new Date(a.data.published).getTime();
		const dateB = new Date(b.data.published).getTime();
		return dateB - dateA || a.id.localeCompare(b.id);
	});
	return sorted;
}

export function getSortedPosts(): Promise<CollectionEntry<"posts">[]> {
	if (!import.meta.env.PROD) return getRawSortedPosts();
	sortedPosts ??= getRawSortedPosts();
	return sortedPosts;
}

type PostNeighbors = {
	nextSlug?: string;
	nextTitle?: string;
	prevSlug?: string;
	prevTitle?: string;
};

let sortedPosts: ReturnType<typeof getRawSortedPosts> | undefined;
let postsList: Promise<PostForList[]> | undefined;
let postNeighbors: Map<string, PostNeighbors> | undefined;
let seriesGroups: Promise<Map<string, PostForList[]>> | undefined;

export function getPostNeighbors(
	posts: CollectionEntry<"posts">[],
): Map<string, PostNeighbors> {
	if (import.meta.env.PROD && postNeighbors) return postNeighbors;
	const neighbors = new Map(
		posts.map((post, index) => {
			const next = posts[index - 1];
			const prev = posts[index + 1];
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
	if (import.meta.env.PROD) postNeighbors = neighbors;
	return neighbors;
}
export type PostForList = {
	id: string;
	data: Omit<CollectionEntry<"posts">["data"], "password" | "passwordHint">;
};

export function getPublicPostDescription(
	data: Pick<PostForList["data"], "encrypted" | "description">,
	excerpt = "",
): string {
	return data.encrypted ? "" : data.description || excerpt;
}

function toPostForList({ id, data }: CollectionEntry<"posts">): PostForList {
	const { password: _password, passwordHint: _hint, ...publicData } = data;
	return {
		id,
		data: { ...publicData, description: getPublicPostDescription(data) },
	};
}

export function getSortedPostsList(): Promise<PostForList[]> {
	const collect = async () => (await getSortedPosts()).map(toPostForList);
	if (!import.meta.env.PROD) return collect();
	postsList ??= collect();
	return postsList;
}

/**
 * 获取全部项目并按展示顺序排序
 * 排序规则：手动 order 降序（越大越靠前，未设置排最后）→ 发布时间降序 → 标题兜底
 * 注意：判断 order 是否设置必须用 !== undefined，否则 0 会被当作「未设置」排到最后
 */
export async function getSortedProjects(): Promise<
	CollectionEntry<"projects">[]
> {
	const allProjects = await getCollection("projects", ({ data }) => {
		return import.meta.env.PROD ? data.draft !== true : true;
	});

	return allProjects.sort((a, b) => {
		const ao = a.data.order;
		const bo = b.data.order;
		if (ao !== undefined && bo !== undefined) {
			if (ao !== bo) return bo - ao;
		} else if (ao === undefined && bo !== undefined) {
			return 1;
		} else if (ao !== undefined && bo === undefined) {
			return -1;
		}

		return (
			b.data.published.getTime() - a.data.published.getTime() ||
			a.data.title.localeCompare(b.data.title)
		);
	});
}

/**
 * 系列内排序：按 seriesOrder 升序，未设置者排最后；再按发布日期降序、标题兜底
 * 注意：判断 seriesOrder 是否设置必须用 !== undefined，否则 0 会被当作「未设置」排到最后
 */
function sortBySeriesOrder(a: PostForList, b: PostForList): number {
	const ao = a.data.seriesOrder;
	const bo = b.data.seriesOrder;
	if (ao !== undefined && bo !== undefined) {
		if (ao !== bo) return ao - bo;
	} else if (ao === undefined && bo !== undefined) {
		return 1;
	} else if (ao !== undefined && bo === undefined) {
		return -1;
	}
	// tiebreaker: 相同序号或都未设置时，按发布日期降序、标题兜底
	return (
		b.data.published.getTime() - a.data.published.getTime() ||
		a.data.title.localeCompare(b.data.title)
	);
}

async function collectSeriesGroups() {
	const groups = new Map<string, PostForList[]>();
	for (const post of await getSortedPostsList()) {
		const name = post.data.series.trim();
		if (!name) continue;
		const group = groups.get(name);
		if (group) group.push(post);
		else groups.set(name, [post]);
	}
	for (const posts of groups.values()) posts.sort(sortBySeriesOrder);
	return groups;
}

function getSeriesGroups() {
	if (!import.meta.env.PROD) return collectSeriesGroups();
	seriesGroups ??= collectSeriesGroups();
	return seriesGroups;
}

/**
 * 获取当前文章所属系列的全部文章（按系列序号排序）
 * 文章未设置 series 时返回 null（文章页不渲染系列导航盒）
 */
export async function getSeriesPosts(
	currentPost: CollectionEntry<"posts">,
): Promise<{
	seriesName: string;
	seriesSlug: string;
	posts: PostForList[];
	currentIndex: number;
	prevPost: PostForList | null;
	nextPost: PostForList | null;
} | null> {
	const seriesName = currentPost.data.series.trim();
	if (!seriesName) return null;

	const posts = (await getSeriesGroups()).get(seriesName) ?? [];

	const currentIndex = posts.findIndex((p) => p.id === currentPost.id);
	const prevPost = currentIndex > 0 ? posts[currentIndex - 1] : null;
	const nextPost =
		currentIndex >= 0 && currentIndex < posts.length - 1
			? posts[currentIndex + 1]
			: null;

	return {
		seriesName,
		seriesSlug: getSeriesSlug(seriesName),
		posts,
		currentIndex,
		prevPost,
		nextPost,
	};
}

export type Series = {
	name: string;
	slug: string;
	count: number;
	posts: PostForList[];
	latestUpdated: Date;
	description?: string;
};

/**
 * 获取全站所有系列（按文章中 series 字段分组，每组内部按系列序号排序）
 * 供 /series/ 总览页与 /series/[slug]/ 专题详情页使用
 */
export async function getSeriesList(): Promise<Series[]> {
	const seriesList: Series[] = [];
	for (const [name, posts] of await getSeriesGroups()) {
		const latestTime = posts.reduce((max, p) => {
			const t = (p.data.updated ?? p.data.published).getTime();
			return t > max ? t : max;
		}, 0);
		const firstDesc = posts.find(
			(p) => !p.data.draft && !p.data.encrypted && p.data.description.trim(),
		)?.data.description;
		seriesList.push({
			name,
			slug: getSeriesSlug(name),
			count: posts.length,
			posts,
			latestUpdated: new Date(latestTime || Date.now()),
			description: firstDesc,
		});
	}

	seriesList.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
	return seriesList;
}

export async function getSeriesBySlug(slug: string): Promise<Series | null> {
	const list = await getSeriesList();
	return list.find((s) => s.slug === slug) ?? null;
}
export type Tag = {
	name: string;
	count: number;
};

export async function getTagList(): Promise<Tag[]> {
	const allBlogPosts = await getCollection<"posts">("posts", ({ data }) => {
		return import.meta.env.PROD ? data.draft !== true : true;
	});

	const countMap: { [key: string]: number } = {};
	allBlogPosts.forEach((post: { data: { tags: string[] } }) => {
		post.data.tags.forEach((tag: string) => {
			if (!countMap[tag]) countMap[tag] = 0;
			countMap[tag]++;
		});
	});

	// sort tags
	const keys: string[] = Object.keys(countMap).sort((a, b) => {
		return a.toLowerCase().localeCompare(b.toLowerCase());
	});

	return keys.map((key) => ({ name: key, count: countMap[key] }));
}

export type Category = {
	name: string;
	count: number;
	url: string;
};

export async function getCategoryList(): Promise<Category[]> {
	const allBlogPosts = await getCollection<"posts">("posts", ({ data }) => {
		return import.meta.env.PROD ? data.draft !== true : true;
	});
	const count: { [key: string]: number } = {};
	allBlogPosts.forEach((post: { data: { category: string | null } }) => {
		if (!post.data.category) {
			const ucKey = i18n(I18nKey.uncategorized);
			count[ucKey] = count[ucKey] ? count[ucKey] + 1 : 1;
			return;
		}

		const categoryName =
			typeof post.data.category === "string"
				? post.data.category.trim()
				: String(post.data.category).trim();

		count[categoryName] = count[categoryName] ? count[categoryName] + 1 : 1;
	});

	const lst = Object.keys(count).sort((a, b) => {
		return (
			count[b] - count[a] || a.toLowerCase().localeCompare(b.toLowerCase())
		);
	});

	const ret: Category[] = [];
	for (const c of lst) {
		ret.push({
			name: c,
			count: count[c],
			url: getCategoryUrl(c),
		});
	}
	return ret;
}

/**
 * 对标题进行分词，支持中英文混合
 * 使用 Intl.Segmenter 对中文分词，英文按空格分词
 * 过滤标点和空白，英文统一小写
 */
function tokenizeTitle(title: string): Set<string> {
	const tokens = new Set<string>();
	const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
	for (const { segment, isWordLike } of segmenter.segment(title)) {
		if (!isWordLike) continue;
		tokens.add(segment.toLowerCase());
	}
	return tokens;
}

/**
 * 计算两个集合的 Jaccard 相似度
 */
function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
	if (a.size === 0 && b.size === 0) return 0;
	let intersection = 0;
	for (const item of a) {
		if (b.has(item)) intersection++;
	}
	const union = a.size + b.size - intersection;
	return union === 0 ? 0 : intersection / union;
}

/**
 * 获取相关文章推荐
 * 评分公式: totalScore = tagMatchScore + titleSimilarityScore + timeFreshnessScore + categoryBonus
 * - tagMatchScore (0-100): 标签 Jaccard 相似度 × 100
 * - titleSimilarityScore (0-100): 标题分词 Jaccard 相似度 × 100
 * - timeFreshnessScore (0-30): 6 个月半衰期指数衰减
 * - categoryBonus (0 or 10): 同分类加 10 分
 */
export async function getRelatedPosts(
	currentPost: CollectionEntry<"posts">,
	maxCount = 5,
): Promise<PostForList[]> {
	const allPosts = await getCollection<"posts">("posts", ({ data }) => {
		return import.meta.env.PROD ? data.draft !== true : true;
	});

	// 排除自身和加密文章
	const candidates = allPosts.filter(
		(p) => p.id !== currentPost.id && !p.data.encrypted,
	);

	const currentTags = new Set(currentPost.data.tags || []);
	const currentTokens = tokenizeTitle(currentPost.data.title);
	const currentCategory = currentPost.data.category || "";
	const now = Date.now();

	const scored = candidates.map((post) => {
		const postTags = new Set(post.data.tags || []);

		// tagMatchScore (0-100)
		const tagMatchScore = jaccardSimilarity(currentTags, postTags) * 100;

		// titleSimilarityScore (0-100)
		const postTokens = tokenizeTitle(post.data.title);
		const titleSimilarityScore =
			jaccardSimilarity(currentTokens, postTokens) * 100;

		// timeFreshnessScore (0-30): 6 个月半衰期
		const daysSincePublished =
			(now - new Date(post.data.published).getTime()) / (1000 * 60 * 60 * 24);
		const timeFreshnessScore =
			30 * Math.exp((-Math.LN2 * daysSincePublished) / 180);

		// categoryBonus (0 or 10)
		const postCategory = post.data.category || "";
		const categoryBonus =
			currentCategory && postCategory && currentCategory === postCategory
				? 10
				: 0;

		const totalScore =
			tagMatchScore + titleSimilarityScore + timeFreshnessScore + categoryBonus;

		return {
			post,
			totalScore,
			tagMatchScore,
			timeFreshnessScore,
			categoryBonus,
		};
	});

	// 按总分降序排列
	scored.sort((a, b) => b.totalScore - a.totalScore);

	// 优先取有标签匹配的
	const withTagMatch = scored.filter((s) => s.tagMatchScore > 0);
	const withoutTagMatch = scored.filter((s) => s.tagMatchScore === 0);

	const result: PostForList[] = [];

	for (const s of withTagMatch) {
		if (result.length >= maxCount) break;
		result.push(toPostForList(s.post));
	}

	// 不足时从剩余候选中按 timeFreshnessScore + categoryBonus 降序补充
	if (result.length < maxCount) {
		withoutTagMatch.sort(
			(a, b) =>
				b.timeFreshnessScore +
				b.categoryBonus -
				(a.timeFreshnessScore + a.categoryBonus),
		);
		for (const s of withoutTagMatch) {
			if (result.length >= maxCount) break;
			result.push(toPostForList(s.post));
		}
	}

	return result;
}
