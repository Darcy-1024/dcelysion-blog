import { defineCollection } from "astro:content";
import type { CollectionConfig } from "astro/content/config";
import { glob } from "astro/loaders";
import { type ZodType, z } from "astro/zod";

export type PostColophonType =
	| "original"
	| "repost"
	| "translation"
	| "collab"
	| "notes";

export type PostColophonConfig = {
	show?: boolean;
	type?: PostColophonType;
	label?: string;
	location?: string;
	note?: string;
	stamp?: string;
};

type PostData = {
	title: string;
	published: Date;
	updated?: Date;
	draft: boolean;
	description: string;
	summary?: string;
	colophon?: boolean | PostColophonConfig;
	image: string;
	tags: string[];
	category: string | null;
	lang: string;
	pinned: boolean;
	author: string;
	sourceLink: string;
	licenseName: string;
	licenseUrl: string;
	comment: boolean;
	typography: boolean;
	outdated: boolean;
	outdatedThreshold?: number;
	password: string;
	passwordHint: string;
	encrypted: boolean;
	llmExclude?: boolean;
	series: string;
	seriesOrder?: number;
	prevTitle: string;
	prevSlug: string;
	nextTitle: string;
	nextSlug: string;
};

type DynamicData = {
	published: Date;
	draft: boolean;
	pinned: boolean;
	location: string;
};

type ProjectLink = {
	label: string;
	icon: string;
	value: string;
};

type ProjectData = {
	title: string;
	published: Date;
	draft: boolean;
	order?: number;
	description: string;
	image: string;
	tags: string[];
	link: ProjectLink[];
	status: string;
	lang: string;
};

type ContentCollection<T> = CollectionConfig<
	ZodType<T>,
	ReturnType<typeof glob>
>;

const postsCollection: ContentCollection<PostData> = defineCollection({
	loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/posts" }),
	schema: z
		.object({
			title: z.string(),
			published: z.date(),
			updated: z.date().optional(),
			draft: z.boolean().optional().default(false),
			description: z.string().optional().default(""),
			summary: z.string().optional(),
			colophon: z
				.union([
					z.boolean(),
					z.object({
						show: z.boolean().optional(),
						type: z
							.enum(["original", "repost", "translation", "collab", "notes"])
							.optional(),
						label: z.string().optional(),
						location: z.string().optional(),
						note: z.string().optional(),
						stamp: z.string().optional(),
					}),
				])
				.optional(),
			image: z.string().optional().default(""),
			tags: z.array(z.string()).optional().default([]),
			category: z.string().optional().nullable().default(""),
			lang: z.string().optional().default(""),
			pinned: z.boolean().optional().default(false),
			author: z.string().optional().default(""),
			sourceLink: z.string().optional().default(""),
			licenseName: z.string().optional().default(""),
			licenseUrl: z.string().optional().default(""),
			comment: z.boolean().optional().default(true),
			typography: z.boolean().optional().default(true),
			outdated: z.boolean().optional().default(false),
			outdatedThreshold: z.number().int().nonnegative().optional(),
			password: z.string().optional(),
			passwordHint: z.string().optional(),
			encrypted: z.boolean().optional(),
			llmExclude: z.boolean().optional(),
			series: z.string().optional().default(""),
			seriesOrder: z.number().optional(),

			/* For internal use */
			prevTitle: z.string().default(""),
			prevSlug: z.string().default(""),
			nextTitle: z.string().default(""),
			nextSlug: z.string().default(""),
		})
		.transform((data, ctx) => {
			const password = data.password ?? "";
			const passwordHint = data.passwordHint ?? "";
			const hasPassword = password.trim().length > 0;
			const invalid =
				data.encrypted === true && !hasPassword
					? ["password", "encrypted: true requires a non-blank password"]
					: data.password !== undefined && !hasPassword
						? ["password", "an explicitly provided password must not be blank"]
						: data.encrypted === false && hasPassword
							? [
									"encrypted",
									"encrypted: false conflicts with a non-blank password",
								]
							: passwordHint.trim() && !hasPassword
								? [
										"passwordHint",
										"a non-blank hint requires a non-blank password",
									]
								: undefined;
			if (invalid) {
				ctx.addIssue({
					code: "custom",
					path: [invalid[0]],
					message: invalid[1],
				});
				return z.NEVER;
			}
			return { ...data, encrypted: hasPassword, password, passwordHint };
		}),
});

const specCollection: ContentCollection<Record<string, never>> =
	defineCollection({
		loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/spec" }),
		schema: z.object({}),
	});

const dynamicCollection: ContentCollection<DynamicData> = defineCollection({
	loader: glob({ pattern: "**/*.md", base: "./src/content/dynamic" }),
	schema: z.object({
		published: z.date(),
		draft: z.boolean().optional().default(false),
		pinned: z.boolean().optional().default(false),
		location: z.string().optional().default(""),
	}),
});

const projectsCollection: ContentCollection<ProjectData> = defineCollection({
	loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/projects" }),
	schema: z.object({
		title: z.string(),
		published: z.date(),
		draft: z.boolean().optional().default(false),
		order: z.number().optional(),
		description: z.string().optional().default(""),
		image: z.string().optional().default(""),
		tags: z.array(z.string()).optional().default([]),
		link: z
			.array(
				z.object({
					label: z.string(),
					icon: z.string().optional().default(""),
					value: z.string(),
				}),
			)
			.optional()
			.default([]),
		status: z.string().optional().default(""),
		lang: z.string().optional().default(""),
	}),
});

export const collections: {
	dynamic: typeof dynamicCollection;
	posts: typeof postsCollection;
	spec: typeof specCollection;
	projects: typeof projectsCollection;
} = {
	dynamic: dynamicCollection,
	posts: postsCollection,
	spec: specCollection,
	projects: projectsCollection,
};
