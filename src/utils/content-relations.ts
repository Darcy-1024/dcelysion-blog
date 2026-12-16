import type { Element, Text } from "hast";
import { fromHtml } from "hast-util-from-html";
import { Marked, type Token } from "marked";
import {
	type BangumiCategory,
	bangumiSubjectTypes,
	type ExternalSources,
	externalSources,
} from "../config/externalSources";
import type { UserSubjectCollection } from "../types/bangumi";
import type { DynamicAcgRelation, DynamicRelation } from "../types/dynamic";
import type { VndbUlistEntry } from "../types/vndb";
import { filterNsfw, isBangumiNsfw, isVndbNsfw } from "./nsfw-utils";

const voidTags = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

function createRelationLexer(): Marked {
	return new Marked({
		extensions: [
			{
				name: "dynamicContainerDirective",
				level: "block",
				start(source) {
					const next = source.search(/\n {0,3}:{3,}[\w-]+(?=[\s[{]|$)/);
					return next < 0 ? undefined : next + 1;
				},
				tokenizer(source) {
					const opening = /^ {0,3}(:{3,})[\w-]+(?=[\s[{]|$)[^\n]*(?:\n|$)/.exec(
						source,
					);
					if (!opening) return;
					const body = source.slice(opening[0].length);
					const closing = new RegExp(
						`^ {0,3}:{${opening[1].length},}[ \\t]*(?:\\n|$)`,
						"m",
					).exec(body);
					const raw = closing
						? source.slice(
								0,
								opening[0].length + closing.index + closing[0].length,
							)
						: source;
					return { type: "dynamicContainerDirective", raw };
				},
			},
			{
				name: "dynamicDirective",
				level: "inline",
				start: (source) => source.search(/:{1,3}[\w-]+[[{]/),
				tokenizer(source) {
					const match =
						/^:{1,3}[\w-]+(\[(?:\\.|[^\]\\])*\])?(\{(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^{}"'])*\})?/.exec(
							source,
						);
					if (match && (match[1] || match[2])) {
						return { type: "dynamicDirective", raw: match[0] };
					}
				},
			},
		],
	});
}

let lexer: Marked | undefined;

export function extractRelationLinks(markdown: string): string[] {
	const links: string[] = [];
	function visit(tokens: Token[], html: string[] = []): void {
		for (const token of tokens) {
			switch (token.type) {
				case "html": {
					if (token.block) break;
					const tag = /^<(\/?)([a-z][\w-]*)(?=[\s/>])/i.exec(token.raw);
					if (!tag) break;
					const name = tag[2].toLowerCase();
					if (tag[1]) {
						const index = html.lastIndexOf(name);
						if (index >= 0) html.length = index;
					} else if (!voidTags.has(name) && !token.raw.endsWith("/>")) {
						html.push(name);
					}
					break;
				}
				case "link":
					if (!html.length) links.push(token.href);
					break;
				case "paragraph":
				case "heading":
				case "blockquote":
					if (token.tokens) visit(token.tokens);
					break;
				case "text":
				case "strong":
				case "em":
				case "del":
					if (token.tokens) visit(token.tokens, html);
					break;
				case "list":
					for (const item of token.items) visit(item.tokens);
					break;
				case "table":
					for (const cell of [...token.header, ...token.rows.flat()])
						visit(cell.tokens);
					break;
			}
		}
	}

	lexer ??= createRelationLexer();
	visit(lexer.lexer(markdown));
	return links;
}

export function relationOrigins(siteUrl: string): ReadonlySet<string> {
	const site = new URL(siteUrl);
	const origins = new Set<string>();
	if (site.protocol === "https:" || site.protocol === "http:") {
		origins.add(site.origin);
		if (site.origin === "https://blog.dcelysion.cn")
			origins.add("https://blog.elysion.moe");
	}
	return origins;
}

type RelationTarget = Pick<
	Exclude<DynamicRelation, DynamicAcgRelation>,
	"kind" | "id"
>;

export function parseRelationTarget(
	href: string,
	origins: ReadonlySet<string>,
): RelationTarget | null {
	const input = href.trim();
	if (input.includes("\\") || input.startsWith("//")) return null;
	try {
		if (
			Array.from(decodeURIComponent(input)).some(
				(char) => char.charCodeAt(0) < 32,
			)
		)
			return null;
		let rawPath = input;
		if (!input.startsWith("/")) {
			const absolute = /^https?:\/\/[^/?#]+(\/[^?#]*)/i.exec(input);
			if (!absolute) return null;
			const { origin, username, password } = new URL(input);
			if (!origins.has(origin) || username || password) return null;
			rawPath = absolute[1];
		}
		const path = decodeURIComponent(rawPath.split(/[?#]/, 1)[0]);
		if (path.includes("\\")) return null;
		const match = /^\/(posts|gallery)\/(.+?)\/?$/.exec(path);
		if (!match) return null;
		const kind = match[1] === "posts" ? "post" : "gallery";
		const id = kind === "post" ? match[2].replace(/\.mdx?$/i, "") : match[2];
		const segments = id.split("/");
		if (
			(kind === "gallery" && segments.length !== 1) ||
			segments.some((part) => !part || part === "." || part === "..")
		)
			return null;
		return { kind, id };
	} catch {
		return null;
	}
}

type AcgSource = DynamicAcgRelation["source"];
type AcgTarget = Pick<DynamicAcgRelation, "source" | "id">;
interface AcgTargetOptions {
	subjectBaseUrl?: string;
	vnBaseUrl?: string;
}

function configuredAcgHost(base?: string): string | undefined {
	const parsed = base && URL.parse(base);
	if (
		parsed &&
		/^https?:$/.test(parsed.protocol) &&
		!parsed.username &&
		!parsed.password
	)
		return parsed.hostname;
}

export function parseAcgTarget(
	href: string,
	options: AcgTargetOptions = {
		subjectBaseUrl: externalSources.bangumi.subjectBaseUrl,
		vnBaseUrl: externalSources.vndb.vnBaseUrl,
	},
): AcgTarget | null {
	const input = href.trim();
	if (
		input.includes("\\") ||
		[...input].some((char) => char.charCodeAt(0) < 32)
	)
		return null;
	const absolute = /^https?:\/\/([^/?#]+)(\/[^?#]*)/i.exec(input);
	if (!absolute || /[@%\s]/.test(absolute[1])) return null;
	const parsed = URL.parse(input);
	if (!parsed || parsed.username || parsed.password || parsed.port) return null;
	const { hostname } = parsed;
	const bangumi = /^\/subject\/(\d+)\/?$/.exec(absolute[2]);
	if (
		bangumi &&
		(["bgm.tv", "bangumi.tv", "chii.in"].includes(hostname) ||
			hostname === configuredAcgHost(options.subjectBaseUrl))
	)
		return { source: "bangumi", id: bangumi[1] };
	const vndb = /^\/(v\d+)\/?$/i.exec(absolute[2]);
	if (
		vndb &&
		(hostname === "vndb.org" ||
			hostname === configuredAcgHost(options.vnBaseUrl))
	)
		return { source: "vndb", id: vndb[1].toLowerCase() };
	return null;
}

export function acgOfficialHref(
	source: unknown,
	id: unknown,
): string | undefined {
	if (typeof id !== "string") return;
	if (source === "bangumi" && /^\d+$/.test(id))
		return `https://bgm.tv/subject/${id}`;
	if (source === "vndb" && /^v\d+$/.test(id)) return `https://vndb.org/${id}`;
}

export function isAcgCover(source: unknown, cover: unknown): cover is string {
	return (
		typeof cover === "string" &&
		(source === "bangumi" || source === "vndb") &&
		cover.startsWith(`/images/external/${source}/`) &&
		/^\/images\/external\/(?:bangumi|vndb)\/[a-f0-9]{64}\.webp$/.test(cover)
	);
}

export function isAcgCollectionHref(
	source: AcgSource,
	href: unknown,
): href is string {
	if (typeof href !== "string") return false;
	if (source === "vndb") return href === "/vndb/";
	return /^\/bangumi\/(?:#(?:book|anime|music|game|real))?$/.test(href);
}

export function selectBangumiAcgItems(
	data: Partial<Record<BangumiCategory, UserSubjectCollection[]>>,
	config: Pick<ExternalSources["bangumi"], "categories" | "nsfw">,
): {
	category: BangumiCategory;
	item: UserSubjectCollection;
	nsfwBlur: boolean;
}[] {
	return (Object.keys(bangumiSubjectTypes) as BangumiCategory[]).flatMap(
		(category) =>
			config.categories[category]
				? filterNsfw(data[category] ?? [], config.nsfw, isBangumiNsfw)
						.filter(
							({ subject }) => subject.type === bangumiSubjectTypes[category],
						)
						.map((item) => ({
							category,
							item,
							nsfwBlur: config.nsfw === "blur" && isBangumiNsfw(item),
						}))
				: [],
	);
}

export function selectVndbAcgItems(
	data: VndbUlistEntry[],
	mode: ExternalSources["vndb"]["nsfw"],
): { item: VndbUlistEntry; nsfwBlur: boolean }[] {
	return filterNsfw(data, mode, isVndbNsfw).map((item) => ({
		item,
		nsfwBlur: mode === "blur" && isVndbNsfw(item),
	}));
}

function acgKey({ source, id }: AcgTarget): string {
	return `${source}:${id}`;
}

export function compactStandaloneAcgLinks(
	html: string,
	acgItems: readonly DynamicAcgRelation[],
): string {
	if (!acgItems.length) return html;
	const items = new Map(acgItems.map((item) => [acgKey(item), item]));
	const fragments: string[] = [];
	let cursor = 0;
	for (const node of fromHtml(html, { fragment: true }).children) {
		if (node.type !== "element" || node.tagName !== "p" || !node.position)
			continue;
		const children = node.children.filter(
			(child) => child.type !== "text" || child.value.trim(),
		);
		const [link] = children;
		if (
			children.length !== 1 ||
			link.type !== "element" ||
			link.tagName !== "a"
		)
			continue;
		const { href } = link.properties;
		if (typeof href !== "string") continue;
		const target = parseAcgTarget(href);
		const item = target && items.get(acgKey(target));
		if (!item) continue;
		const label = acgLinkText(link)?.trim();
		if (
			!label ||
			(label !== href && label !== item.title && label !== item.originalTitle)
		)
			continue;
		const { start, end } = node.position;
		if (start.offset === undefined || end.offset === undefined) continue;
		fragments.push(html.slice(cursor, start.offset));
		cursor = end.offset;
	}
	return cursor ? fragments.join("") + html.slice(cursor) : html;
}

function acgLinkText(node: Element | Text): string | undefined {
	if (node.type === "text") return node.value;
	const parts = [];
	for (const child of node.children) {
		if (
			child.type === "comment" ||
			(child.type === "element" &&
				!["em", "strong", "span", "code", "del"].includes(child.tagName))
		)
			return;
		const text = acgLinkText(child);
		if (text === undefined) return;
		parts.push(text);
	}
	return parts.join("");
}

export function isPublicRelationPost(post: {
	draft?: boolean;
	encrypted?: boolean;
	password?: string;
}): boolean {
	return (
		post.draft !== true && post.encrypted !== true && !post.password?.trim()
	);
}

type RelationPost = Omit<Extract<DynamicRelation, { kind: "post" }>, "kind"> & {
	draft?: boolean;
	encrypted?: boolean;
	password?: string;
	sourceDynamics?: readonly string[];
};
type RelationAlbum = Omit<
	Extract<DynamicRelation, { kind: "gallery" }>,
	"kind"
> & {
	password?: string;
};
type RelationDynamic = {
	id: string;
	published: number;
	href: string;
	summary: string;
	draft?: boolean;
	body?: string;
	refs?: readonly string[];
};

export type RelatedDynamic = Pick<
	RelationDynamic,
	"id" | "published" | "href" | "summary"
> & { relation: "source" | "mention" };

interface RelationInput {
	posts: readonly RelationPost[];
	dynamics: readonly RelationDynamic[];
	albums: readonly RelationAlbum[];
	origins: ReadonlySet<string>;
	dynamicEnabled?: boolean;
	galleryEnabled?: boolean;
	acgItems?: readonly DynamicAcgRelation[];
	bangumiEnabled?: boolean;
	vndbEnabled?: boolean;
}

interface RelationIndex {
	dynamicRelations: Map<string, DynamicRelation[]>;
	postRelatedDynamics: Map<string, RelatedDynamic[]>;
}

export function buildContentRelations({
	posts,
	dynamics,
	albums,
	origins,
	dynamicEnabled = true,
	galleryEnabled = true,
	acgItems = [],
	bangumiEnabled = true,
	vndbEnabled = true,
}: RelationInput): RelationIndex {
	const dynamicRelations = new Map<string, DynamicRelation[]>();
	const postRelatedDynamics = new Map<string, RelatedDynamic[]>();
	if (!dynamicEnabled) return { dynamicRelations, postRelatedDynamics };

	const publicPosts = posts.filter(isPublicRelationPost);
	const postTargets = new Map<string, DynamicRelation>(
		publicPosts.map(({ id, title, href, date, summary }) => [
			id,
			{ kind: "post", id, title, href, date, summary },
		]),
	);
	const galleryTargets = new Map<string, DynamicRelation>(
		(galleryEnabled ? albums : [])
			.filter((album) => !album.password?.trim())
			.map(({ id, title, href, cover, photoCount }) => [
				id,
				{ kind: "gallery", id, title, href, cover, photoCount },
			]),
	);
	const acgTargets = new Map(
		acgItems
			.filter(({ source }) =>
				source === "bangumi" ? bangumiEnabled : vndbEnabled,
			)
			.map((item) => [acgKey(item), item]),
	);
	const publicDynamics = new Map(
		dynamics
			.filter(({ draft }) => draft !== true)
			.map((entry) => [entry.id, entry]),
	);

	function relatedDynamic(
		{ id, published, href, summary }: RelationDynamic,
		relation: RelatedDynamic["relation"],
	): RelatedDynamic {
		return { id, published, href, summary, relation };
	}

	const sources = new Map<string, Set<string>>();
	for (const { id, sourceDynamics } of publicPosts) {
		const sourceIds = new Set(
			sourceDynamics?.filter((id) => publicDynamics.has(id)),
		);
		sources.set(id, sourceIds);
		const related: RelatedDynamic[] = [];
		for (const sourceId of sourceIds) {
			const entry = publicDynamics.get(sourceId);
			if (entry) related.push(relatedDynamic(entry, "source"));
		}
		if (related.length) postRelatedDynamics.set(id, related);
	}

	const newestFirst = [...publicDynamics.values()].sort(
		(a, b) => b.published - a.published,
	);
	for (const entry of newestFirst) {
		const relations = new Set<DynamicRelation>();
		for (const href of [
			...extractRelationLinks(entry.body ?? ""),
			...(entry.refs ?? []),
		]) {
			const target = parseRelationTarget(href, origins);
			if (!target) {
				const acg = acgTargets.size && parseAcgTarget(href);
				const relation = acg && acgTargets.get(acgKey(acg));
				if (relation) relations.add(relation);
				continue;
			}
			const relation = (
				target.kind === "post" ? postTargets : galleryTargets
			).get(target.id);
			if (!relation || relations.has(relation)) continue;
			relations.add(relation);
			if (target.kind === "post" && !sources.get(target.id)?.has(entry.id)) {
				const related = postRelatedDynamics.get(target.id) ?? [];
				related.push(relatedDynamic(entry, "mention"));
				postRelatedDynamics.set(target.id, related);
			}
		}
		if (relations.size) dynamicRelations.set(entry.id, [...relations]);
	}
	return { dynamicRelations, postRelatedDynamics };
}
