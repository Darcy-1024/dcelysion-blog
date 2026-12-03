import {
	galleryManifestSchema,
	musicManifestSchema,
	settingsManifestSchema,
} from "../../src/config/contracts/manifests.js";

export { validAsset } from "../../src/config/contracts/manifests.js";
export type ConfigurationKind = "music" | "gallery" | "settings";
export type DraftKind = "posts" | "dynamic" | ConfigurationKind;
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
	albums?: Album[];
	title?: string;
	subtitle?: string;
	description?: string;
	keywords?: string[];
	navbarTitle?: string;
	[key: string]: unknown;
};
export type ConfigurationReference = {
	record: Record<string, unknown>;
	field: string;
	value: string;
	role: "image" | "audio" | "text";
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
): ConfigurationReference[] {
	const refs: ConfigurationReference[] = [];
	const add = (
		record: Record<string, unknown>,
		field: string,
		role: ConfigurationReference["role"],
	) => {
		const value = record[field];
		if (typeof value === "string" && value)
			refs.push({ record, field, value, role });
	};
	if (kind === "music")
		for (const track of data.tracks || []) {
			add(track, "url", "audio");
			add(track, "cover", "image");
			if (track.lrc && !track.lrc.startsWith("[")) add(track, "lrc", "text");
		}
	if (kind === "gallery")
		for (const album of data.albums || []) {
			add(album, "cover", "image");
			for (const photo of album.photos || []) {
				add(photo, "original", "image");
				add(photo, "preview", "image");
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
	object(raw);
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
	const base = baseline ? JSON.parse(baseline) : undefined;
	if (base) object(base);
	const fields =
		kind === "music"
			? ["version", "tracks"]
			: kind === "gallery"
				? ["version", "albums"]
				: ["version", ...settingsFields, "mediaRouting"];
	retained(data, base || data, fields);
	if (kind === "music")
		for (const row of data.tracks!) {
			retained(
				row,
				base?.tracks?.find((v: Track) => v.id === row.id) ||
					(!baseline ? row : undefined),
				["id", "name", "artist", "url", "cover", "lrc"],
			);
		}
	if (kind === "gallery")
		for (const row of data.albums!) {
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
