export const pageRegistry = {
	series: { path: "/series/", defaultEnabled: true, descendants: true },
	friends: { path: "/friends/", defaultEnabled: true, descendants: false },
	circle: { path: "/circle/", defaultEnabled: true, descendants: false },
	guestbook: { path: "/guestbook/", defaultEnabled: true, descendants: false },
	dynamic: { path: "/dynamic/", defaultEnabled: true, descendants: true },
	projects: { path: "/projects/", defaultEnabled: true, descendants: true },
	music: { path: "/music/", defaultEnabled: true, descendants: false },
	footprint: { path: "/footprint/", defaultEnabled: true, descendants: false },
	gallery: { path: "/gallery/", defaultEnabled: true, descendants: true },
	booknav: { path: "/booknav/", defaultEnabled: false, descendants: false },
	bilibili: { path: "/bilibili/", defaultEnabled: false, descendants: false },
	bangumi: { path: "/bangumi/", defaultEnabled: true, descendants: false },
	vndb: { path: "/vndb/", defaultEnabled: true, descendants: false },
	mal: { path: "/myanimelist/", defaultEnabled: false, descendants: false },
	sponsor: { path: "/sponsor/", defaultEnabled: false, descendants: false },
} as const;
export type PageKey = keyof typeof pageRegistry;
export type PageFlags = Record<PageKey, boolean>;
type CommentState = { showComment?: boolean; type?: string };

const keys = Object.keys(pageRegistry) as PageKey[];

export function resolvePageFlags(
	env: Record<string, unknown>,
	overrides?: Partial<PageFlags>,
): PageFlags {
	const flags = {} as PageFlags;
	for (const key of keys) {
		const raw = env[`PUBLIC_PAGES_${key.toUpperCase()}`];
		const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
		flags[key] = ["true", "1", "on", "yes", "enable", "enabled"].includes(value)
			? true
			: ["false", "0", "off", "no", "disable", "disabled"].includes(value)
				? false
				: (overrides?.[key] ?? pageRegistry[key].defaultEnabled);
	}
	return flags;
}

export function isRouteEnabled(
	pathname: string,
	flags: PageFlags,
	commentState?: CommentState,
): boolean {
	const path = pathname.endsWith("/") ? pathname : `${pathname}/`;
	if (path === `${pageRegistry.dynamic.path}comments/`) {
		return (
			flags.dynamic &&
			commentState?.showComment !== false &&
			Boolean(commentState?.type && commentState.type !== "none")
		);
	}
	for (const key of keys) {
		const route = pageRegistry[key];
		if (
			path === route.path ||
			(route.descendants && path.startsWith(route.path))
		)
			return flags[key];
	}
	return true;
}
