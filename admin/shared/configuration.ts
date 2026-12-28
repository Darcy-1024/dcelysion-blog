import type { Desk } from "../../src/config/contracts/desk.js";
import {
	galleryManifestSchema,
	inlineLyricsSchema,
	legacyWallpaperPath,
	musicManifestSchema,
	settingsManifestSchema,
	validLyricsFile,
	type Wallpaper,
} from "../../src/config/contracts/manifests.js";
import type { CoverPaletteRecord } from "../../src/utils/color/palette.js";
import { isInstrumentalLyrics, parseLRC } from "../../src/utils/media-text.js";

export type { Wallpaper } from "../../src/config/contracts/manifests.js";
export { validAsset } from "../../src/config/contracts/manifests.js";
export type ConfigurationKind = "music" | "gallery" | "settings";
export type DraftKind = "posts" | "dynamic" | ConfigurationKind;
export const musicPaletteEndpoint = "/api/configuration/music/extract-palette";
export const instrumentalLyrics = "[00:00.00]纯音乐";
export type MusicLyricsMode = "none" | "instrumental" | "file" | "inline";
export type MusicLyricsDraft = {
	mode: MusicLyricsMode;
	inline: string;
	file: string;
	instrumental: string;
};

export function editMusicLyrics(lrc = ""): MusicLyricsDraft {
	const mode = musicLyricsMode(lrc);
	return {
		mode,
		inline: mode === "inline" ? lrc : "",
		file: mode === "file" ? lrc : "",
		instrumental: mode === "instrumental" ? lrc : instrumentalLyrics,
	};
}

export function musicLyricsValue(draft: MusicLyricsDraft, saved?: string) {
	if (draft.mode === "none") return undefined;
	const value = draft[draft.mode];
	if (!value.trim()) return saved;
	return draft.mode === "file" ? value.trim() : value;
}

export function musicLyricsError(draft: MusicLyricsDraft): string {
	if (
		draft.mode === "file" &&
		draft.file.trim() &&
		!validLyricsFile(draft.file.trim())
	)
		return "歌词文件需要受管媒体、安全 HTTPS 地址或站点绝对路径";
	if (draft.mode === "inline" && draft.inline.trim()) {
		const result = inlineLyricsSchema.safeParse(draft.inline);
		if (!result.success) return result.error.issues[0].message;
	}
	return "";
}

export function musicLyricsMode(lrc?: string): MusicLyricsMode {
	const value = lrc?.trim();
	if (!value) return "none";
	if (
		!value.startsWith("[") &&
		!/\r|\n/u.test(value) &&
		(/^(?:https?:\/\/|\/)/iu.test(value) ||
			/^[^\s<>]+\.(?:lrc|txt)(?:[?#]\S*)?$/iu.test(value))
	)
		return "file";
	if (isInstrumentalLyrics(parseLRC(value))) return "instrumental";
	return "inline";
}

export function summarizeMusicLyrics(lrc = "") {
	const lines = parseLRC(lrc).filter(({ text }) => text.trim());
	return {
		lines,
		lineCount: lines.length,
		hasTranslation: lines.some(({ translation }) => Boolean(translation)),
		startTime: lines[0]?.time ?? null,
		endTime: lines.at(-1)?.time ?? null,
		instrumental: isInstrumentalLyrics(lines),
		formatIssue:
			lrc.trim() && !lines.length ? ("no-timed-lyrics" as const) : null,
	};
}
export const isConfiguration = (kind: string): kind is ConfigurationKind =>
	["music", "gallery", "settings"].includes(kind);
export const configurationPaths = {
	music: "src/config/manifests/music.json",
	gallery: "src/config/manifests/gallery.json",
	settings: "src/config/manifests/settings.json",
} as const;
export const settingsFields = [
	"title",
	"subtitle",
	"description",
	"keywords",
	"navbarTitle",
] as const;
export type Track = {
	id: string;
	name: string;
	artist: string;
	url: string;
	cover?: string;
	lrc?: string;
	removed?: boolean;
	[key: string]: unknown;
};
export type Photo = {
	id: string;
	original: string;
	preview?: string;
	width?: number;
	height?: number;
	sha256?: string;
	objectKey?: string;
	[key: string]: unknown;
};
export type Album = {
	id: string;
	name: string;
	description?: string;
	date?: string;
	location?: string;
	tags?: string[];
	cover?: string;
	photos?: Photo[];
	password?: string;
	passwordHint?: string;
	[key: string]: unknown;
};
export type Configuration = {
	version: number;
	tracks?: Track[];
	coverPalettes?: Record<string, CoverPaletteRecord>;
	albums?: Album[];
	wallpapers?: Wallpaper[];
	title?: string;
	subtitle?: string;
	description?: string;
	keywords?: string[];
	navbarTitle?: string;
	desk?: Desk;
	[key: string]: unknown;
};
export type ConfigurationReference = {
	record: Record<string, unknown>;
	field: string;
	value: string;
	role: "image" | "audio" | "text" | "video";
	purpose: "music" | "gallery" | "wallpaper" | "article";
};
function fail(message: string): never {
	throw new Error(message);
}
function object(value: unknown): asserts value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		fail("需要普通数据对象");
}
export function configurationReferences(
	kind: ConfigurationKind,
	data: Configuration,
	includeRemoved = false,
): ConfigurationReference[] {
	const refs: ConfigurationReference[] = [];
	const add = (
		record: Record<string, unknown>,
		field: string,
		role: ConfigurationReference["role"],
		purpose: ConfigurationReference["purpose"],
	) => {
		const value = record[field];
		if (typeof value === "string" && value)
			refs.push({ record, field, value, role, purpose });
	};
	if (kind === "music")
		for (const track of data.tracks || []) {
			if (track.removed && !includeRemoved) continue;
			add(track, "url", "audio", "music");
			add(track, "cover", "image", "music");
			if (track.lrc && validLyricsFile(track.lrc))
				add(track, "lrc", "text", "music");
		}
	if (kind === "gallery")
		for (const album of data.albums || []) {
			add(album, "cover", "image", "gallery");
			for (const photo of album.photos || []) {
				add(photo, "original", "image", "gallery");
				add(photo, "preview", "image", "gallery");
			}
		}
	if (kind === "gallery")
		for (const row of data.wallpapers || []) {
			if (row.removed && !includeRemoved) continue;
			add(row, "original", row.kind, "wallpaper");
			add(row, "preview", "image", "wallpaper");
		}
	if (kind === "settings" && data.desk) {
		const d = data.desk;
		for (const [record, key] of [
			[d, "icon"],
			[d.profile, "avatar"],
			[d.sharing, "cover"],
		] as const) {
			if (
				record &&
				String((record as Record<string, unknown>)[key]).startsWith(
					"/__managed-media/",
				)
			)
				add(record, key, "image", "article");
		}
	}
	return refs;
}
// Unknown values are retained, but are immutable. The schema only authorizes these fields.
function retained(
	record: Record<string, unknown>,
	base: Record<string, unknown> | undefined,
	fields: string[],
) {
	for (const key of new Set([
		...Object.keys(record),
		...Object.keys(base || {}),
	]))
		if (
			!fields.includes(key) &&
			JSON.stringify(record[key]) !== JSON.stringify(base?.[key])
		)
			fail(`未支持字段只读：${key}`);
}
export function parseConfiguration(
	kind: ConfigurationKind,
	source: string,
	baseline?: string,
): Configuration {
	const raw = JSON.parse(source);
	if (
		kind === "settings" &&
		baseline !== undefined &&
		JSON.stringify(raw).includes("/__admin_media/")
	)
		fail("不能保存临时预览地址");
	object(raw);
	const base = baseline ? JSON.parse(baseline) : undefined;
	if (base) object(base);
	if (
		kind === "music" &&
		raw.coverPalettes === undefined &&
		base?.coverPalettes !== undefined
	)
		raw.coverPalettes = base.coverPalettes;
	const schema = {
		music: musicManifestSchema,
		gallery: galleryManifestSchema,
		settings: settingsManifestSchema,
	}[kind];
	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		const path = issue.path
			.map((key, i) =>
				typeof key === "number" ? `[${key}]` : `${i ? "." : ""}${String(key)}`,
			)
			.join("");
		fail(path ? `${path}: ${issue.message}` : issue.message);
	}
	const data = raw as Configuration;
	const fields =
		kind === "music"
			? ["version", "tracks", "coverPalettes"]
			: kind === "gallery"
				? ["version", "albums", "wallpapers"]
				: ["version", ...settingsFields, "mediaRouting", "desk"];
	retained(data, base || data, fields);
	if (kind === "music")
		for (const row of data.tracks ?? []) {
			retained(
				row,
				base?.tracks?.find((v: Track) => v.id === row.id) ||
					(!baseline ? row : undefined),
				["id", "name", "artist", "url", "cover", "lrc", "removed"],
			);
		}
	if (kind === "gallery")
		for (const row of data.wallpapers || []) {
			const old = base?.wallpapers?.find(
				(value: Wallpaper) => value.id === row.id,
			);
			retained(row, old || (!baseline ? row : undefined), [
				"id",
				"name",
				"device",
				"kind",
				"original",
				"preview",
				"removed",
				"width",
				"height",
				"sha256",
				"objectKey",
			]);
			if (
				baseline &&
				legacyWallpaperPath.test(row.original) &&
				old?.original !== row.original
			)
				fail("只能保留既有源码壁纸");
		}
	if (kind === "gallery")
		for (const row of data.albums ?? []) {
			const old = base?.albums?.find((v: Album) => v.id === row.id);
			retained(row, old || (!baseline ? row : undefined), [
				"id",
				"name",
				"description",
				"date",
				"location",
				"tags",
				"cover",
				"photos",
			]);
			if (row.photos !== undefined)
				for (const photo of row.photos) {
					const oldPhoto = old?.photos?.find((v: Photo) => v.id === photo.id);
					retained(photo, oldPhoto || (!baseline ? photo : undefined), [
						"id",
						"original",
						"preview",
						"width",
						"height",
						"sha256",
						"objectKey",
					]);
				}
			if (baseline && old?.photos !== undefined && row.photos === undefined)
				fail("显式图片清单不能恢复为扫描模式");
		}
	return data;
}
export const serializeConfiguration = (data: Configuration) =>
	`${JSON.stringify(data, null, 2)}\n`;
export const protectedAsset = (value: string) =>
	value.replace(
		/^\/__managed-media\/([a-f0-9-]{36})\/(original|preview)$/u,
		"/api/library/$1/$2",
	);
export const protectedWallpaper = (value: string) =>
	legacyWallpaperPath.test(value)
		? value.replace("assets/images/", "/api/library/wallpaper-assets/")
		: protectedAsset(value);
