import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
	articleLastmod,
	readPublicArticleDates,
	verifyBlogSitemap,
} from "./blog-sitemap.mjs";

const site = "https://blog.dcelysion.cn/";
const article = `${site}posts/article/`;
const published = "2026-06-01T00:00:00.000Z";
const updated = "2026-07-01T00:00:00.000Z";
const articleHtml = `<link rel="canonical" href="${article}"><meta property="article:published_time" content="${published}">`;
const index = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${site}sitemap-0.xml</loc></sitemap></sitemapindex>`;
const url = (loc, lastmod) =>
	`<url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
const sitemap = (...entries) =>
	`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join("")}</urlset>`;

test("article date uses modified metadata, then publication date, never the build date", () => {
	assert.equal(articleLastmod(articleHtml, article), published);
	assert.equal(
		articleLastmod(
			`${articleHtml}<meta property="article:modified_time" content="${updated}">`,
			article,
		),
		updated,
	);
	assert.equal(
		articleLastmod(
			`${articleHtml}<meta name="robots" content="NOINDEX, noarchive">`,
			article,
		),
		undefined,
	);
	assert.throws(
		() => articleLastmod(articleHtml, `${site}posts/other/`),
		/canonical/,
	);
});

test("only indexed public article metadata is allowed in generated sitemaps", async () => {
	const dir = pathToFileURL(
		`${await mkdtemp(path.join(tmpdir(), "blog-sitemap-"))}${path.sep}`,
	);
	const write = (file, data) => writeFile(new URL(file, dir), data);
	await mkdir(new URL("api/", dir));
	await mkdir(new URL("posts/article/", dir), { recursive: true });
	await write(
		"api/allPostMeta.json",
		JSON.stringify([
			{ id: "article", password: false },
			{ id: "locked", password: true },
		]),
	);
	await write("posts/article/index.html", articleHtml);
	const dates = await readPublicArticleDates(dir, site);
	assert.deepEqual([...dates], [[article, published]]);
	await write("sitemap-index.xml", index);
	await write("sitemap-0.xml", sitemap(url(site), url(article, published)));
	await verifyBlogSitemap(dir, site, dates);

	await write("sitemap-0.xml", sitemap(url(site), url(article, updated)));
	await assert.rejects(verifyBlogSitemap(dir, site, dates), /lastmod/);
	await write("sitemap-0.xml", sitemap(url(site)));
	await assert.rejects(
		verifyBlogSitemap(dir, site, dates),
		/missing public article/,
	);
	await write(
		"sitemap-0.xml",
		sitemap(
			url(site),
			url(article, published),
			url(`${site}posts/draft/`, published),
		),
	);
	await assert.rejects(
		verifyBlogSitemap(dir, site, dates),
		/Unexpected sitemap article/,
	);
	await write(
		"sitemap-0.xml",
		sitemap(
			url(site),
			url(article, published),
			url("https://blog-eo.dcelysion.cn/"),
		),
	);
	await assert.rejects(
		verifyBlogSitemap(dir, site, dates),
		/Unexpected or duplicate sitemap URL/,
	);
});
