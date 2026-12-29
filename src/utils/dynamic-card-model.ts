import type { ElementContent, RootContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import I18nKey from "../i18n/i18nKey";
import type { DynamicEntry, DynamicRelation } from "../types/dynamic";
import {
	acgOfficialHref,
	isAcgCollectionHref,
	isAcgCover,
} from "./content-relations";
import { formatDynamicDate, formatDynamicDateFull } from "./date-utils";
import { dynamicPermalink } from "./dynamic-share";
import { replaceWalineEmojiWithAlt } from "./waline-emoji";

export const bilibiliDirectivePattern: RegExp = /::bilibili\{([^}]*)\}/g;

type SummaryFormat = "html" | "markdown" | "sidebar" | "share";
const htmlTagPattern = /<[^>]+>/g;
const shareLineBreaks = new Set(["br", "p", "div", "li", "blockquote"]);

function summaryNodeText(
	node: RootContent | ElementContent,
	share: boolean,
): string {
	if (node.type === "text") return node.value;
	if (node.type !== "element") return "";
	const { properties, tagName } = node;
	if (properties.dataBilibiliCard !== undefined) return "";
	if (share) {
		if (
			tagName === "script" ||
			tagName === "style" ||
			tagName === "img" ||
			properties.dataTqCopyIgnore !== undefined ||
			(properties.dataTqEngineBreak !== undefined &&
				properties.dataTqEngineBreak !== "MandatoryBreak")
		)
			return "";
		if (properties.dataTqSrc !== undefined) {
			return properties.dataTqHardBreak === undefined
				? String(properties.dataTqSrc)
				: "";
		}
	}
	const text = node.children
		.map((child) => summaryNodeText(child, share))
		.join("");
	return share && shareLineBreaks.has(tagName) ? `${text}\n` : text;
}

export function extractDynamicSummary(
	source: string,
	{ format = "html", limit }: { format?: SummaryFormat; limit?: number } = {},
): string {
	// Sidebar API cards and share posters preserve whitespace from rendered HTML.
	if (format === "sidebar" || format === "share") {
		return fromHtml(source, { fragment: true })
			.children.map((node) => summaryNodeText(node, format === "share"))
			.join("")
			.trim()
			.slice(0, limit);
	}

	const markdown = format === "markdown";
	const stripped = (
		markdown
			? replaceWalineEmojiWithAlt(source)
					.replace(bilibiliDirectivePattern, " ")
					.replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
					.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
			: source
	).replace(htmlTagPattern, " ");
	const text = markdown
		? stripped
				.replace(/(?<![\p{L}\p{N}])#/gu, " ")
				.replace(/[>*_`~[\]()-]/g, " ")
		: stripped
				.replace(/&nbsp;/gi, " ")
				.replace(/&amp;/gi, "&")
				.replace(/&lt;/gi, "<")
				.replace(/&gt;/gi, ">")
				.replace(/&quot;/gi, '"')
				.replace(/&#39;/gi, "'");
	return text.replace(/\s+/g, " ").trim().slice(0, limit);
}

function getDynamicImageSizes(imageCount: number, index: number): string {
	if (imageCount === 1) {
		return "(max-width: 48rem) calc(100vw - 5.75rem), 36rem";
	}
	if (imageCount === 3 && index === 0) {
		return "(max-width: 48rem) calc((100vw - 6rem) * 0.6667), 28rem";
	}
	if (imageCount === 5) {
		return index === 0
			? "(max-width: 48rem) calc((100vw - 6rem) / 2), 21rem"
			: "(max-width: 48rem) calc((100vw - 6.75rem) / 4), 10.5rem";
	}
	if (imageCount === 2 || imageCount === 4) {
		return "(max-width: 48rem) calc((100vw - 6rem) / 2), 14rem";
	}
	return "(max-width: 48rem) calc((100vw - 6.5rem) / 3), 14rem";
}

type ResolvePath = (path: string) => string;
const rootPath: ResolvePath = (path) => path;

function visibleText(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

export type DynamicAcgRelationView = Extract<
	DynamicRelation,
	{ kind: "acg" }
> & {
	readonly href: string;
	readonly sourceLabel: "bangumiLabel" | "vndbLabel";
	readonly collectionHref: string | undefined;
	readonly cover: string | undefined;
	readonly badge: string | undefined;
	readonly statusText: string | undefined;
	readonly score: string | undefined;
	readonly nsfwBlur: boolean;
};

export type DynamicLocalRelationView = {
	readonly kind: "post" | "gallery";
	readonly title: string;
	readonly href: string;
	readonly icon:
		| "material-symbols:article-outline"
		| "material-symbols:photo-library";
	readonly labelKey: I18nKey;
	readonly labelField: "postLabel" | "galleryLabel";
	readonly cover: string | undefined;
};

export type DynamicRelationView =
	| DynamicAcgRelationView
	| DynamicLocalRelationView;

function toDynamicRelationView(
	relation: DynamicRelation,
	resolvePath: ResolvePath,
	origin?: string,
): DynamicRelationView | undefined {
	if (relation?.kind === "acg") {
		const href = acgOfficialHref(relation.source, relation.id);
		if (!href || !visibleText(relation.title)) return;
		return {
			...relation,
			href,
			sourceLabel: relation.source === "bangumi" ? "bangumiLabel" : "vndbLabel",
			collectionHref: isAcgCollectionHref(
				relation.source,
				relation.collectionHref,
			)
				? relation.collectionHref
				: undefined,
			cover: isAcgCover(relation.source, relation.cover)
				? relation.cover
				: undefined,
			badge: visibleText(relation.badge),
			statusText: visibleText(relation.statusText),
			score: visibleText(relation.score),
			nsfwBlur: relation.nsfwBlur === true,
		} as const;
	}
	if (
		(relation?.kind !== "post" && relation?.kind !== "gallery") ||
		typeof relation.id !== "string" ||
		typeof relation.title !== "string"
	)
		return;

	// Derive local links from IDs even when the entry came from an external API.
	const segments = relation.id.split("/");
	if (
		segments.some(
			(part) => !part || part === "." || part === ".." || part.includes("\\"),
		) ||
		(relation.kind === "gallery" && segments.length !== 1)
	)
		return;
	const path = segments
		.map((part) => encodeURIComponent(part.toWellFormed()))
		.join("/");
	const post = relation.kind === "post";
	const cover =
		relation.kind === "gallery" && typeof relation.cover === "string"
			? URL.parse(relation.cover, origin)
			: null;
	return {
		kind: relation.kind,
		title: relation.title,
		href: resolvePath(`/${post ? "posts" : "gallery"}/${path}/`),
		icon: post
			? "material-symbols:article-outline"
			: "material-symbols:photo-library",
		labelKey: post
			? I18nKey.dynamicRelationPost
			: I18nKey.dynamicRelationGallery,
		labelField: post ? "postLabel" : "galleryLabel",
		cover:
			cover &&
			(cover.protocol === "https:" || cover.origin === origin) &&
			!cover.username &&
			!cover.password &&
			relation.kind === "gallery"
				? relation.cover
				: undefined,
	} as const;
}

type DynamicCardSource = Pick<DynamicEntry, "id" | "published"> &
	Partial<Omit<DynamicEntry, "id" | "published" | "searchText">>;

interface DynamicCardOptions {
	surface?: "feed" | "detail" | "sidebar";
	resolvePath?: ResolvePath;
	origin?: string;
	pageUrl?: string;
	timezone?: string;
	useLocalTimeZone?: boolean;
	summaryFormat?: "html" | "sidebar";
	showComments?: boolean;
	commentPath?: string;
}

export interface DynamicCardImageView {
	src: string;
	previewSrc: string | undefined;
	originalSrc: string;
	srcset: string | undefined;
	sizes: string | undefined;
	width: number | undefined;
	height: number | undefined;
	alt: string;
	title: string | undefined;
}

export interface DynamicCardTopicView {
	topic: string;
	href: string;
	label: string;
}

export interface DynamicCardModel {
	id: string;
	anchorId: string;
	contentId: string;
	detailUrl: string | undefined;
	permalink: string;
	year: string;
	datetime: string;
	dateText: string;
	dateTitle: string;
	pinned: boolean;
	location: string;
	html: string;
	summary: string;
	hasImage: boolean;
	images: DynamicCardImageView[];
	topics: DynamicCardTopicView[];
	relations: DynamicRelationView[];
	likePath: string;
	commentSrc: string;
}

export function toDynamicCardModel(
	entry: DynamicCardSource,
	{
		surface = "feed",
		resolvePath = rootPath,
		origin,
		pageUrl,
		timezone,
		useLocalTimeZone,
		summaryFormat,
		showComments = true,
		commentPath,
	}: DynamicCardOptions = {},
): DynamicCardModel {
	const encodedId = encodeURIComponent(entry.id);
	const anchorId = `dynamic-${encodedId}`;
	const detailUrl = entry.detailUrl || undefined;
	const date = new Date(entry.published);
	const images = entry.images ?? [];
	const discussionPath = commentPath || `/dynamic/${entry.id}/`;
	const permalink =
		surface === "feed" && pageUrl
			? dynamicPermalink(pageUrl, entry.id, detailUrl)
			: (detailUrl ??
				(surface === "detail"
					? `#${anchorId}`
					: surface === "sidebar"
						? resolvePath(`/dynamic/#dynamic-${entry.id}`)
						: resolvePath(`/dynamic/?entry=${encodedId}`)));
	return {
		id: entry.id,
		anchorId,
		contentId: `${anchorId}-content`,
		detailUrl,
		permalink,
		year: String(date.getUTCFullYear()),
		datetime: date.toISOString(),
		dateText: formatDynamicDate(date, { useLocalTimeZone }),
		dateTitle: formatDynamicDateFull(date, { timezone, useLocalTimeZone }),
		pinned: Boolean(entry.pinned),
		location: entry.location?.trim() || "",
		html: entry.html ?? "",
		summary:
			surface === "sidebar"
				? extractDynamicSummary(entry.html ?? "", { format: summaryFormat })
				: "",
		hasImage: images.length > 0,
		images: images.map(({ src, preview, alt, title }, index) => ({
			src: preview?.src || src,
			previewSrc: preview?.src,
			originalSrc: src,
			srcset: preview?.srcSet,
			sizes: preview ? getDynamicImageSizes(images.length, index) : undefined,
			width: preview?.width,
			height: preview?.height,
			alt,
			title,
		})),
		topics: (entry.topics ?? []).map((topic) => ({
			topic,
			href: resolvePath(`/dynamic/?topic=${encodeURIComponent(topic)}`),
			label: `#${topic}`,
		})),
		relations: (Array.isArray(entry.relations) ? entry.relations : []).flatMap(
			(relation) => toDynamicRelationView(relation, resolvePath, origin) ?? [],
		),
		likePath: discussionPath.replace(/\/$/, ""),
		commentSrc:
			showComments && (surface !== "detail" || commentPath)
				? `/dynamic/comments/?path=${encodeURIComponent(discussionPath)}`
				: "",
	};
}
