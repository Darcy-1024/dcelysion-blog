import { getImage } from "astro:assets";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
	galleryManifestSchema,
	legacyWallpaperPath,
} from "@/config/contracts/manifests";
import { galleryConfig } from "@/config/galleryConfig";
import manifest from "@/config/manifests/gallery.json";
import distribution from "@/config/manifests/media-distribution.json";
import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type { GalleryAlbum, GalleryConfig } from "@/types/galleryConfig";
import {
	type AlbumEntry,
	articleImages,
	type PhotoReference,
	projectAlbum,
	publicImage,
} from "./album-projection";
import { getSortedPosts, hasPublicPostContent } from "./content-utils";
import { loadLocalImage } from "./schema-image";
import { getFileDirFromPath } from "./url-utils";

const known = new Map<string, string>();
const publicOriginals = new Map<string, string>();
for (const entry of distribution.entries) {
	if (!entry.mime.startsWith("image/")) continue;
	for (const url of [entry.defaultUrl, entry.sources.r2, entry.sources.tencent])
		known.set(url, entry.sha256);
}
for (const album of galleryConfig.albums) {
	if (album.password) continue;
	for (const photo of album.photos ?? []) {
		if (photo.sha256 && photo.original.startsWith("https://"))
			publicOriginals.set(photo.sha256, photo.original);
	}
}
async function collect() {
	const refs: PhotoReference[] = [];
	const wallpaperImages = new Set<string>();
	async function add(
		src: string,
		source: string,
		base: string,
		sha256?: string,
	) {
		if (!publicImage(src)) return;
		if (src.startsWith("/") || src.startsWith("https://")) {
			refs.push({ src, source, sha256: known.get(src) || sha256 });
			return src;
		}
		const relative = path.posix.normalize(path.posix.join(base, src));
		if (
			!legacyWallpaperPath.test(relative) &&
			!relative.startsWith("content/posts/")
		)
			return;
		const digest = await readFile(path.join("src", relative))
			.then((bytes) => createHash("sha256").update(bytes).digest("hex"))
			.catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return undefined;
				throw error;
			});
		if (!digest) return;
		const existing = publicOriginals.get(digest);
		if (existing) {
			refs.push({ src: existing, source, sha256: digest });
			return existing;
		}
		const image = await loadLocalImage(relative, "");
		if (!image) return;
		const display = await getImage({
			src: image,
			width: Math.min(1200, image.width),
			format: "webp",
			quality: 55,
		});
		refs.push({ src: display.src, source, sha256: digest });
		return display.src;
	}
	const walls = galleryManifestSchema.parse(manifest).wallpapers || [];
	for (const wall of walls) {
		if (wall.kind !== "image" || wall.removed) continue;
		const src = await add(
			wall.original,
			i18n(I18nKey.galleryWallpaper),
			"",
			wall.sha256,
		);
		if (src) wallpaperImages.add(src);
	}
	const wallpaperRefCount = refs.length;
	for (const post of (await getSortedPosts()).filter(hasPublicPostContent)) {
		const base = getFileDirFromPath(
			(post.filePath || "").replaceAll("\\", "/"),
		);
		for (const src of articleImages(post))
			await add(src, post.data.title, base);
	}
	return {
		photos: projectAlbum(refs),
		wallpaperImages,
		hasArticleImages: refs.length > wallpaperRefCount,
	};
}
let result: ReturnType<typeof collect> | undefined;
function automaticGallery(): ReturnType<typeof collect> {
	if (!import.meta.env.PROD) return collect();
	result ??= collect();
	return result;
}

export async function automaticPhotos(): Promise<AlbumEntry[]> {
	return (await automaticGallery()).photos;
}

export async function publicGallery(): Promise<
	GalleryConfig & { sources: Map<string, string>; wallpaperImages: Set<string> }
> {
	const { photos, wallpaperImages, hasArticleImages } =
		await automaticGallery();
	const tags = [];
	if (wallpaperImages.size) tags.push("壁纸");
	if (hasArticleImages) tags.push("插画");
	if (photos.length > 1) tags.push("合集");
	const album: GalleryAlbum = {
		id: "automatic",
		name: i18n(I18nKey.galleryAutomatic),
		tags,
		photos: photos.map(({ src }, i) => ({ id: `auto-${i}`, original: src })),
	};
	if (galleryConfig.albums.some((a) => a.id === album.id))
		throw new Error(
			"相册标识 automatic 已占用，请保留原相册地址并调整自动相册标识",
		);
	return {
		...galleryConfig,
		albums: [...galleryConfig.albums, album],
		wallpaperImages,
		sources: new Map(photos.map((p) => [p.src, p.sources.join(" · ")])),
	};
}
