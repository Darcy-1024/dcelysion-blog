import type { MediaPurpose } from "../../admin/shared/media";
import {
	type MediaDistributionManifest,
	mediaDistributionSchema,
	mediaPolicySchema,
} from "../config/contracts/manifests";

export type MediaSource = "r2" | "tencent";
export type MediaPolicy = NonNullable<
	import("../config/contracts/manifests").SettingsManifest["mediaRouting"]
>;
export const defaultMediaPolicy: MediaPolicy = {
	enabled: false,
	mode: "auto",
	defaultSource: "r2",
	timeoutMs: 2500,
	probeBytes: 32768,
	minimumAdvantage: 0.2,
};
export function parseMediaPolicy(value: unknown): MediaPolicy {
	if (value === undefined) return { ...defaultMediaPolicy };
	const parsed = mediaPolicySchema.safeParse(value);
	if (!parsed.success) throw new Error("媒体选路策略无效");
	return parsed.data;
}
export type PublicMedia = {
	// Public build paths are version-bound; raw uploads never create aliases.
	aliases?: { url: string; revision: string }[];
	// Present only in the private edge index: a safe path relative to its public root.
	localKey?: string;
	id: string;
	variant: "original" | "preview";
	key: string;
	sha256: string;
	size: number;
	mime: string;
	width?: number;
	height?: number;
	purpose?: MediaPurpose;
	defaultUrl: string;
	sources: Partial<Record<MediaSource, string>>;
};
export type MediaDistribution = {
	version: 1;
	snapshot: string;
	entries: PublicMedia[];
	// These addresses are deployment-owned, never accepted from the settings editor.
	capacityUrl?: string;
	probe?: { id: string; variant: "original" | "preview" };
};

export const publicMediaManifestUrl =
	"https://admin-media.dcelysion.cn/media-routing/distribution-v1.json";
const publicHosts = new Set([
	"admin-media.dcelysion.cn",
	"gallery.dcelysion.cn",
	"wallpapers.dcelysion.cn",
	"music.dcelysion.cn",
]);
export function parsePublicMediaManifest(value: unknown): MediaDistribution {
	// Remote data grants object eligibility only, never routing policy or endpoints.
	const input = value as Partial<MediaDistributionManifest> | null;
	const m = mediaDistributionSchema.parse({
		version: input?.version,
		snapshot: input?.snapshot,
		entries: input?.entries,
	});
	const seen = new Map<string, string>();
	for (const e of m.entries) {
		for (const [source, url] of Object.entries(e.sources)) {
			const u = new URL(url);
			if (
				u.protocol !== "https:" ||
				u.username ||
				u.password ||
				u.search ||
				u.hash ||
				(source === "r2"
					? !publicHosts.has(u.hostname)
					: source !== "tencent" ||
						u.hostname !== "media-tx.dcelysion.cn" ||
						!u.pathname.startsWith("/media/objects/"))
			)
				throw new Error("Unapproved public media URL");
			if (seen.has(url) && seen.get(url) !== e.sha256)
				throw new Error("Ambiguous media URL");
			seen.set(url, e.sha256);
		}
		if (e.aliases) {
			for (const alias of e.aliases) {
				const key = `${alias.revision}:${alias.url}`;
				if (seen.has(key) && seen.get(key) !== e.sha256)
					throw new Error("Ambiguous build alias");
				seen.set(key, e.sha256);
			}
		}
	}
	return m;
}
export function dualReady(entry: PublicMedia): boolean {
	return (
		/^[a-f0-9]{64}$/.test(entry.sha256) &&
		entry.size > 0 &&
		Boolean(entry.sources.r2 && entry.sources.tencent) &&
		Object.values(entry.sources).includes(entry.defaultUrl)
	);
}
