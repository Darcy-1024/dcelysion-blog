export const primary = {
	home: ["首页", "home-3"],
	posts: ["文章", "document"],
	notes: ["动态", "quill-pen"],
	comments: ["评论", "comment"],
	users: ["用户管理", "group"],
	wallpapers: ["壁纸管理", "mountain-2"],
	music: ["音乐管理", "music-2"],
};
export const more = {
	analytics: ["访问分析", "chart-bar"],
	history: ["发布记录", "history"],
	settings: ["站点设置", "settings-3"],
};
export const pages = {
	...primary,
	...more,
	account: ["个人资料", "user-3"],
	sessions: ["登录会话", "computer"],
	write: ["写文章", "edit-4"],
};
export type Page = keyof typeof pages;
export const navGroups: { label: string; keys: Page[] }[] = [
	{ label: "", keys: ["home"] },
	{ label: "内容", keys: ["posts", "notes", "comments"] },
	{ label: "资源", keys: ["wallpapers", "music"] },
	{ label: "运营", keys: ["analytics", "history"] },
	{ label: "管理", keys: ["settings", "users"] },
];
const aliases: Record<string, Page> = {
	overview: "home",
	memos: "notes",
	dynamic: "notes",
	media: "wallpapers",
	"config/gallery": "wallpapers",
	"config/music": "music",
	"config/settings": "settings",
	config: "settings",
	publishing: "history",
};
export function route(hash: string) {
	const [key, query] = hash.replace(/^#\/?/, "").split("?");
	const path = key.trim().toLowerCase();
	const page: Page = Object.hasOwn(pages, path)
		? (path as Page)
		: Object.hasOwn(aliases, path)
			? aliases[path]
			: "home";
	return { page, params: new URLSearchParams(query) };
}
