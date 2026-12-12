import { siteConfig } from "@/config";

export type PostListLayout = "list" | "grid";

export const postListLayoutKey = "postListLayout";
export const layoutChangeEvent = "layoutChange";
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
): PostListLayout {
	if (width < 380) return "grid";
	if (saved === "list" || saved === "grid") return saved;
	return width < 780 ? mobile : desktop;
}

export function getDefaultLayout(width: number): PostListLayout {
	return resolvePostListLayout(width, null, defaultLayout, mobileDefaultLayout);
}

export function getLayout(): PostListLayout {
	return resolvePostListLayout(
		window.innerWidth,
		localStorage.getItem(postListLayoutKey),
		defaultLayout,
		mobileDefaultLayout,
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
