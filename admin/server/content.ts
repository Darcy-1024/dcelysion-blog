import { lstat, readFile, realpath } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { glob } from "glob";
import matter from "gray-matter";
import { marked } from "marked";
import { nowPhotos } from "../../src/utils/now-photos.js";

import { contentIdentity } from "../shared/identity.js";

import { pathName } from "./executor.js";
import { inside } from "./paths.js";

export type ContentKind = "posts" | "dynamic";
export type ContentItem = {
	id: string;
	slug: string;
	thumbnail?: string;
	photos?: ReturnType<typeof nowPhotos>;
	title: string;
	published: string;
	publishedDate: string;
	draft: boolean;
	protected?: boolean;
	url: string;
	commentPath: string;
	description: string;
	tags: string[];
	category: string;
	format: "md" | "mdx";
};
export type ContentPage = {
	items: ContentItem[];
	total: number;
	page: number;
	pageSize: number;
	pages: number;
	uniqueSlugMatch?: ContentItem;
};
export type ContentQuery = {
	kind: ContentKind;
	search: string;
	status: "all" | "published" | "draft";
	page: number;
	pageSize: number;
	slugs?: readonly string[];
	selectedSlugs?: readonly string[];
	hasPhotos?: boolean;
};

export const dynamicMediaDirectory = "src/content/dynamic/images";
const dynamicMediaTypes = new Map([
	[".avif", "image/avif"],
	[".gif", "image/gif"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".png", "image/png"],
	[".svg", "image/svg+xml"],
	[".webp", "image/webp"],
]);

export function dynamicMediaType(path: string): string | undefined {
	return dynamicMediaTypes.get(extname(path).toLowerCase());
}

function dynamicThumbnail(body: string): string | undefined {
	let source: string | undefined;
	marked.walkTokens(marked.lexer(body), (token) => {
		if (token.type === "image") source ??= token.href;
	});
	if (!source) return undefined;
	try {
		if (source.startsWith("https://")) {
			const url = new URL(source);
			if (!url.username && !url.password) return source;
		}
		if (source.startsWith("./images/")) {
			const path = pathName(
				decodeURIComponent(source.slice("./images/".length)),
			);
			if (dynamicMediaType(path))
				return `/api/content/dynamic-media?${new URLSearchParams({ path })}`;
		}
	} catch {
		// Invalid or out-of-scope image paths have no thumbnail.
	}
	return undefined;
}

export async function contentInventory(
	contentRoot: string,
	kind: ContentKind,
): Promise<ContentItem[]> {
	const folder = resolve(contentRoot, "src", "content", kind);
	const realFolder = await realpath(folder);
	if (!inside(await realpath(contentRoot), realFolder))
		throw new Error("内容目录越界");
	const names = await glob(kind === "posts" ? "**/*.{md,mdx}" : "**/*.md", {
		cwd: folder,
		nodir: true,
		follow: false,
	});
	const items: ContentItem[] = [];
	for (const name of names) {
		const full = resolve(folder, name);
		if (
			!inside(folder, full) ||
			!(await lstat(full)).isFile() ||
			!inside(realFolder, await realpath(full))
		) {
			throw new Error(`内容文件越界或不是常规文件：${name}`);
		}
		const ext = extname(name).toLowerCase();
		if (ext !== ".md" && !(kind === "posts" && ext === ".mdx"))
			throw new Error(`内容扩展名无效：${name}`);
		let data: Record<string, unknown>;
		let body: string;
		let publishedDate: string;
		let source: string;
		try {
			source = await readFile(full, "utf8");
			const parsed = matter(source);
			data = parsed.data;
			body = parsed.content;
			publishedDate =
				/^published:\s*['"]?(\d{4}-\d{2}-\d{2})/mu.exec(parsed.matter)?.[1] ||
				"";
		} catch (error) {
			throw new Error(`解析内容失败：${name}`, { cause: error });
		}
		const date =
			data.published instanceof Date
				? data.published
				: new Date(String(data.published ?? ""));
		if (!Number.isFinite(date.getTime()))
			throw new Error(`published 无效：${name}`);
		publishedDate ||= date.toISOString().slice(0, 10);
		if (kind === "posts" && typeof data.title !== "string")
			throw new Error(`title 无效：${name}`);
		if (data.draft != null && typeof data.draft !== "boolean")
			throw new Error(`draft 无效：${name}`);
		const id = name.replaceAll("\\", "/");
		const slug = contentIdentity(id, source).id;
		const plain = body
			.replace(/<[^>]*>|!\[[^\]]*\]\([^)]*\)|[#*_`>[\]]/gu, " ")
			.replace(/\s+/gu, " ")
			.trim();
		const title =
			kind === "posts"
				? String(data.title)
				: plain.slice(0, 72) || "（无文字动态）";
		const item: ContentItem = {
			id,
			slug,
			...(kind === "dynamic" ? { thumbnail: dynamicThumbnail(body) } : {}),
			...(kind === "dynamic" &&
			!data.draft &&
			!data.encrypted &&
			data.password === undefined
				? { photos: nowPhotos(body) }
				: {}),
			commentPath: kind === "posts" ? `/posts/${slug}/` : `/dynamic/${slug}/`,
			title,
			published: date.toISOString(),
			publishedDate,
			draft: data.draft === true,
			...(data.encrypted || data.password !== undefined
				? { protected: true }
				: {}),
			url:
				kind === "posts"
					? `/posts/${slug}/`
					: `/dynamic/#dynamic-${slug.replace(/[^a-zA-Z0-9_-]/gu, "-")}`,
			description:
				kind === "posts" ? String(data.description || "") : plain.slice(0, 150),
			tags: Array.isArray(data.tags)
				? data.tags.filter((tag): tag is string => typeof tag === "string")
				: [],
			category: typeof data.category === "string" ? data.category : "",
			format: ext === ".mdx" ? "mdx" : "md",
		};
		items.push(item);
	}
	return items;
}

export async function listContent(
	contentRoot: string,
	query: ContentQuery,
): Promise<ContentPage> {
	const items = await contentInventory(contentRoot, query.kind);
	const search = query.search.trim().toLocaleLowerCase();
	const slugs = new Set(query.slugs);
	const selectedSlugs = new Set(query.selectedSlugs);
	const filtered = items
		.filter(
			(item) =>
				(!slugs.size || slugs.has(item.slug)) &&
				(query.status === "all" ||
					(item.draft ? "draft" : "published") === query.status) &&
				(!query.hasPhotos || (item.photos?.length ?? 0) > 0) &&
				(!search ||
					[
						item.title,
						item.id,
						item.slug,
						item.description,
						item.category,
						...item.tags,
					]
						.join(" ")
						.toLocaleLowerCase()
						.includes(search)),
		)
		.sort(
			(a, b) =>
				b.published.localeCompare(a.published) || a.id.localeCompare(b.id),
		);
	const slugMatches =
		search && query.kind === "dynamic"
			? filtered.filter(
					(item) =>
						!selectedSlugs.has(item.slug) &&
						item.slug.toLocaleLowerCase().includes(search),
				)
			: [];
	const exactMatch = slugMatches.filter(
		(item) => item.slug.toLocaleLowerCase() === search,
	);
	const uniqueSlugMatch =
		exactMatch.length === 1
			? exactMatch[0]
			: slugMatches.length === 1
				? slugMatches[0]
				: undefined;
	return {
		items: filtered.slice(
			(query.page - 1) * query.pageSize,
			query.page * query.pageSize,
		),
		total: filtered.length,
		page: query.page,
		pageSize: query.pageSize,
		pages: Math.ceil(filtered.length / query.pageSize),
		...(uniqueSlugMatch ? { uniqueSlugMatch } : {}),
	};
}
