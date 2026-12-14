import { protectedWallpaper } from "../shared/configuration.js";
import { type Media, mediaMarker } from "../shared/media.js";

export type AlbumView = {
	verified: boolean;
	photos: { src: string; sources: string[] }[];
};

export function avifMarker(media: Media) {
	if (media.original.mime === "image/avif")
		return { marker: mediaMarker(media.id), object: media.original };
	if (media.preview?.mime === "image/avif")
		return { marker: mediaMarker(media.id, "preview"), object: media.preview };
	throw new Error("转换结果不是 AVIF，请重新选择图片");
}

export function collectionAsset(url: string, blogOrigin: string) {
	const resolved = protectedWallpaper(url);
	if (resolved.startsWith("/api/library/") || !resolved.startsWith("/"))
		return resolved;
	try {
		return blogOrigin ? new URL(resolved, blogOrigin).href : "";
	} catch {
		return "";
	}
}

export const imageAccept = ".avif,.webp,.png,.jpg,.jpeg,.gif";
export const musicAccept = ".mp3,.flac,.wav";
export function wallpaperDownload(url: string) {
	const local = protectedWallpaper(url);
	if (local.startsWith("/api/library/")) return local;
	if (!/^https:\/\//u.test(local)) return "";
	const path = new URL(local).pathname;
	const match =
		/\/([a-f0-9-]{36})\/(original|preview)-[a-f0-9]{64}\.avif$/u.exec(path);
	return match ? `/api/library/${match[1]}/${match[2]}` : "";
}

export const fileTitle = (file: File) => file.name.replace(/\.[^.]*$/u, "");
export const timeLabel = (value: number) =>
	Number.isFinite(value) && value >= 0
		? [Math.floor(value / 60), Math.floor(value % 60)]
				.map((part) => String(part).padStart(2, "0"))
				.join(":")
		: "—";
