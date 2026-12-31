import { z } from "astro/zod";
import type { GalleryAlbum, GalleryPhoto } from "../../types/galleryConfig";
import type { CoverPaletteRecord } from "../../utils/color/palette";
import { parseLRC } from "../../utils/media-text.js";
import { type Desk, deskSchema } from "./desk.js";

type Extensions = Record<string, unknown>;
type TrackFields = {
	id: string;
	name: string;
	artist: string;
	url: string;
	alacUrl?: string;
	cover?: string;
	lrc?: string;
	removed?: boolean;
};
type PhotoFields = GalleryPhoto & Extensions;
type AlbumFields = Omit<GalleryAlbum, "photos"> & {
	photos?: PhotoFields[];
} & Extensions;
type MediaPolicyFields = {
	enabled: boolean;
	mode: "auto" | "r2" | "tencent";
	defaultSource: "r2" | "tencent";
	timeoutMs: number;
	probeBytes: number;
	minimumAdvantage: number;
};
type SettingsFields = {
	version: 1;
	title: string;
	subtitle: string;
	description: string;
	keywords: string[];
	navbarTitle: string;
	desk?: Desk;
	mediaRouting?: MediaPolicyFields;
};
type MediaEntryFields = {
	id: string;
	variant: "original" | "preview";
	key: string;
	sha256: string;
	size: number;
	mime: string;
	width?: number;
	height?: number;
	purpose?: "article" | "gallery" | "wallpaper" | "music" | "dynamic";
	defaultUrl: string;
	sources: { r2: string; tencent: string };
	aliases?: { url: string; revision: string }[];
};
type DistributionFields = {
	version: 1;
	snapshot: string;
	entries: MediaEntryFields[];
	capacityUrl?: string;
	probe?: { id: string; variant: MediaEntryFields["variant"] };
};

const version = z.literal(1, { error: "清单版本不支持" });
const id = z
	.string()
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/u, "记录 ID 无效或重复");
const hash = /^[a-f0-9]{64}$/u;
const text = (max = 2000, error = "文字格式无效") =>
	z
		.string({ error })
		.max(max, error)
		.refine((s) => !/[^\t\n\r\u0020-\u{10ffff}]/u.test(s), error);

export function validAsset(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!value ||
		value.length > 2048 ||
		/[\s"'<>\\]/u.test(value) ||
		value.includes("%00")
	)
		return false;
	if (value.startsWith("/"))
		return (
			!value.startsWith("//") &&
			!value.startsWith("/api/") &&
			!value.split(/[/?#]/u).some((s) => s === ".." || s === ".")
		);
	try {
		const parsed = new URL(value);
		return parsed.protocol === "https:" && !parsed.username && !parsed.password;
	} catch {
		return false;
	}
}

const asset = (error: string) => z.string({ error }).refine(validAsset, error);
const optionalAsset = (error: string) =>
	z
		.string({ error })
		.refine((s) => s === "" || validAsset(s), error)
		.optional();
const records = <S extends z.ZodType<{ id: string }>>(row: S, max: number) =>
	z
		.array(row, { error: "列表格式无效" })
		.max(max, "列表格式无效")
		.refine(
			(rows) => new Set(rows.map(({ id }) => id)).size === rows.length,
			"记录 ID 无效或重复",
		);
const labels = (error: string) =>
	z.array(z.string({ error }).max(100, error), { error }).max(50, error);

export function validLyricsFile(value: string): boolean {
	return /^(?:https:\/\/|\/)/iu.test(value) && validAsset(value);
}

export const inlineLyricsSchema: z.ZodType<string> = text(262144).refine(
	(value) =>
		!/^(?:https?:)?\//iu.test(value.trim()) && parseLRC(value).length > 0,
	"歌词需要至少一行有效的同步 LRC",
);

const track = z.looseObject({
	id,
	name: text(300),
	artist: text(300),
	url: asset("音频 URL 无效"),
	alacUrl: optionalAsset("ALAC 音频 URL 无效"),
	cover: optionalAsset("封面 URL 无效"),
	lrc: text(262144)
		.refine(
			(s) =>
				s === "" ||
				validLyricsFile(s) ||
				inlineLyricsSchema.safeParse(s).success,
			"歌词需要有效的同步 LRC、受管媒体、安全 HTTPS 地址或站点绝对路径",
		)
		.optional(),
	removed: z.boolean().optional(),
});
const dimension = z
	.int({ error: "图片尺寸无效" })
	.min(1, "图片尺寸无效")
	.max(24000000, "图片尺寸无效")
	.optional();
const photo = z.looseObject({
	id,
	original: asset("图片地址无效"),
	preview: optionalAsset("图片地址无效"),
	width: dimension,
	height: dimension,
	sha256: z
		.string({ error: "图片 hash 无效" })
		.regex(hash, "图片 hash 无效")
		.optional(),
	objectKey: text(300).optional(),
});
export const legacyWallpaperPath: RegExp =
	/^assets\/images\/(?:DesktopWallpaper\/d\d+|MobileWallpaper\/m\d+)\.avif$/u;

type WallpaperFields = PhotoFields & {
	name: string;
	device: "desktop" | "mobile";
	kind: "image" | "video";
	removed?: boolean;
};

const wallpaper: z.ZodType<WallpaperFields> = photo
	.extend({
		name: text(300),
		device: z.enum(["desktop", "mobile"]),
		kind: z.enum(["image", "video"]),
		original: z
			.string()
			.refine(
				(value) => validAsset(value) || legacyWallpaperPath.test(value),
				"壁纸地址无效",
			),
		removed: z.boolean().optional(),
	})
	.refine(
		(row) => row.kind === "image" || !legacyWallpaperPath.test(row.original),
		"视频壁纸地址无效",
	);
export type Wallpaper = WallpaperFields;
const album = z.looseObject({
	id,
	name: text(300),
	description: text().optional(),
	location: text().optional(),
	date: z
		.string({ error: "相册日期无效" })
		.refine(
			(s) => s === "" || z.iso.date().safeParse(s).success,
			"相册日期无效",
		)
		.optional(),
	tags: labels("标签格式无效").optional(),
	cover: optionalAsset("相册封面地址无效"),
	photos: records(photo, 5000).optional(),
	password: z.string().optional(),
	passwordHint: z.string().optional(),
});

const oklchTuple = z.tuple([
	z.number().min(0).max(1),
	z.number().min(0).max(0.5),
	z.number().min(0).max(360),
]);
const coverPaletteColorsSchema = z.strictObject({
	dominant: oklchTuple,
	secondary: oklchTuple,
	accent: oklchTuple,
	neutral: oklchTuple,
	monochrome: z.boolean(),
});
export const coverPaletteRecordSchema: z.ZodType<CoverPaletteRecord> =
	z.strictObject({
		fingerprint: z.string().regex(hash).optional(),
		algorithmVersion: z.int().positive(),
		blurDataUrl: z
			.string()
			.max(16384)
			.regex(
				/^data:image\/(?:webp|avif|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/u,
			)
			.refine((url) => (url.length - url.indexOf(",") - 1) % 4 === 0)
			.optional(),
		generated: coverPaletteColorsSchema,
		override: coverPaletteColorsSchema.partial().optional(),
	});

export const musicManifestSchema: z.ZodType<
	{
		version: 1;
		tracks: (TrackFields & Extensions)[];
		coverPalettes?: Record<string, CoverPaletteRecord>;
	} & Extensions
> = z.looseObject({
	version,
	tracks: records(track, 500),
	coverPalettes: z.record(z.string(), coverPaletteRecordSchema).optional(),
});
export const galleryManifestSchema: z.ZodType<
	{ version: 1; albums: AlbumFields[]; wallpapers?: Wallpaper[] } & Extensions
> = z.looseObject({
	version,
	albums: records(album, 100),
	wallpapers: records(wallpaper, 500).optional(),
});

const mediaSource = z.enum(["r2", "tencent"]);
export const mediaPolicySchema: z.ZodType<MediaPolicyFields> = z.strictObject({
	enabled: z.boolean(),
	mode: z.enum(["auto", "r2", "tencent"]),
	defaultSource: mediaSource,
	timeoutMs: z.int().min(500).max(5000),
	probeBytes: z.int().min(4096).max(65536),
	minimumAdvantage: z.number().min(0.1).max(0.5),
});
export const settingsManifestSchema: z.ZodType<SettingsFields & Extensions> =
	z.looseObject({
		version,
		title: text(),
		subtitle: text(),
		description: text(),
		keywords: labels("关键词格式无效"),
		navbarTitle: text(),
		desk: deskSchema.optional(),
		mediaRouting: z
			.unknown()
			.optional()
			.transform((value, ctx) => {
				if (value === undefined) return undefined;
				const result = mediaPolicySchema.safeParse(value);
				if (result.success) return result.data;
				ctx.addIssue({ code: "custom", message: "媒体选路策略无效" });
				return z.NEVER;
			}),
	});

const variant = z.enum(["original", "preview"]);
export const publicMediaEntrySchema: z.ZodType<MediaEntryFields> = z
	.strictObject({
		id: z.string().max(128),
		variant,
		key: z.string().max(1024),
		sha256: z.string().regex(hash),
		size: z.int().positive(),
		width: z.int().positive().optional(),
		height: z.int().positive().optional(),
		purpose: z
			.enum(["article", "gallery", "wallpaper", "music", "dynamic"])
			.optional(),
		mime: z.string().max(128),
		defaultUrl: z.string(),
		sources: z.strictObject({
			r2: z.string().min(1),
			tencent: z.string().min(1),
		}),
		aliases: z
			.array(
				z.object({
					url: z
						.string()
						.max(2048)
						.regex(/^\/[A-Za-z0-9_./%~-]+$/u)
						.refine((url) => !url.startsWith("//") && !url.includes("..")),
					revision: z.string().regex(/^[a-f0-9]{40}$/u),
				}),
			)
			.max(100)
			.optional(),
	})
	.refine((entry) => Object.values(entry.sources).includes(entry.defaultUrl))
	.refine(({ mime, key, sources }) => {
		if (/^(?:(?:image|audio|video)\/|text\/plain$)/.test(mime)) return true;
		// Registration keeps the original music bucket key, not a guessed URL.
		if (!sources.r2.startsWith("https://music.dcelysion.cn/")) return false;
		try {
			if (decodeURIComponent(new URL(sources.r2).pathname) !== `/${key}`)
				return false;
		} catch {
			return false;
		}
		return (
			(mime === "application/ttml+xml" && /^lyrics\/.+\.ttml$/.test(key)) ||
			(mime === "application/octet-stream" && /^motion\/.+\.bin$/.test(key))
		);
	});

export const mediaDistributionSchema: z.ZodType<DistributionFields> = z.object({
	version,
	snapshot: z.string().max(256),
	entries: z.array(publicMediaEntrySchema).max(5000),
	capacityUrl: z.url({ protocol: /^https$/ }).optional(),
	probe: z.object({ id: z.string().max(128), variant }).optional(),
});

export type MusicManifest = z.infer<typeof musicManifestSchema>;
export type GalleryManifest = z.infer<typeof galleryManifestSchema>;
export type SettingsManifest = z.infer<typeof settingsManifestSchema>;
export type MediaDistributionManifest = z.infer<typeof mediaDistributionSchema>;
