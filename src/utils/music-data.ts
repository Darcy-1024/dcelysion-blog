import { createHash } from "node:crypto";
import { musicPlayerConfig } from "../config/musicConfig";
import type { MusicPlayerConfig } from "../types/musicConfig";
import { normalizeCoverKey } from "./color/palette";
import { existingMusicCoverPreview } from "./music-cover-preview";
import { url } from "./url-utils";

type MusicDataAsset = { hash: string; url: string; body: string };

export function createMusicDataAsset(
	config: MusicPlayerConfig,
	resolveUrl: (path: string) => string,
): MusicDataAsset | null {
	if (config.mode !== "local") return null;

	const localPlaylist = (config.local?.playlist ?? []).map((song) => {
		const preview =
			song.cover &&
			existingMusicCoverPreview(
				config.local?.coverPalettes?.[normalizeCoverKey(song.cover)]
					?.fingerprint,
			);
		return {
			...(song.id ? { id: song.id } : {}),
			name: song.name,
			artist: song.artist,
			url: resolveUrl(song.url),
			alacUrl: song.alacUrl ? resolveUrl(song.alacUrl) : undefined,
			pic: song.cover ? resolveUrl(song.cover) : undefined,
			preview: preview ? resolveUrl(preview) : undefined,
			lrc: song.lrc
				? /^(https?:\/\/|\/|\.\/|\.\.\/)/.test(song.lrc)
					? resolveUrl(song.lrc)
					: song.lrc
				: undefined,
		};
	});
	const coverPalettes = Object.fromEntries(
		Object.entries(config.local?.coverPalettes ?? {}).map(
			([cover, palette]) => [normalizeCoverKey(resolveUrl(cover)), palette],
		),
	);
	if (!localPlaylist.length && !Object.keys(coverPalettes).length) return null;

	const body = JSON.stringify({ localPlaylist, coverPalettes });
	const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
	return {
		hash,
		url: resolveUrl(`/assets/data/music-data.${hash}.json`),
		body,
	};
}

let asset: MusicDataAsset | null | undefined;

export function getMusicDataAsset(): MusicDataAsset | null {
	if (asset === undefined) asset = createMusicDataAsset(musicPlayerConfig, url);
	return asset;
}
