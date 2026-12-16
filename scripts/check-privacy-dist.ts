import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { slug as githubSlug } from "github-slugger";
import { globSync } from "glob";
import matter from "gray-matter";
import type { Element } from "hast";
import { fromHtml } from "hast-util-from-html";
import { Marked } from "marked";
import { visit } from "unist-util-visit";
import { parseExternalSnapshot } from "../src/config/contracts/external-snapshot";
import {
	externalAccount,
	externalSources,
} from "../src/config/externalSources";
import { galleryConfig } from "../src/config/galleryConfig";
import { isRouteEnabled, pageRegistry } from "../src/config/pageRegistry";
import { siteConfig } from "../src/config/siteConfig";
import type { DynamicEntry } from "../src/types/dynamic";
import {
	acgOfficialHref,
	isAcgCover,
	parseAcgTarget,
} from "../src/utils/content-relations";
import { dynamicPlainText, dynamicSlug } from "../src/utils/dynamic-utils";
import { isBangumiNsfw, isVndbNsfw } from "../src/utils/nsfw-utils";
import { encryptedCreationMetadata } from "../src/utils/post-creation-meta";
import { resolveSiteRoot } from "./site-root";

const markdown = new Marked({
	renderer: { codespan: () => " ", image: () => " " },
});

const normalize = (text: string) =>
	text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, "");

function htmlText(html: string): string {
	const text: string[] = [];
	visit(fromHtml(html, { fragment: true }), "text", (node) => {
		text.push(node.value);
	});
	return text.join(" ");
}

function bodyMarkers(body: string, title: string): string[] {
	const markers = new Set<string>();
	const publicTitle = normalize(title);
	markdown.walkTokens(markdown.lexer(body), (token) => {
		if (
			token.type !== "paragraph" &&
			token.type !== "heading" &&
			!(token.type === "text" && token.tokens)
		)
			return;
		const prose = token.text
			.split("\n")
			.filter((line: string) => !line.trimStart().startsWith("::"))
			.join("\n");
		const chars = Array.from(
			normalize(htmlText(markdown.parseInline(prose, { async: false }))),
		);
		for (let i = 0; i + 20 <= chars.length; i += 48) {
			const marker = chars.slice(i, i + 48).join("");
			if (!publicTitle.includes(marker)) markers.add(marker);
		}
	});
	return [...markers];
}

function hasPostRoute(text: string, slug: string): boolean {
	const encoded = slug.split("/").map(encodeURIComponent).join("/");
	return [slug, encoded].some((id) => text.includes(`/posts/${id}/`));
}

function contentSlug(file: string, slug: unknown): string {
	return dynamicSlug(
		slug
			? String(slug)
			: dynamicSlug(file)
					.split("/")
					.map((part) => githubSlug(part))
					.join("/")
					.replace(/\/index$/, ""),
	);
}

function hasContentRoute(text: string, route: string, slug: string): boolean {
	const encoded = slug.split("/").map(encodeURIComponent).join("/");
	return [slug, encoded].some((id) => {
		const path = `/${route}/${id}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`${path}(?:\\.mdx?)?/?(?=$|[?#"'<>\\s])`, "u").test(text);
	});
}

function hasDataAttribute(html: string, property: string): boolean {
	let found = false;
	visit(fromHtml(html, { fragment: true }), "element", ({ properties }) => {
		if (Object.hasOwn(properties, property)) found = true;
	});
	return found;
}

function checkAcgPrivacy(
	root: string,
	entries: readonly DynamicEntry[],
	pages: readonly { file: string; raw: string }[],
	failures: string[],
): void {
	const allowed = new Set<string>();
	const hidden = new Set<string>();
	const bangumiPath = "src/data/external/bangumi.json";
	const vndbPath = "src/data/external/vndb.json";
	if (
		isRouteEnabled(pageRegistry.bangumi.path, siteConfig.pages) &&
		existsSync(bangumiPath)
	) {
		const { account, data } = parseExternalSnapshot(
			"bangumi",
			readFileSync(bangumiPath, "utf8"),
			bangumiPath,
		);
		if (account === externalAccount("bangumi")) {
			const { categories, nsfw } = externalSources.bangumi;
			for (const [category, items] of Object.entries(data)) {
				for (const item of items ?? []) {
					const key = `bangumi:${item.subject_id}`;
					if (nsfw === "hide" && isBangumiNsfw(item)) hidden.add(key);
					else if (categories[category as keyof typeof categories])
						allowed.add(key);
				}
			}
		}
	}
	if (
		isRouteEnabled(pageRegistry.vndb.path, siteConfig.pages) &&
		existsSync(vndbPath)
	) {
		const { account, data } = parseExternalSnapshot(
			"vndb",
			readFileSync(vndbPath, "utf8"),
			vndbPath,
		);
		if (account === externalAccount("vndb")) {
			for (const item of data) {
				const key = `vndb:${item.vn.id.toLowerCase()}`;
				if (externalSources.vndb.nsfw === "hide" && isVndbNsfw(item))
					hidden.add(key);
				else allowed.add(key);
			}
		}
	}

	function checkCard(
		file: string,
		href: unknown,
		covers: readonly unknown[],
	): void {
		const target = typeof href === "string" && parseAcgTarget(href);
		if (!target || acgOfficialHref(target.source, target.id) !== href) {
			failures.push(`Invalid ACG card link in ${file}`);
			return;
		}
		const key = `${target.source}:${target.id}`;
		if (!allowed.has(key) || hidden.has(key))
			failures.push(`Restricted ACG card ${key} found in ${file}`);
		if (
			covers.some(
				(cover) =>
					!isAcgCover(target.source, cover) || !existsSync(join(root, cover)),
			)
		)
			failures.push(`Invalid or missing local ACG cover for ${key} in ${file}`);
	}

	for (const { relations } of entries) {
		for (const relation of relations ?? []) {
			if (relation.kind !== "acg") continue;
			if (relation.href !== acgOfficialHref(relation.source, relation.id))
				failures.push("Mismatched ACG relation target in api/dynamic.json");
			checkCard(
				"api/dynamic.json",
				relation.href,
				relation.cover === undefined ? [] : [relation.cover],
			);
		}
	}
	for (const { file, raw } of pages) {
		if (!raw.includes("dynamic-acg-card")) continue;
		visit(fromHtml(raw, { fragment: true }), "element", (node) => {
			const { className } = node.properties;
			if (!Array.isArray(className) || !className.includes("dynamic-acg-card"))
				return;
			const main = node.children.find(
				(child): child is Element =>
					child.type === "element" &&
					child.tagName === "a" &&
					Array.isArray(child.properties.className) &&
					child.properties.className.includes("dynamic-acg-main"),
			);
			const covers: unknown[] = [];
			visit(node, "element", ({ tagName, properties }) => {
				if (tagName !== "img") return;
				if (Object.hasOwn(properties, "src")) covers.push(properties.src);
				if (Object.hasOwn(properties, "srcSet"))
					failures.push(`Unexpected ACG cover srcset in ${file}`);
			});
			checkCard(file, main?.properties.href, covers);
		});
	}
}

function checkRelationPrivacy(
	root: string,
	posts: readonly {
		slug: string;
		title: string;
		draft: boolean;
		encrypted: boolean;
		privateText: readonly string[];
		description: string;
		content: string;
	}[],
	articlePages: ReadonlyMap<
		string,
		{ file: string; raw: string; text: string }
	>,
	failures: string[],
): void {
	const dynamicApiFile = "api/dynamic.json";
	const apiPath = join(root, dynamicApiFile);
	const raw = existsSync(apiPath) ? readFileSync(apiPath, "utf8") : "[]";
	const entries: DynamicEntry[] = JSON.parse(raw);
	const dynamicArtifacts = globSync("dynamic/**/*.html", {
		cwd: root,
		posix: true,
	}).map((file) => {
		const raw = readFileSync(join(root, file), "utf8");
		return { file, raw, text: normalize(htmlText(raw)) };
	});
	checkAcgPrivacy(root, entries, dynamicArtifacts, failures);
	const artifacts = [
		...dynamicArtifacts,
		{
			file: dynamicApiFile,
			raw,
			text: normalize(
				entries
					.map((entry) =>
						[
							htmlText(entry.html),
							entry.searchText,
							...(entry.relations ?? []).map((relation) =>
								relation.kind === "post"
									? [relation.title, relation.summary].join(" ")
									: relation.title,
							),
						].join(" "),
					)
					.join(" "),
			),
		},
	];
	const restrictedPosts = posts.filter(
		({ draft, encrypted }) => draft || encrypted,
	);
	for (const {
		slug,
		title,
		encrypted,
		privateText,
		description,
		content,
	} of restrictedPosts) {
		const markers = [normalize(title), ...bodyMarkers(content, title)];
		for (const value of [description, ...privateText]) {
			const marker = normalize(value);
			if (Array.from(marker).length >= 8) markers.push(marker);
		}
		for (const artifact of artifacts) {
			if (
				hasContentRoute(artifact.raw, "posts", slug) ||
				markers.some((marker) => marker && artifact.text.includes(marker))
			) {
				failures.push(`Private post ${slug} found in ${artifact.file}`);
			}
		}
		if (
			entries.some(({ relations }) =>
				relations?.some(
					(relation) => relation.kind === "post" && relation.id === slug,
				),
			)
		)
			failures.push(`Private post relation ${slug} found in ${dynamicApiFile}`);
		const article = articlePages.get(`posts/${slug}/index.html`);
		if (
			encrypted &&
			article &&
			(hasDataAttribute(article.raw, "dataPostRelatedDynamics") ||
				/\bsourceDynamics\b/u.test(article.raw))
		) {
			failures.push(
				`Encrypted article relation metadata found in ${article.file}`,
			);
		}
	}

	const draftDynamics = globSync("**/*.md", {
		cwd: "src/content/dynamic",
		posix: true,
	}).flatMap((file) => {
		const source = readFileSync(join("src/content/dynamic", file), "utf8");
		const { data, content } = matter(source);
		if (data.draft !== true) return [];
		const id = contentSlug(file, data.slug);
		const summary = normalize(
			dynamicPlainText({
				body: content,
				data: {
					published: new Date(data.published),
					draft: true,
					pinned: false,
					location: "",
				},
			}).slice(0, 140),
		);
		return [{ id, summary, markers: bodyMarkers(content, "") }];
	});
	const articleRelations = draftDynamics.length
		? [...articlePages.values()].map((article) => {
				const sections: Element[] = [];
				visit(fromHtml(article.raw, { fragment: true }), "element", (node) => {
					if (Object.hasOwn(node.properties, "dataPostRelatedDynamics"))
						sections.push(node);
				});
				return { ...article, sections };
			})
		: [];
	for (const { id, summary, markers } of draftDynamics) {
		for (const article of articleRelations) {
			if (
				hasContentRoute(article.raw, "dynamic", id) ||
				markers.some((marker) => article.text.includes(marker)) ||
				(summary &&
					article.sections.some((node) => hasExactPrivateText(node, [summary])))
			) {
				failures.push(`Draft dynamic ${id} found in ${article.file}`);
			}
		}
	}

	const protectedAlbums = galleryConfig.albums.filter(({ password }) =>
		password?.trim(),
	);
	for (const { id } of protectedAlbums) {
		if (
			hasContentRoute(raw, "gallery", id) ||
			entries.some(({ relations }) =>
				relations?.some(
					(relation) => relation.kind === "gallery" && relation.id === id,
				),
			)
		)
			failures.push(`Protected album ${id} found in ${dynamicApiFile}`);
		for (const artifact of dynamicArtifacts) {
			let blockedLink = false;
			visit(fromHtml(artifact.raw, { fragment: true }), "element", (node) => {
				if (!Object.hasOwn(node.properties, "dataDynamicRelations")) return;
				visit(node, "element", ({ properties: { href } }) => {
					if (typeof href === "string" && hasContentRoute(href, "gallery", id))
						blockedLink = true;
				});
			});
			if (blockedLink)
				failures.push(
					`Protected album ${id} relation found in ${artifact.file}`,
				);
		}
	}
}

const privateKeys = Object.keys(encryptedCreationMetadata);
const archiveMetadataKeys = ["creation", "kind", "status"];
const privateDataAttributes = [
	"dataCreation",
	"dataKind",
	"dataStatus",
	"dataColophon",
	"dataSummary",
	"dataAiUsage",
	"dataContentKind",
	"dataSpoiler",
	"dataWritingStatus",
];

function hasPrivateMetadata(value: Record<string, unknown>): boolean {
	return [...privateKeys, ...archiveMetadataKeys].some((key) =>
		Object.hasOwn(value, key),
	);
}

function feedText(raw: string): string {
	const decoded = htmlText(
		raw.replaceAll("<![CDATA[", "").replaceAll("]]>", ""),
	);
	return normalize(htmlText(decoded));
}

function exposesPrivateFeedMetadata(
	raw: string,
	slug: string,
	markers: string[],
): boolean {
	for (const [entry] of raw.matchAll(
		/<(item|entry)\b[^>]*>[\s\S]*?<\/\1>/giu,
	)) {
		const link = entry.match(
			/<link(?:\s[^>]*href=["']([^"']+)["'][^>]*>|>([^<]+)<\/link>)/iu,
		);
		if (!link || !hasPostRoute(link[1] ?? link[2], slug)) continue;
		if (privateKeys.some((key) => new RegExp(`<${key}\\b`, "iu").test(entry)))
			return true;
		for (const [, body] of entry.matchAll(
			/<(?:description|content(?::encoded)?)\b[^>]*>([\s\S]*?)<\/(?:description|content(?::encoded)?)>/giu,
		)) {
			const text = feedText(body);
			if (markers.some((marker) => text.includes(marker))) return true;
			if (
				exposesPrivateArticleMarkup(
					body.replaceAll("<![CDATA[", "").replaceAll("]]>", ""),
				)
			)
				return true;
		}
	}
	return false;
}

function hasExactPrivateText(node: Element, markers: string[]): boolean {
	let exposed = false;
	visit(node, "text", ({ value }) => {
		if (markers.includes(normalize(value))) exposed = true;
	});
	return exposed;
}

function exposesPrivateArticleMarkup(
	html: string,
	markers: string[] = [],
): boolean {
	let exposed = false;
	visit(fromHtml(html, { fragment: true }), "element", (node) => {
		const { properties } = node;
		const classes = properties.className;
		if (
			Object.hasOwn(properties, "dataPostSpoiler") ||
			Object.hasOwn(properties, "dataPostSummary") ||
			(Array.isArray(classes) && classes.includes("post-colophon")) ||
			privateDataAttributes.some((key) => Object.hasOwn(properties, key)) ||
			(properties.id === "post-container" && hasExactPrivateText(node, markers))
		)
			exposed = true;
	});
	return exposed;
}

function checkPrivacy(root = resolveSiteRoot()): void {
	if (!existsSync(root))
		throw new Error("dist is missing. Run pnpm build first.");

	const posts = globSync("**/*.{md,mdx}", {
		cwd: "src/content/posts",
		posix: true,
	}).map((file) => {
		const { data, content } = matter(
			readFileSync(join("src/content/posts", file), "utf8"),
		);
		const slug = contentSlug(file, data.slug);
		return {
			slug,
			title: String(data.title),
			draft: data.draft === true,
			encrypted: data.encrypted === true || Boolean(data.password?.trim()),
			content,
			description: String(data.description ?? ""),
			publicText: [
				data.title,
				data.author,
				data.category,
				data.passwordHint,
				...(Array.isArray(data.tags) ? data.tags : []),
			]
				.filter((value): value is string => typeof value === "string")
				.map(normalize),
			privateText: [
				data.summary,
				data.colophon?.note,
				data.colophon?.location,
				data.colophon?.label,
				data.colophon?.stamp,
				data.colophon?.stampImage,
			].filter(
				(value): value is string => typeof value === "string" && !!value.trim(),
			),
		};
	});
	const feeds = [
		"rss.xml",
		"atom.xml",
		"llms.txt",
		...globSync("{llms?*.txt,rss/index.html,atom/index.html}", {
			cwd: root,
			posix: true,
		}),
	].map((file) => {
		const raw = readFileSync(join(root, file), "utf8");
		return { file, raw, text: feedText(raw) };
	});
	const articlePages = new Map(
		globSync("posts/**/*.html", { cwd: root, posix: true }).map((file) => {
			const raw = readFileSync(join(root, file), "utf8");
			return [file, { file, raw, text: normalize(htmlText(raw)) }];
		}),
	);
	const archiveFile = "archive/index.html";
	const archiveRaw = readFileSync(join(root, archiveFile), "utf8");
	const archive = {
		file: archiveFile,
		raw: archiveRaw,
		text: normalize(htmlText(archiveRaw)),
	};
	const archiveRows = new Map<string, Element>();
	visit(fromHtml(archiveRaw, { fragment: true }), "element", (node) => {
		const { tagName, properties } = node;
		const { href, className } = properties;
		if (
			tagName === "a" &&
			typeof href === "string" &&
			Array.isArray(className) &&
			className.includes("archive-post")
		)
			archiveRows.set(href, node);
	});
	const apiFile = "api/allPostMeta.json";
	const apiRaw = readFileSync(join(root, apiFile), "utf8");
	const apiPosts: (Record<string, unknown> & { id: string })[] =
		JSON.parse(apiRaw);
	const api = {
		file: apiFile,
		raw: apiRaw,
		text: normalize(JSON.stringify(apiPosts)),
	};
	const fragmentFiles = globSync("pagefind/fragment/*.pf_fragment", {
		cwd: root,
		posix: true,
	});
	const manifest: { languages: Record<string, { page_count: number }> } =
		JSON.parse(
			readFileSync(join(root, "pagefind/pagefind-entry.json"), "utf8"),
		);
	const pageCount = Object.values(manifest.languages).reduce(
		(total, language) => total + language.page_count,
		0,
	);
	if (!pageCount || fragmentFiles.length < pageCount) {
		throw new Error("Pagefind search fragments are missing or incomplete.");
	}
	const fragments = fragmentFiles.map((file) => {
		const payload = gunzipSync(readFileSync(join(root, file))).toString("utf8");
		// Pagefind 1.x prefixes its compressed search result JSON with this marker.
		const header = "pagefind_dcd";
		if (!payload.startsWith(header))
			throw new Error(`Invalid Pagefind fragment: ${file}`);
		const raw = payload.slice(header.length);
		const {
			url,
			content,
			meta,
			filters,
		}: {
			url: string;
			content: string;
			meta?: Record<string, unknown>;
			filters?: Record<string, unknown>;
		} = JSON.parse(raw);
		return {
			file,
			raw,
			url: decodeURI(url),
			text: normalize(content),
			meta,
			filters,
		};
	});

	const failures: string[] = [];
	checkRelationPrivacy(root, posts, articlePages, failures);
	let positiveControl = false;
	for (const {
		slug,
		title,
		draft,
		encrypted,
		content,
		privateText,
		publicText,
	} of posts) {
		const route = `/posts/${slug}/`;
		const file = `posts/${slug}/index.html`;
		const article = articlePages.get(file);
		const metadata = apiPosts.find(
			({ id }) => id.replace(/\.mdx?$/iu, "") === slug,
		);
		const archiveRow = [...archiveRows.entries()].find(([href]) =>
			hasPostRoute(href, slug),
		)?.[1];
		if (draft) {
			if (article) failures.push(`Draft page generated: ${file}`);
			if (archiveRow || hasPostRoute(archive.raw, slug))
				failures.push(`Draft ${slug} found in ${archive.file}`);
			if (metadata) failures.push(`Draft ${slug} found in ${api.file}`);
			if (fragments.some((fragment) => hasPostRoute(fragment.url, slug)))
				failures.push(`Draft ${slug} found in Pagefind`);
			for (const feed of feeds) {
				if (
					hasPostRoute(feed.raw, slug) ||
					feed.text.includes(normalize(title))
				)
					failures.push(`Draft ${slug} found in ${feed.file}`);
			}
		}
		if (encrypted) {
			const normalizedTitle = normalize(title);
			const creationMarkers = privateText
				.map(normalize)
				.filter((marker) => marker && !normalizedTitle.includes(marker));
			const scopedMarkers = creationMarkers.filter(
				(marker) =>
					!publicText.some((publicValue) => publicValue.includes(marker)),
			);
			if (
				archiveRow &&
				(privateDataAttributes.some((key) =>
					Boolean(archiveRow.properties[key]),
				) ||
					hasExactPrivateText(archiveRow, scopedMarkers))
			)
				failures.push(
					`Encrypted creation metadata from ${slug} found in ${archive.file}`,
				);
			if (
				metadata &&
				(hasPrivateMetadata(metadata) || metadata.description !== "")
			)
				failures.push(
					`Encrypted creation metadata from ${slug} found in ${api.file}`,
				);
			if (article && exposesPrivateArticleMarkup(article.raw, scopedMarkers))
				failures.push(
					`Encrypted creation markup from ${slug} found in ${file}`,
				);
			for (const feed of feeds) {
				if (exposesPrivateFeedMetadata(feed.raw, slug, creationMarkers))
					failures.push(
						`Encrypted creation metadata from ${slug} found in ${feed.file}`,
					);
			}
			for (const fragment of fragments) {
				if (
					hasPostRoute(fragment.url, slug) &&
					((fragment.meta && hasPrivateMetadata(fragment.meta)) ||
						(fragment.filters && hasPrivateMetadata(fragment.filters)) ||
						creationMarkers.some((marker) => fragment.text.includes(marker)))
				)
					failures.push(
						`Encrypted creation metadata from ${slug} found in ${fragment.file}`,
					);
			}
			const markers = bodyMarkers(content, title);
			if (markers.length === 0)
				failures.push(`No distinct prose to check for ${slug}`);
			for (const artifact of [
				...articlePages.values(),
				...feeds,
				...fragments,
				archive,
				api,
			]) {
				const raw = normalize(artifact.raw);
				if (
					markers.some(
						(marker) => artifact.text.includes(marker) || raw.includes(marker),
					)
				) {
					failures.push(
						`Encrypted body from ${slug} found in ${artifact.file}`,
					);
				}
				// Short labels and locations can coincide with public copy. Check
				// those in the post's structured output, and scan for distinct text globally.
				if (
					creationMarkers.some(
						(marker) =>
							Array.from(marker).length >= 8 &&
							(artifact.text.includes(marker) || raw.includes(marker)),
					)
				) {
					failures.push(
						`Encrypted creation text from ${slug} found in ${artifact.file}`,
					);
				}
			}
		} else if (!draft && !positiveControl) {
			const markers = bodyMarkers(content, title);
			positiveControl =
				!!article &&
				fragments.some(
					(fragment) =>
						fragment.url === route &&
						markers.some(
							(marker) =>
								article.text.includes(marker) && fragment.text.includes(marker),
						),
				);
		}
	}
	if (!positiveControl)
		throw new Error("No public post body found in both HTML and Pagefind.");
	if (failures.length) throw new Error(failures.join("\n"));
	console.log(
		`Privacy check passed for ${root} (drafts, encrypted prose and metadata, content relations, and Pagefind positive control).`,
	);
}

checkPrivacy(process.argv[2]);
