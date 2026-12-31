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
	if (!m.snapshot.trim()) throw new Error("Missing media snapshot");
	const seen = new Map<string, string>();
	const ids = new Set<string>();
	const safePath = (path: string) => {
		const decoded = decodeURIComponent(path);
		return (
			!/%(?:2f|5c)/i.test(path) &&
			!/[\\?#\p{Cc}]/u.test(decoded) &&
			decoded
				.slice(1)
				.split("/")
				.every((part) => part && part !== "." && part !== "..")
		);
	};
	for (const e of m.entries) {
		const identity = JSON.stringify([e.id, e.variant]);
		if (!e.id || ids.has(identity)) throw new Error("Duplicate media identity");
		ids.add(identity);
		const fingerprint = JSON.stringify([e.sha256, e.size, e.mime]);
		for (const [source, url] of Object.entries(e.sources)) {
			const u = new URL(url);
			if (
				u.protocol !== "https:" ||
				url.includes("?") ||
				url.includes("#") ||
				u.port ||
				u.href !== url ||
				!safePath(u.pathname) ||
				u.username ||
				u.password ||
				u.search ||
				u.hash ||
				(source === "r2"
					? !publicHosts.has(u.hostname) ||
						decodeURIComponent(u.pathname) !== `/${e.key}`
					: source !== "tencent" ||
						u.hostname !== "media-tx.dcelysion.cn" ||
						!u.pathname.startsWith("/media/objects/"))
			)
				throw new Error("Unapproved public media URL");
			if (seen.has(url) && seen.get(url) !== fingerprint)
				throw new Error("Ambiguous media URL");
			seen.set(url, fingerprint);
		}
		if (e.aliases) {
			for (const alias of e.aliases) {
				if (!safePath(alias.url)) throw new Error("Invalid build alias");
				const key = `${alias.revision}:${alias.url}`;
				if (seen.has(key) && seen.get(key) !== fingerprint)
					throw new Error("Ambiguous build alias");
				seen.set(key, fingerprint);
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
