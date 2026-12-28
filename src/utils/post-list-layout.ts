import { siteConfig } from "@/config";

export type PostListLayout = "list" | "grid";

export const postListLayoutKey = "postListLayout";
export const layoutChangeEvent = "layoutChange";
export const POST_LIST_MIN_WIDTH = 380;
export const defaultLayout: PostListLayout =
	siteConfig.postListLayout.defaultMode || "list";
export const mobileDefaultLayout: PostListLayout =
	siteConfig.postListLayout.mobileDefaultMode || defaultLayout;

// Kept self-contained so PostPage can use the same function before first paint.
export function resolvePostListLayout(
	width: number,
	saved: string | null,
	desktop: PostListLayout,
	mobile: PostListLayout,
	minWidth = 380, // Match POST_LIST_MIN_WIDTH in the serialized first-paint script.
): PostListLayout {
	if (width < minWidth) return "grid";
	if (saved === "list" || saved === "grid") return saved;
	return width < 780 ? mobile : desktop;
}

export function getDefaultLayout(width: number): PostListLayout {
	return resolvePostListLayout(
		width,
		null,
		defaultLayout,
		mobileDefaultLayout,
		POST_LIST_MIN_WIDTH,
	);
}

export function getLayout(): PostListLayout {
	return resolvePostListLayout(
		window.innerWidth,
		localStorage.getItem(postListLayoutKey),
		defaultLayout,
		mobileDefaultLayout,
		POST_LIST_MIN_WIDTH,
	);
}

function notifyLayout(): PostListLayout {
	const layout = getLayout();
	window.dispatchEvent(
		new CustomEvent(layoutChangeEvent, { detail: { layout } }),
	);
	return layout;
}

export function setLayout(layout: PostListLayout): PostListLayout {
	localStorage.setItem(postListLayoutKey, layout);
	return notifyLayout();
}

export function resetLayout(): PostListLayout {
	localStorage.removeItem(postListLayoutKey);
	return notifyLayout();
}
