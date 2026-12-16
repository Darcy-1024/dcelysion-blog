import { getCollection } from "astro:content";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dynamicConfig } from "@/config/dynamicConfig";
import {
	type BangumiCategory,
	externalSources,
} from "@/config/externalSources";
import { isRouteEnabled, pageRegistry } from "@/config/pageRegistry";
import { siteConfig } from "@/config/siteConfig";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type { CollectionType } from "@/types/bangumi";
import type { DynamicAcgRelation, DynamicRelation } from "@/types/dynamic";
import { publicGallery } from "@/utils/automatic-gallery";
import {
	acgOfficialHref,
	buildContentRelations,
	isAcgCover,
	isPublicRelationPost,
	type RelatedDynamic,
	relationOrigins,
	selectBangumiAcgItems,
	selectVndbAcgItems,
} from "@/utils/content-relations";
import { dynamicDetailPath } from "@/utils/dynamic-share";
import { dynamicPlainText, dynamicSlug } from "@/utils/dynamic-utils";
import { readExternalSnapshot } from "@/utils/external-snapshots";
import {
	getAlbumCover,
	getGalleryPreviewAsset,
	scanAlbumPhotos,
} from "@/utils/gallery-utils";
import { url } from "@/utils/url-utils";
import { getVndbStatusText, normalizeVndbLabel } from "@/utils/vndb-utils";

export function isLocalDynamicSource(): boolean {
	if (dynamicConfig.memos?.enable) return false;
	const configured = dynamicConfig.apiUrl?.trim();
	return !configured || configured === "/api/dynamic.json";
}

const bangumiCategoryLabels: Record<BangumiCategory, I18nKey> = {
	book: I18nKey.bangumiCategoryBook,
	anime: I18nKey.bangumiCategoryAnime,
	music: I18nKey.bangumiCategoryMusic,
	game: I18nKey.bangumiCategoryGame,
	real: I18nKey.bangumiCategoryReal,
};

const bangumiStatusLabels = {
	book: [
		I18nKey.bangumiStatusBookWish,
		I18nKey.bangumiStatusBookRead,
		I18nKey.bangumiStatusBookReading,
	],
	music: [
		I18nKey.bangumiStatusMusicWish,
		I18nKey.bangumiStatusMusicListened,
		I18nKey.bangumiStatusMusicListening,
	],
	game: [
		I18nKey.bangumiStatusGameWish,
		I18nKey.bangumiStatusGamePlayed,
		I18nKey.bangumiStatusGamePlaying,
	],
	anime: [
		I18nKey.bangumiStatusWish,
		I18nKey.bangumiStatusWatched,
		I18nKey.bangumiStatusWatching,
	],
};

function bangumiStatus(
	category: BangumiCategory,
	type: CollectionType,
): string {
	if (type === 4) return i18n(I18nKey.bangumiStatusOnHold);
	if (type === 5) return i18n(I18nKey.bangumiStatusDropped);
	return i18n(
		bangumiStatusLabels[category === "real" ? "anime" : category][type - 1],
	);
}

function localAcgCover(
	source: DynamicAcgRelation["source"],
	...covers: (string | undefined)[]
): string | undefined {
	return covers.find(
		(cover) =>
			isAcgCover(source, cover) &&
			existsSync(join(process.cwd(), "public", cover)),
	);
}

function bangumiRelations(): DynamicAcgRelation[] {
	const result = readExternalSnapshot("bangumi");
	if (result.status !== "ready") return [];
	return selectBangumiAcgItems(
		result.snapshot.data,
		externalSources.bangumi,
	).flatMap(({ category, item, nsfwBlur }) => {
		const { subject } = item;
		const id = String(item.subject_id);
		const href = acgOfficialHref("bangumi", id);
		const originalTitle = subject.name.trim();
		const title = subject.name_cn.trim() || originalTitle;
		if (!href || !title) return [];
		const { medium, common, small, large } = subject.images;
		return [
			{
				kind: "acg",
				source: "bangumi",
				id,
				href,
				title,
				originalTitle:
					originalTitle && originalTitle !== title ? originalTitle : undefined,
				cover: localAcgCover("bangumi", medium, common, small, large),
				statusText: bangumiStatus(category, item.type),
				score: subject.score > 0 ? String(subject.score) : undefined,
				badge: i18n(bangumiCategoryLabels[category]),
				collectionHref: url(`/bangumi/#${category}`),
				nsfwBlur: nsfwBlur || undefined,
			},
		];
	});
}

function vndbRelations(): DynamicAcgRelation[] {
	const result = readExternalSnapshot("vndb");
	if (result.status !== "ready") return [];
	return selectVndbAcgItems(
		result.snapshot.data,
		externalSources.vndb.nsfw,
	).flatMap(({ item, nsfwBlur }) => {
		const { vn } = item;
		const id = vn.id.toLowerCase();
		const href = acgOfficialHref("vndb", id);
		const originalTitle = vn.title?.trim();
		const title = vn.alttitle?.trim() || originalTitle;
		if (!href || !title) return [];
		const labels = item.labels.map(({ label }) => ({
			label,
			key: normalizeVndbLabel(label),
		}));
		const status =
			labels.find(({ key }) =>
				["wishlist", "playing", "finished", "stalled", "dropped"].includes(key),
			) ?? labels.find(({ key }) => key !== "voted");
		const score = item.vote ?? vn.rating;
		return [
			{
				kind: "acg",
				source: "vndb",
				id,
				href,
				title,
				originalTitle: originalTitle !== title ? originalTitle : undefined,
				cover: localAcgCover("vndb", vn.image?.url, vn.image?.thumbnail),
				statusText: getVndbStatusText(status?.key ?? "unknown", status?.label),
				score: score == null ? undefined : String(score),
				collectionHref: url("/vndb/"),
				nsfwBlur: nsfwBlur || undefined,
			},
		];
	});
}

async function buildIndex(): Promise<ReturnType<typeof buildContentRelations>> {
	const dynamicEnabled =
		isRouteEnabled(pageRegistry.dynamic.path, siteConfig.pages) &&
		isLocalDynamicSource();
	const galleryEnabled = isRouteEnabled(
		pageRegistry.gallery.path,
		siteConfig.pages,
	);
	const bangumiEnabled =
		dynamicEnabled &&
		isRouteEnabled(pageRegistry.bangumi.path, siteConfig.pages);
	const vndbEnabled =
		dynamicEnabled && isRouteEnabled(pageRegistry.vndb.path, siteConfig.pages);
	const [posts, dynamics, gallery] = await Promise.all([
		dynamicEnabled
			? getCollection("posts", ({ data }) => isPublicRelationPost(data))
			: [],
		dynamicEnabled ? getCollection("dynamic", ({ data }) => !data.draft) : [],
		dynamicEnabled && galleryEnabled ? publicGallery() : undefined,
	]);
	const publicGalleryConfig = gallery && {
		...gallery,
		albums: gallery.albums.filter((album) => !album.password?.trim()),
	};
	return buildContentRelations({
		dynamicEnabled,
		galleryEnabled,
		bangumiEnabled,
		vndbEnabled,
		acgItems: [
			...(bangumiEnabled ? bangumiRelations() : []),
			...(vndbEnabled ? vndbRelations() : []),
		],
		origins: relationOrigins(siteConfig.site_url),
		posts: posts.map(({ id, data }) => {
			const slug = id.replace(/\.mdx?$/i, "");
			const path = slug.split("/").map(encodeURIComponent).join("/");
			return {
				id: slug,
				title: data.title,
				href: url(`/posts/${path}/`),
				date: data.published.toISOString(),
				summary: data.summary?.trim() || data.description.trim() || undefined,
				sourceDynamics: data.sourceDynamics,
				draft: data.draft,
				encrypted: data.encrypted,
				password: data.password,
			};
		}),
		dynamics: dynamics.map((entry) => {
			const id = dynamicSlug(entry.id);
			return {
				id,
				href: url(dynamicDetailPath(id)),
				published: entry.data.published.getTime(),
				summary: dynamicPlainText(entry).slice(0, 140),
				draft: entry.data.draft,
				body: entry.body,
				refs: entry.data.refs,
			};
		}),
		albums:
			publicGalleryConfig?.albums.map((album) => {
				const photos = scanAlbumPhotos(album.id, publicGalleryConfig);
				const cover = getAlbumCover(album, photos, publicGalleryConfig);
				return {
					id: album.id,
					title: album.name,
					href: url(`/gallery/${encodeURIComponent(album.id)}/`),
					cover:
						getGalleryPreviewAsset(cover, publicGalleryConfig)?.src ||
						cover ||
						undefined,
					photoCount: photos.length,
				};
			}) ?? [],
	});
}

let index: ReturnType<typeof buildIndex> | undefined;
function getIndex(): ReturnType<typeof buildIndex> {
	if (!import.meta.env.PROD) return buildIndex();
	index ??= buildIndex();
	return index;
}

export async function getDynamicRelationsMap(): Promise<
	ReadonlyMap<string, DynamicRelation[]>
> {
	return (await getIndex()).dynamicRelations;
}

export async function getDynamicRelationsForEntry(
	id: string,
): Promise<DynamicRelation[]> {
	return (await getDynamicRelationsMap()).get(dynamicSlug(id)) ?? [];
}

export async function getPostRelatedDynamics(
	postId: string,
): Promise<RelatedDynamic[]> {
	return (
		(await getIndex()).postRelatedDynamics.get(
			postId.replace(/\.mdx?$/i, ""),
		) ?? []
	);
}
