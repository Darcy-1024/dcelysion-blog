import distribution from "../config/manifests/media-distribution.json";
import { mediaDistributionSchema } from "../config/contracts/manifests";
import { manifestMediaPolicy } from "../config/manifest-adapters";
import { defaultMediaPolicy } from "./media-contract";

const manifest = mediaDistributionSchema.parse(distribution);
const policy = manifestMediaPolicy ?? defaultMediaPolicy;

export function mediaImageProps(
	src: string,
	lazy = true,
	srcset?: string,
): {
	src?: string;
	srcset?: string;
	"data-media-src"?: string;
	"data-media-srcset"?: string;
} {
	const ready = (url: string) =>
		(url.startsWith("/") && !url.startsWith("//")) ||
		/^https:\/\/(admin-media|gallery|wallpapers|music)\.dcelysion\.cn\//.test(
			url,
		) ||
		manifest.entries.some(
			(entry) => Object.values(entry.sources).includes(url),
		);
	if (
		!lazy ||
		!policy.enabled ||
		!ready(src) ||
		(srcset &&
			!srcset
				.split(",")
				.every((candidate) => ready(candidate.trim().split(/\s+/)[0])))
	)
		return { src, ...(srcset ? { srcset } : {}) };
	return { "data-media-src": src, "data-media-srcset": srcset };
}
