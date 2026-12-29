import { type CollectionEntry, getCollection } from "astro:content";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import { encryptedCreationMetadata } from "@utils/post-creation-meta";
import {
	compareSeriesOrder,
	type PostNeighbors,
	planPostRecommendations,
} from "@utils/post-recommendations";
import { getCategoryUrl, getSeriesSlug } from "@utils/url-utils";

export function isPublishedPost({
	data,
}: {
	data: { draft?: boolean };
}): boolean {
	return data.draft !== true;
}

type PostContentVisibility = {
	draft?: boolean;
	encrypted?: boolean;
};

export function hasPublicPostContent(post: {
	data: PostContentVisibility;
}): boolean {
	return isPublishedPost(post) && !post.data.encrypted;
}

export function canExportPostFullText(post: {
	data: PostContentVisibility & { llmExclude?: boolean };
}): boolean {
	return hasPublicPostContent(post) && post.data.llmExclude !== true;
}

function getPostsForSite() {
	return getCollection(
		"posts",
		(post) => !import.meta.env.PROD || isPublishedPost(post),
	);
}

// // Retrieve posts and sort them by publication date
async function getRawSortedPosts() {
	const allBlogPosts = await getPostsForSite();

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
		data: {
			...publicData,
			...(data.encrypted ? encryptedCreationMetadata : {}),
			description: getPublicPostDescription(data),
		},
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

async function collectSeriesGroups() {
	const groups = new Map<string, PostForList[]>();
	for (const post of await getSortedPostsList()) {
		const name = post.data.series.trim();
		if (!name) continue;
		const group = groups.get(name);
		if (group) group.push(post);
		else groups.set(name, [post]);
	}
	for (const posts of groups.values()) posts.sort(compareSeriesOrder);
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
			return Number.isNaN(t) ? max : Math.max(t, max);
		}, 0);
		const firstDesc = posts.find(
			(post) => hasPublicPostContent(post) && post.data.description.trim(),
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
	const allBlogPosts = await getPostsForSite();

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
	const allBlogPosts = await getPostsForSite();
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

export async function getRelatedPosts(
	currentPost: CollectionEntry<"posts">,
	maxCount = 5,
): Promise<PostForList[]> {
	const { items } = planPostRecommendations(
		currentPost,
		(await getSortedPostsList()).filter(hasPublicPostContent),
	);
	return items
		.filter(({ tier }) => tier !== "explore")
		.slice(0, Math.max(0, maxCount))
		.map(({ post }) => post);
}
