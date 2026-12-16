import { getImage } from "astro:assets";
import { getCollection } from "astro:content";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import type { ImageMetadata } from "astro";
import remarkDirective from "remark-directive";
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
import { url } from "@/utils/url-utils";

const markdownImagePattern = /!\[([^\]]*)\]\((\S+?)(?:\s+["']([^"']*)["'])?\)/g;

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
					extractedImages.push({
						image: {
							alt,
							src: resolved.src,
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
