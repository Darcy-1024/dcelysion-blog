import { readFile } from "node:fs/promises";
import { fromHtml } from "hast-util-from-html";
import { fetchPublicText } from "../../scripts/lib/snapshot-io.js";
import {
	defaults,
	deskPages,
	publicLink,
} from "../../src/config/contracts/desk.js";
import { baseFriends } from "../../src/config/friendsConfig.js";
import { baseNavigation } from "../../src/config/navBarConfig.js";
import { pageRegistry } from "../../src/config/pageRegistry.js";
import { baseProfile } from "../../src/config/profileConfig.js";
import type { FriendWeightsSnapshot } from "../../src/types/friendsConfig.js";
import { siteKey } from "../../src/utils/site-key.js";
import type { SiteDefaults } from "../shared/site-settings.js";
import type { AdminConfig } from "./config.js";

export async function siteDefaults(config: AdminConfig): Promise<SiteDefaults> {
	const weights: Record<string, number> = {};
	let checked: string | null = null;
	if (config.friendSnapshot)
		try {
			const file: FriendWeightsSnapshot = JSON.parse(
				await readFile(config.friendSnapshot, "utf8"),
			);
			if (
				file.version === 1 &&
				Array.isArray(file.friends) &&
				Number.isFinite(Date.parse(file.generatedAt))
			) {
				for (const row of file.friends)
					if (Number.isFinite(row.weight) && row.weight >= 0) {
						weights[siteKey(row.siteUrl)] = row.weight;
					}
				checked = file.generatedAt;
			}
		} catch {
			/* The same source baseline as the offline public page. */
		}
	const entry = ({ name, url }: { name: string; url: string }) => ({
		name,
		url,
		enabled: true,
	});
	return {
		checked,
		weights,
		probe: config.friendProbe === true,
		values: {
			...defaults,
			profile: {
				...baseProfile,
				avatar: baseProfile.avatar || "",
				bio: baseProfile.bio || "",
				links: baseProfile.links as SiteDefaults["values"]["profile"]["links"],
			},
			navigation: baseNavigation
				.filter((r) => !r.children?.every((c) => c.pageKey === "sponsor"))
				.map((r) => ({
					...entry(r),
					...(r.children ? { children: r.children.map(entry) } : {}),
				})),
			pages: Object.fromEntries(
				deskPages.map((key) => [key, pageRegistry[key].defaultEnabled]),
			),
			friends: baseFriends.map(({ weightProbe: _probe, ...row }) => row),
		},
	};
}
export function extractSite(text: string, url: URL) {
	const doc = fromHtml(text);
	const root = doc.children.find(
		(c) => c.type === "element" && c.tagName === "html",
	);
	const head =
		root?.type === "element"
			? root.children.find((c) => c.type === "element" && c.tagName === "head")
			: null;
	let title = "";
	let desc = "";
	let feed = "";
	let imgurl = "";
	for (const node of head?.type === "element" ? head.children : []) {
		if (node.type !== "element") continue;
		const p = node.properties;
		if (node.tagName === "title")
			title = node.children
				.map((c) => (c.type === "text" ? c.value : ""))
				.join("")
				.trim()
				.slice(0, 200);
		if (node.tagName === "meta" && p.name === "description")
			desc = String(p.content || "").slice(0, 500);
		if (node.tagName === "link" && typeof p.href === "string") {
			const href = URL.parse(p.href, url)?.href;
			if (!href || !publicLink(href, true)) continue;
			if (String(p.rel).includes("icon")) imgurl ||= href;
			if (/^application\/(rss|atom)\+xml/i.test(String(p.type))) feed ||= href;
		}
	}
	return { title, desc, feed, imgurl };
}
let active = 0;
const calls: number[] = [];
export async function inspectFriend(value: unknown) {
	if (
		typeof value !== "string" ||
		!publicLink(value, true) ||
		new URL(value).port
	)
		throw Error("URL");
	const now = Date.now();
	while (calls.length && calls[0] < now - 60000) calls.shift();
	if (active >= 2 || calls.length >= 12) throw Error("LIMIT");
	active++;
	calls.push(now);
	try {
		const response = await fetchPublicText(
			new URL(value),
			AbortSignal.timeout(6000),
			{ maxBytes: 512 * 1024, httpsOnly: true },
		);
		return {
			status: response.status,
			...extractSite(response.text, response.url),
		};
	} finally {
		active--;
	}
}
