import { isArticleDetailPage } from "@/utils/url-utils";
import { commentConfig } from "./commentConfig";
import { type PageKey, pageRegistry } from "./pageRegistry";
import { siteConfig } from "./siteConfig";

export type FabItemId =
	| "floating-toc"
	| "immersive-reading"
	| "immersive-toc"
	| "back-to-comment"
	| "back-to-home"
	| "back-to-top";

export type FabDeviceTarget = "all" | "desktop" | "mobile";

export type FabPageScope =
	| "all"
	| "post"
	| "non-home"
	| {
			include?: readonly PageKey[];
			exclude?: readonly PageKey[];
	  };

export interface FabItemConfig {
	id: FabItemId;
	enabled: boolean;
	order: number;
	devices: FabDeviceTarget;
	pages: FabPageScope;
}

export interface FabConfig {
	enable: boolean;
	items: readonly FabItemConfig[];
}

const immersiveReadingEnabled =
	siteConfig.post.immersiveReading?.enable !== false;
const immersiveTocEnabled =
	immersiveReadingEnabled &&
	siteConfig.post.immersiveReading?.tocEnabled !== false;
const commentsEnabled = commentConfig.type !== "none";

export const fabConfig: FabConfig = {
	enable: true,
	items: [
		{
			id: "floating-toc",
			enabled: siteConfig.post.immersiveReading?.tocEnabled !== false,
			order: 10,
			devices: "desktop",
			pages: "post",
		},
		{
			id: "immersive-reading",
			enabled: immersiveReadingEnabled,
			order: 20,
			devices: "all",
			pages: "post",
		},
		{
			id: "immersive-toc",
			enabled: immersiveTocEnabled,
			order: 30,
			devices: "all",
			pages: "post",
		},
		{
			id: "back-to-comment",
			enabled: commentsEnabled,
			order: 40,
			devices: "all",
			pages: {
				include: ["guestbook", "dynamic", "friends"],
			},
		},
		{
			id: "back-to-home",
			enabled: true,
			order: 50,
			devices: "all",
			pages: "non-home",
		},
		{
			id: "back-to-top",
			enabled: true,
			order: 60,
			devices: "all",
			pages: "all",
		},
	],
};

/** SSR 直出设备响应式类，避免客户端再切显隐导致 CLS */
export function resolveFabDeviceClass(devices: FabDeviceTarget): string {
	if (devices === "desktop") return "fab-desktop";
	if (devices === "mobile") return "fab-mobile";
	return "";
}

/** 基于 pageRegistry 解析当前路径所属页面标识 */
export function resolveFabPageKey(
	pathname: string,
): PageKey | "home" | "post" | "default" {
	const base = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
	const path =
		base && (pathname === base || pathname.startsWith(`${base}/`))
			? pathname.slice(base.length)
			: pathname;
	const normalized = path.endsWith("/") ? path : `${path}/`;
	if (normalized === "/") return "home";
	if (isArticleDetailPage(normalized)) return "post";
	for (const key of Object.keys(pageRegistry) as PageKey[]) {
		const route = pageRegistry[key];
		if (
			normalized === route.path ||
			(route.descendants && normalized.startsWith(route.path))
		) {
			return key;
		}
	}
	return "default";
}

/** 仅返回已启用且排序后的 FAB 项（关闭项零 DOM 输出） */
export function getEnabledFabItems(): FabItemConfig[] {
	if (!fabConfig.enable) return [];
	return fabConfig.items
		.filter((item) => item.enabled)
		.sort((a, b) => a.order - b.order);
}

/** FAB 常驻于 Swup 外壳，SSR 与切页时共用同一页面规则。 */
export function isFabVisibleOnPage(
	scope: FabPageScope,
	page: ReturnType<typeof resolveFabPageKey>,
): boolean {
	if (scope === "all") return true;
	if (scope === "post") return page === "post";
	if (scope === "non-home") return page !== "home";
	return (
		(!scope.include || scope.include.some((key) => key === page)) &&
		!scope.exclude?.some((key) => key === page)
	);
}
