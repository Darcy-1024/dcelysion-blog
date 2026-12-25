import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import {
	getPublicPostDescription,
	getSortedPostsList,
} from "@utils/content-utils";
import { getPostUrlBySlug, url } from "@utils/url-utils";
import type { APIRoute } from "astro";
import { siteConfig } from "@/config";
import {
	isRouteEnabled,
	type PageKey,
	pageRegistry,
} from "@/config/pageRegistry";

export const prerender = true;

const pageLabels: Record<PageKey, I18nKey> = {
	series: I18nKey.series,
	friends: I18nKey.friends,
	circle: I18nKey.circle,
	guestbook: I18nKey.guestbook,
	dynamic: I18nKey.dynamic,
	projects: I18nKey.projects,
	music: I18nKey.musicVinyl,
	footprint: I18nKey.footprint,
	gallery: I18nKey.gallery,
	booknav: I18nKey.booknav,
	bilibili: I18nKey.bilibili,
	bangumi: I18nKey.bangumi,
	vndb: I18nKey.vndb,
	mal: I18nKey.mal,
	sponsor: I18nKey.sponsor,
};

export const GET: APIRoute = async ({ site }) => {
	const base = site ?? new URL(siteConfig.site_url);
	const abs = (path: string) => new URL(path, base).href;
	const label = (value: string) =>
		value.replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ");
	const links = [
		[I18nKey.home, "/"],
		[I18nKey.archive, "/archive/"],
		[I18nKey.about, "/about/"],
	].map(([key, path]) => `- [${i18n(key as I18nKey)}](${abs(url(path))})`);

	const posts = (await getSortedPostsList()).filter(
		({ data }) => !data.draft && !data.encrypted,
	);
	const lines = [
		`# ${siteConfig.title}`,
		"",
		`> ${(siteConfig.description || siteConfig.subtitle || "").replace(/\s+/g, " ")}`,
		"",
		"## Key Pages",
		"",
		...links,
		"",
		"## Navigation",
		"",
	];
	for (const key of Object.keys(pageRegistry) as PageKey[]) {
		const { path } = pageRegistry[key];
		if (isRouteEnabled(path, siteConfig.pages)) {
			lines.push(`- [${i18n(pageLabels[key])}](${abs(url(path))})`);
		}
	}
	lines.push(
		"",
		"## Full Text",
		"",
		`- [Public articles in Markdown](${abs(url("/llms-full.txt"))})`,
	);
	lines.push("", "## Posts", "");
	for (const { data, id } of posts) {
		const link = abs(getPostUrlBySlug(id));
		const description = getPublicPostDescription(data)
			.replace(/\s+/g, " ")
			.trim();
		lines.push(
			`- [${label(data.title)}](<${link}>)${description ? `: ${description}` : ""}`,
		);
	}
	return new Response(`\uFEFF${lines.join("\n")}\n`, {
		headers: { "Content-Type": "text/plain; charset=utf-8" },
	});
};
