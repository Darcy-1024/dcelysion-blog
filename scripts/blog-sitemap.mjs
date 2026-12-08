import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import sitemap from "@astrojs/sitemap";
import { fromHtml } from "hast-util-from-html";
import { parseSitemap, parseSitemapIndex } from "sitemap";
import { visit } from "unist-util-visit";

const postsPrefix = "/posts/";

export function articleLastmod(html, expectedUrl) {
	let canonical;
	let published;
	let updated;
	let noindex = false;
	visit(fromHtml(html), "element", ({ tagName, properties }) => {
		if (tagName === "link" && properties.rel?.includes("canonical")) {
			canonical = properties.href;
		}
		if (tagName !== "meta") return;
		if (properties.property === "article:published_time")
			published = properties.content;
		if (properties.property === "article:modified_time")
			updated = properties.content;
		if (
			typeof properties.name === "string" &&
			/^(robots|googlebot)$/i.test(properties.name)
		) {
			noindex ||= /(?:^|[\s,])(?:noindex|none)(?:$|[\s,])/i.test(
				String(properties.content),
			);
		}
	});
	if (noindex) return undefined;
	if (canonical !== expectedUrl)
		throw new Error(`Unexpected article canonical URL: ${expectedUrl}`);
	const date = updated ?? published;
	if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) {
		throw new Error(
			`Missing or invalid article modification date: ${expectedUrl}`,
		);
	}
	return new Date(date).toISOString();
}

export async function readPublicArticleDates(dir, site) {
	// The production metadata omits drafts; the password flag excludes protected posts.
	const posts = JSON.parse(
		await readFile(new URL("api/allPostMeta.json", dir), "utf8"),
	);
	const dates = new Map();
	for (const { id, password } of posts) {
		if (password !== false) continue;
		const segments = id.replace(/\.(?:md|mdx|markdown)$/i, "").split("/");
		if (
			segments.some(
				(segment) =>
					!segment || segment.startsWith(".") || segment.includes("\\"),
			)
		) {
			throw new Error("Invalid public article path");
		}
		const pathname = `${postsPrefix}${segments.map(encodeURIComponent).join("/")}/`;
		const canonical = new URL(pathname, site).href;
		const html = await readFile(
			new URL(`${pathname.slice(1)}index.html`, dir),
			"utf8",
		);
		const date = articleLastmod(html, canonical);
		if (date) dates.set(canonical, date);
	}
	return dates;
}

export async function verifyBlogSitemap(dir, site, articleDates) {
	const home = new URL("/", site);
	const children = await parseSitemapIndex(
		createReadStream(new URL("sitemap-index.xml", dir)),
	);
	if (children.length === 0) throw new Error("Sitemap index has no child maps");
	const seen = new Set();
	for (const { url } of children) {
		const child = new URL(url);
		if (
			child.href !== `${home.origin}${child.pathname}` ||
			!/^\/sitemap-\d+\.xml$/.test(child.pathname)
		) {
			throw new Error(`Unexpected sitemap child URL: ${url}`);
		}
		const entries = await parseSitemap(
			createReadStream(new URL(child.pathname.slice(1), dir)),
		);
		for (const { url: page, lastmod } of entries) {
			const location = new URL(page);
			if (
				location.href !== `${home.origin}${location.pathname}` ||
				seen.has(location.href)
			) {
				throw new Error(`Unexpected or duplicate sitemap URL: ${page}`);
			}
			if (
				location.pathname.startsWith(postsPrefix) &&
				(!articleDates.has(location.href) ||
					articleDates.get(location.href) !== lastmod)
			) {
				throw new Error(`Unexpected sitemap article or lastmod: ${page}`);
			}
			seen.add(location.href);
		}
	}
	if (!seen.has(home.href))
		throw new Error("Sitemap is missing the canonical homepage");
	for (const article of articleDates.keys()) {
		if (!seen.has(article))
			throw new Error(`Sitemap is missing public article: ${article}`);
	}
}

export function blogSitemap({ site, filter }) {
	let articleDates = new Map();
	const integration = sitemap({
		filter,
		serialize(item) {
			if (!new URL(item.url).pathname.startsWith(postsPrefix)) return item;
			const lastmod = articleDates.get(item.url);
			return lastmod ? { ...item, lastmod } : undefined;
		},
	});
	const buildSitemap = integration.hooks["astro:build:done"];
	integration.hooks["astro:build:done"] = async (context) => {
		articleDates = await readPublicArticleDates(context.dir, site);
		await buildSitemap(context);
		await verifyBlogSitemap(context.dir, site, articleDates);
		context.logger.info(
			`Verified canonical sitemap and ${articleDates.size} public article dates.`,
		);
	};
	return integration;
}
