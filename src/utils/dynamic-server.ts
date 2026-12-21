import { getImage } from "astro:assets";
import { getCollection } from "astro:content";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import type { ImageMetadata } from "astro";
import remarkDirective from "remark-directive";
import distribution from "@/config/manifests/media-distribution.json";
import type {
	DynamicEntry,
	DynamicImage,
	DynamicImagePreview,
} from "@/types/dynamic";
import {
	rehypeBilibiliCard,
	remarkLeafBilibiliDirective,
} from "@/utils/bilibili-card-utils";
import { compactStandaloneAcgLinks } from "@/utils/content-relations";
import { getDynamicRelationsMap } from "@/utils/content-relations-server";
import { dynamicDetailPath } from "@/utils/dynamic-share";
import {
	collectDynamicTopics,
	dynamicSearchText,
	dynamicSlug,
	sortDynamics,
} from "@/utils/dynamic-utils";
import {
	type PublicMedia,
	parsePublicMediaManifest,
} from "@/utils/media-contract";
import { url } from "@/utils/url-utils";

const markdownImagePattern = /!\[([^\]]*)\]\((\S+?)(?:\s+["']([^"']*)["'])?\)/g;

const publicEntries = parsePublicMediaManifest(distribution).entries;

const matchesRemoteSource = (entry: PublicMedia, src: string) =>
	entry.purpose === "dynamic" &&
	[entry.defaultUrl, ...Object.values(entry.sources)].includes(src);

export function isDynamicRemoteSource(src: string): boolean {
	return publicEntries.some((entry) => matchesRemoteSource(entry, src));
}

export function resolveDynamicRemoteImage(
	src: string,
	entries: readonly PublicMedia[] = publicEntries,
): DynamicImage | undefined {
	const publicUrl = (entry: PublicMedia) => {
		const sources = Object.values(entry.sources);
		return [entry.defaultUrl, ...sources].find((url) => {
			if (!sources.includes(url) || /[\s"'<>\\]/u.test(url)) return false;
			try {
				const parsed = new URL(url);
				return (
					parsed.protocol === "https:" &&
					!parsed.username &&
					!parsed.password &&
					!parsed.search &&
					!parsed.hash &&
					!/^\/(?:api|__managed-media|__admin_media)(?:\/|$)/u.test(
						parsed.pathname,
					)
				);
			} catch {
				return false;
			}
		});
	};
	const matched = entries.find((entry) => matchesRemoteSource(entry, src));
	if (!matched) return;
	const pair = entries.filter(
		(entry) =>
			entry.id === matched.id &&
			entry.purpose === "dynamic" &&
			entry.mime === "image/avif",
	);
	const hd = pair.find((entry) => entry.variant === "original");
	const thumb = pair.find((entry) => entry.variant === "preview");
	const hdUrl = hd && publicUrl(hd);
	const thumbUrl = thumb && publicUrl(thumb);
	const original = hdUrl || thumbUrl;
	if (!original) return;
	const dimensions = (
		entry: PublicMedia | undefined,
	): entry is PublicMedia & { width: number; height: number } =>
		Boolean(
			entry &&
				Number.isSafeInteger(entry.width) &&
				(entry.width ?? 0) > 0 &&
				Number.isSafeInteger(entry.height) &&
				(entry.height ?? 0) > 0,
		);
	const preview =
		thumbUrl && dimensions(thumb)
			? {
					src: thumbUrl,
					width: thumb.width,
					height: thumb.height,
					...(hdUrl && dimensions(hd) && thumb.width < hd.width
						? { srcSet: `${thumbUrl} ${thumb.width}w, ${hdUrl} ${hd.width}w` }
						: {}),
				}
			: hdUrl && dimensions(hd)
				? { src: hdUrl, width: hd.width, height: hd.height }
				: undefined;
	return { alt: "", src: original, ...(preview ? { preview } : {}) };
}

const dynamicImageFiles = import.meta.glob<ImageMetadata>(
	"/src/content/dynamic/images/**/*.{png,jpg,jpeg,webp,avif,gif,svg}",
	{
		eager: true,
		import: "default",
	},
);

const resolveDynamicImage = (
	src: string,
): { src: string; metadata?: ImageMetadata } => {
	if (!src.startsWith("./images/")) return { src };
	const sourcePath = `/src/content/dynamic/${src.slice(2)}`;
	const metadata = dynamicImageFiles[sourcePath];
	return { src: metadata?.src || src, metadata };
};

const previewCache = new Map<
	string,
	Promise<DynamicImagePreview | undefined>
>();

const createDynamicImagePreview = (
	metadata: ImageMetadata,
): Promise<DynamicImagePreview | undefined> => {
	const cached = previewCache.get(metadata.src);
	if (cached) return cached;

	const preview = (async () => {
		if (metadata.format === "svg") return undefined;
		try {
			const result = await getImage({
				src: metadata,
				width: Math.min(960, metadata.width),
				widths: [320, 640, 960],
				format: "webp",
				quality: 80,
			});
			return {
				src: result.src,
				...(result.srcSet.attribute ? { srcSet: result.srcSet.attribute } : {}),
				width: metadata.width,
				height: metadata.height,
			};
		} catch (error) {
			console.warn(
				`[dynamic] Failed to generate preview for ${metadata.src}; using original image.`,
				error,
			);
			return undefined;
		}
	})();
	previewCache.set(metadata.src, preview);
	return preview;
};

let prodEntriesCache: Promise<DynamicEntry[]> | undefined;

export { isLocalDynamicSource } from "@/utils/content-relations-server";

async function buildLocalDynamicEntries(): Promise<DynamicEntry[]> {
	const processor = await createMarkdownProcessor({
		remarkPlugins: [remarkDirective, remarkLeafBilibiliDirective],
		rehypePlugins: [rehypeBilibiliCard],
	});
	const dynamics = sortDynamics(
		(await getCollection("dynamic")).filter((d) =>
			import.meta.env.PROD ? !d.data.draft : true,
		),
	);
	const relations = await getDynamicRelationsMap();
	return Promise.all(
		dynamics.map(async (entry) => {
			const extractedImages: Array<{
				image: DynamicImage;
				metadata?: ImageMetadata;
			}> = [];
			const markdown = (entry.body || "").replace(
				markdownImagePattern,
				(_match, alt: string, src: string, title?: string) => {
					const resolved = resolveDynamicImage(src);
					const remote = src.startsWith("./images/")
						? undefined
						: resolveDynamicRemoteImage(src);
					if (!remote && isDynamicRemoteSource(src)) return "";
					extractedImages.push({
						image: {
							...remote,
							alt,
							src: remote?.src ?? resolved.src,
							...(title ? { title } : {}),
						},
						metadata: resolved.metadata,
					});
					return "";
				},
			);
			const images = await Promise.all(
				extractedImages.map(async ({ image, metadata }) => {
					if (!metadata) return image;
					const preview = await createDynamicImagePreview(metadata);
					return preview ? { ...image, preview } : image;
				}),
			);
			const rendered = await processor.render(markdown);
			const topics = collectDynamicTopics(entry.body || "", entry.data.topics);
			const entryRelations = entry.data.draft
				? []
				: (relations.get(dynamicSlug(entry.id)) ?? []);
			const acgItems = entryRelations.filter(
				(relation) => relation.kind === "acg",
			);

			return {
				id: dynamicSlug(entry.id),
				...(!entry.data.draft
					? { detailUrl: url(dynamicDetailPath(dynamicSlug(entry.id))) }
					: {}),
				published: entry.data.published.getTime(),
				html: compactStandaloneAcgLinks(rendered.code, acgItems),
				images,
				searchText: [
					dynamicSearchText(entry, topics),
					...acgItems.map(({ title }) => title.toLocaleLowerCase()),
				]
					.join(" ")
					.trim(),
				topics,
				relations: entryRelations,
				pinned: entry.data.pinned || false,
				location: entry.data.location.trim(),
			};
		}),
	);
}

export function getLocalDynamicEntries(): Promise<DynamicEntry[]> {
	if (import.meta.env.PROD) {
		prodEntriesCache ??= buildLocalDynamicEntries();
		return prodEntriesCache;
	}
	return buildLocalDynamicEntries();
}

export function extractDynamicSummary(html: string): string {
	return html
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'")
		.replace(/\s+/g, " ")
		.trim();
}
