import { getSortedPosts } from "@utils/content-utils";
import {
	buildAtomFeed,
	type FeedEntry,
	renderFeedEntries,
} from "@utils/feed-utils";
import type { APIContext } from "astro";
import { profileConfig, siteConfig } from "@/config";
import { desk } from "@/config/manifest-adapters";
import pkg from "../../package.json";

export const prerender = true;

export async function GET(context: APIContext): Promise<Response> {
	const includeContent = (siteConfig.feed?.contentMode ?? "full") === "full";
	const site = context.site ?? new URL(siteConfig.site_url);
	let entries: FeedEntry[] = [];
	if (desk.sharing.rss) {
		const blog = await getSortedPosts();
		entries = await renderFeedEntries(blog, { site, includeContent });
	}
	const xml = buildAtomFeed({
		site,
		title: siteConfig.title,
		subtitle: siteConfig.subtitle || siteConfig.description || "",
		entries,
		authorName: profileConfig.name,
		generator: `Firefly v${pkg.version}`,
		includeContent,
	});
	return new Response(xml, {
		headers: { "Content-Type": "application/atom+xml; charset=utf-8" },
	});
}
