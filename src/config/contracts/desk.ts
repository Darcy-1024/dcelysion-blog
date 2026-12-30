import { z } from "astro/zod";
import { now as defaultNow } from "../../data/now.js";
import { type PageKey, pageRegistry } from "../pageRegistry.js";
import { mergeConfig } from "./merge.js";

type DeskPage = Exclude<PageKey, "sponsor">;
type NamedLink = { name: string; url: string };
type NavigationLink = NamedLink & { enabled: boolean };
export type DeskFriend = {
	title: string;
	siteurl: string;
	imgurl: string;
	desc: string;
	feed?: string;
	tags?: string[];
	enabled: boolean;
	weight: number;
	fixedWeight?: boolean;
	automaticWeight?: number;
};
type ProfileIcon =
	| "fa7-brands:qq"
	| "fa7-brands:bilibili"
	| "fa7-solid:envelope"
	| "fa7-solid:rss"
	| "fa7-solid:link"
	| "fa7-brands:github";

export type Desk = Partial<{
	icon: string;
	startDate: string;
	now: NowPage;
	profile: {
		avatar: string;
		name: string;
		bio: string;
		links: (NamedLink & { icon: ProfileIcon; showName?: boolean })[];
	};
	announcement: {
		enabled: boolean;
		title: string;
		content: string;
		url: string;
		label: string;
		start: string;
		end: string;
	};
	friends: DeskFriend[];
	navigation: (NavigationLink & { children?: NavigationLink[] })[];
	pages: Partial<Record<DeskPage, boolean>>;
	appearance: {
		hue: number;
		mode: "system" | "light" | "dark";
		layout: "list" | "grid";
		mobileLayout: "list" | "grid";
		border: boolean;
		followTheme: boolean;
		wallpaper: "banner" | "fullscreen" | "overlay" | "none";
		banner: boolean;
		bannerTitle: string;
		sakura: boolean;
	};
	sidebar: { type: (typeof widgets)[number]; enabled: boolean }[];
	reading: {
		toc: boolean;
		immersive: boolean;
		related: boolean;
		minutes: boolean;
		outdated: number;
	};
	comments: boolean;
	footer: {
		copyright: string;
		registration: string;
		url: string;
		links: NamedLink[];
	};
	sharing: {
		rss: boolean;
		mode: "full" | "summary";
		share: boolean;
		cover: string;
	};
}>;
type DeskDefaults = Omit<
	Required<Desk>,
	"profile" | "friends" | "navigation" | "pages"
>;
export type ResolvedDesk = Desk & DeskDefaults;

const text = z
	.string()
	.max(500)
	.regex(/^[^\p{Cc}<>]*$/u, "请使用纯文本");
const name = text.refine((s) => !!s.trim(), "请填写名称");
const flag = z.boolean();
export function publicLink(value: string, absolute = false): boolean {
	if (
		!value ||
		value.length > 2048 ||
		/[\s<>"'\\]/u.test(value) ||
		/%(?:2f|5c|2e|00)/i.test(value)
	)
		return false;
	try {
		const local = value.startsWith("/") && !value.startsWith("//");
		const url = new URL(value, "https://invalid.local");
		return (
			(local
				? !absolute &&
					!/^\/(?:api|__|admin)(?:\/|$|_)/iu.test(url.pathname) &&
					!url.pathname.startsWith("/__")
				: /^https:\/\//i.test(value) &&
					url.protocol === "https:" &&
					url.hostname.includes(".")) &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
}
const link = z
	.string()
	.refine((s) => publicLink(s), "请填写 HTTPS 网址或站内路径");
const remote = z
	.string()
	.refine((s) => publicLink(s, true), "请填写 HTTPS 网址");
const nowText = z
	.string()
	.max(500, "请控制在 500 字以内")
	.regex(/^[^\p{Cc}<>]*(?:\n[^\p{Cc}<>]*)*$/u, "请使用纯文本")
	.refine((s) => !!s.trim(), "请填写内容");
export const nowPhotoFile: RegExp =
	/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]*\.(?:jpg|jpeg|png|avif|webp)$/u;
export type NowPage = {
	date: string;
	intro: string;
	photo: { entry: string; file: string; alt: string; caption: string } | null;
	notes: {
		title: string;
		text: string;
		link?: { label: string; path: string };
	}[];
};
const nowPageSchema: z.ZodType<NowPage> = z.strictObject({
	date: z.iso.date("请选择有效日期"),
	intro: nowText,
	photo: z
		.strictObject({
			entry: z
				.string()
				.max(200)
				.regex(/^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u, "请选择公开动态"),
			file: z.string().max(255).regex(nowPhotoFile, "请选择动态中的图片"),
			alt: name,
			caption: text,
		})
		.nullable(),
	notes: z
		.array(
			z.strictObject({
				title: name.max(30, "小标题最多 30 字"),
				text: nowText,
				link: z.strictObject({ label: name, path: link }).optional(),
			}),
		)
		.min(1, "请至少保留一条近况")
		.max(12, "最多添加 12 条近况"),
});
const image = z.union([
	link,
	z.string().regex(/^\/__admin_media\/[a-z0-9._/-]+$/i),
	z.literal(""),
	z.string().regex(/^\/__managed-media\/[a-f0-9-]{36}\/original$/),
]);
const time = z.union([
	z.literal(""),
	z.iso
		.datetime({ local: true, precision: -1 })
		.refine((v) => !v.endsWith("Z")),
]);
const pair = z.strictObject({ name, url: link });
const nav = pair.extend({ enabled: flag });
export const friendSchema: z.ZodType<DeskFriend> = z.strictObject({
	title: name,
	siteurl: remote,
	imgurl: z.union([remote, z.literal("")]),
	desc: text,
	feed: z.union([remote, z.literal("")]).optional(),
	tags: z.array(name).max(20).optional(),
	enabled: flag,
	weight: z.int().min(0).max(1000000000),
	fixedWeight: flag.optional(),
	automaticWeight: z.int().min(0).max(1000000000).optional(),
});
export const widgets = [
	"profile",
	"dynamic",
	"announcement",
	"music",
	"categories",
	"tags",
	"stats",
	"siteInfo",
	"calendar",
] as const;
export const deskPages: DeskPage[] = Object.keys(pageRegistry).filter(
	(key): key is Exclude<PageKey, "sponsor"> => key !== "sponsor",
);
export const deskSchema: z.ZodType<Desk> = z
	.strictObject({
		icon: image,
		startDate: z.iso.date(),
		now: nowPageSchema,
		profile: z.strictObject({
			avatar: z.union([image, z.literal("assets/images/asuka.jpg")]),
			name,
			bio: text,
			links: z
				.array(
					z.strictObject({
						name,
						url: z.union([
							link,
							z.string().regex(/^mailto:[\w.+-]+@[\w.-]+\.[a-z]+$/i),
						]),
						icon: z.enum([
							"fa7-brands:qq",
							"fa7-brands:bilibili",
							"fa7-solid:envelope",
							"fa7-solid:rss",
							"fa7-solid:link",
							"fa7-brands:github",
						]),
						showName: flag.optional(),
					}),
				)
				.max(24),
		}),
		announcement: z
			.strictObject({
				enabled: flag,
				title: text,
				content: z.string().max(3000),
				url: z.union([link, z.literal("")]),
				label: text,
				start: time,
				end: time,
			})
			.refine(
				(v) => !v.start || !v.end || v.start < v.end,
				"开始时间必须早于结束时间（北京时间）",
			),
		friends: z
			.array(friendSchema)
			.max(300)
			.refine(
				(rows) =>
					new Set(
						rows.map((r) =>
							(publicLink(r.siteurl, true)
								? new URL(r.siteurl).href
								: r.siteurl
							).replace(/\/$/, ""),
						),
					).size === rows.length,
				"站点网址重复",
			),
		navigation: z
			.array(
				nav.extend({
					url: z.union([link, z.literal("#")]),
					children: z.array(nav).max(40).optional(),
				}),
			)
			.max(40),
		pages: z.partialRecord(z.enum(deskPages), flag),
		appearance: z.strictObject({
			hue: z.int().min(0).max(359),
			mode: z.enum(["system", "light", "dark"]),
			layout: z.enum(["list", "grid"]),
			mobileLayout: z.enum(["list", "grid"]),
			border: flag,
			followTheme: flag,
			wallpaper: z.enum(["banner", "fullscreen", "overlay", "none"]),
			banner: flag,
			bannerTitle: text,
			sakura: flag,
		}),
		sidebar: z
			.array(z.strictObject({ type: z.enum(widgets), enabled: flag }))
			.length(widgets.length)
			.refine(
				(rows) => new Set(rows.map((v) => v.type)).size === widgets.length,
			),
		reading: z.strictObject({
			toc: flag,
			immersive: flag,
			related: flag,
			minutes: flag,
			outdated: z.int().min(0).max(3650),
		}),
		comments: flag,
		footer: z.strictObject({
			copyright: text,
			registration: text,
			url: z.union([link, z.literal("")]),
			links: z.array(pair).max(20),
		}),
		sharing: z.strictObject({
			rss: flag,
			mode: z.enum(["full", "summary"]),
			share: flag,
			cover: image,
		}),
	})
	.partial();
export const defaults: DeskDefaults = {
	icon: "",
	startDate: "2026-07-09",
	now: defaultNow,
	announcement: {
		enabled: false,
		title: "",
		content: "God’s in his heaven，All’s right with the world.",
		url: "/about/",
		label: "了解更多",
		start: "",
		end: "",
	},
	appearance: {
		hue: 308,
		mode: "system",
		layout: "list",
		mobileLayout: "grid",
		border: false,
		followTheme: false,
		wallpaper: "banner",
		banner: true,
		bannerTitle: "Welcome to DcElysion",
		sakura: false,
	},
	sidebar: widgets.map((type) => ({
		type,
		enabled: [
			"profile",
			"dynamic",
			"music",
			"announcement",
			"categories",
			"tags",
		].includes(type),
	})),
	reading: {
		toc: true,
		immersive: true,
		related: true,
		minutes: true,
		outdated: 0,
	},
	comments: true,
	footer: {
		copyright: "",
		registration: "萌ICP备Elysion1024",
		url: "https://icp.gov.moe/elysion1024.html",
		links: [],
	},
	sharing: { rss: true, mode: "full", share: true, cover: "" },
};
export function resolveDesk(input?: Desk): ResolvedDesk {
	return mergeConfig<ResolvedDesk>(defaults, input ?? {});
}
export function announcementActive(
	start: string,
	end: string,
	now: number = Date.now(),
): boolean {
	return (
		(!start || Date.parse(`${start}+08:00`) <= now) &&
		(!end || now < Date.parse(`${end}+08:00`))
	);
}
