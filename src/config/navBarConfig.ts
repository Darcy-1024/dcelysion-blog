import {
	type NavBarConfig,
	type NavBarLink,
	type NavBarSearchConfig,
	NavBarSearchMethod,
} from "../types/navBarConfig";
import { desk } from "./manifest-adapters";
import { pageRegistry } from "./pageRegistry";

// ============================================================================
// 导航栏配置 - 根据顺序动态生成导航栏链接
// NavBar Configuration - Dynamically generate navigation bar links based on order
// ============================================================================
const getDynamicNavBarConfig = (): NavBarConfig => {
	// 基础导航栏链接
	const links: NavBarLink[] = [];

	// 主页
	links.push(LinkPresets.Home);

	// 文章及其子菜单
	links.push({
		name: "文章",
		url: "#",
		icon: "material-symbols:article",
		children: [
			// 归档
			LinkPresets.Archive,

			// 分类
			LinkPresets.Categories,

			// 标签
			LinkPresets.Tags,

			// 系列
			LinkPresets.Series,
		],
	});

	// 动态
	links.push(LinkPresets.Dynamic);

	// 相册
	links.push(LinkPresets.Gallery);

	//社交及其子菜单
	links.push({
		name: "社交",
		url: "#",
		icon: "material-symbols:group",
		children: [
			// 友链
			LinkPresets.Friends,

			// 朋友圈
			LinkPresets.Circle,

			// 留言
			LinkPresets.Guestbook,
		],
	});

	// 我的及其子菜单
	links.push({
		name: "我的",
		url: "#",
		icon: "material-symbols:person",
		children: [
			// 关于页面
			LinkPresets.About,

			// 此刻
			LinkPresets.Now,

			// 项目
			LinkPresets.Projects,

			// 我的歌单
			LinkPresets.Music,

			// 年度足迹
			LinkPresets.Footprint,

			// 书签导航
			LinkPresets.Booknav,

			// 哔哩哔哩追番
			LinkPresets.Bilibili,

			// 番组计划
			LinkPresets.Bangumi,

			// VNDB
			LinkPresets.VNDB,

			// MyAnimeList
			LinkPresets.MAL,
		],
	});

	// 关于及其子菜单
	links.push({
		name: "关于",
		url: "#",
		icon: "material-symbols:info",
		children: [
			// 打赏
			LinkPresets.Sponsor,
		],
	});

	// 自定义导航栏链接
	/*
	links.push({
		name: "链接",
		url: "#",
		icon: "material-symbols:link",
		// 子菜单
		children: [
			{
				name: "GitHub",
				url: "https://github.com/CuteLeaf/Firefly",
				external: false,
				icon: "fa7-brands:github",
			},
			{
				name: "Gitee",
				url: "https://gitee.com/CuteLeaf/Firefly",
				external: false,
				icon: "fa7-brands:gitee",
			},
			{
				name: "QQ交流群",
				url: "https://qm.qq.com/q/Nql06wlskw",
				external: false,
				icon: "fa7-brands:qq",
			},
			{
				name: "Firefly文档",
				url: "https://docs-firefly.cuteleaf.cn",
				external: false,
				icon: "material-symbols:docs",
			},
		],
	});
	*/

	// 文档链接
	// links.push({
	// 	name: "文档",
	// 	url: "https://docs-firefly.cuteleaf.cn",
	// 	external: true,
	// 	icon: "material-symbols:docs",
	// });

	return { links } as NavBarConfig;
};

// 导航搜索配置
export const navBarSearchConfig: NavBarSearchConfig = {
	method: NavBarSearchMethod.PageFind,
};

// ============================================================================
// 链接预设 - 可自由自定义导航栏链接的名称、图标和URL
// Link Presets - Allows free customization of the name, icon, and URL of navigation bar links
// ============================================================================
export const LinkPresets: Record<string, NavBarLink> = {
	Home: {
		name: "主页",
		url: "/",
		icon: "material-symbols:home",
	},
	Archive: {
		name: "归档",
		url: "/archive/",
		icon: "material-symbols:archive",
	},
	Categories: {
		name: "分类",
		url: "/categories/",
		icon: "material-symbols:folder-open-rounded",
	},
	Tags: {
		name: "标签",
		url: "/tags/",
		icon: "material-symbols:tag-rounded",
	},
	Series: {
		name: "系列",
		url: pageRegistry.series.path,
		icon: "material-symbols:layers",
		pageKey: "series",
	},
	Friends: {
		name: "友链",
		url: pageRegistry.friends.path,
		icon: "material-symbols:link-2-rounded",
		pageKey: "friends",
	},
	Circle: {
		name: "朋友圈",
		url: pageRegistry.circle.path,
		icon: "material-symbols:dynamic-feed-rounded",
		pageKey: "circle",
	},
	Guestbook: {
		name: "留言",
		url: pageRegistry.guestbook.path,
		icon: "material-symbols:chat",
		pageKey: "guestbook",
	},
	Dynamic: {
		name: "动态",
		url: pageRegistry.dynamic.path,
		icon: "material-symbols:forum-rounded",
		pageKey: "dynamic",
	},
	Projects: {
		name: "项目",
		url: pageRegistry.projects.path,
		icon: "material-symbols:rocket-launch",
		pageKey: "projects",
	},
	Music: {
		name: "我的歌单",
		url: pageRegistry.music.path,
		icon: "material-symbols:music-note-rounded",
		pageKey: "music",
	},
	Footprint: {
		name: "足迹",
		url: pageRegistry.footprint.path,
		icon: "material-symbols:footprint",
		pageKey: "footprint",
	},
	Gallery: {
		name: "相册",
		url: pageRegistry.gallery.path,
		icon: "material-symbols:photo-library",
		pageKey: "gallery",
	},
	Booknav: {
		name: "书签导航",
		url: pageRegistry.booknav.path,
		icon: "material-symbols:bookmarks",
		pageKey: "booknav",
	},
	Bilibili: {
		name: "哔哩哔哩",
		url: pageRegistry.bilibili.path,
		icon: "fa7-brands:bilibili",
		pageKey: "bilibili",
	},
	Bangumi: {
		name: "番组计划",
		url: pageRegistry.bangumi.path,
		icon: "material-symbols:movie",
		pageKey: "bangumi",
	},
	VNDB: {
		name: "VNDB",
		url: pageRegistry.vndb.path,
		icon: "material-symbols:chrome-reader-mode-rounded",
		pageKey: "vndb",
	},
	MAL: {
		name: "AnimeList",
		url: pageRegistry.mal.path,
		icon: "material-symbols:menu-book",
		pageKey: "mal",
	},
	Sponsor: {
		name: "打赏",
		url: pageRegistry.sponsor.path,
		icon: "material-symbols:favorite",
		pageKey: "sponsor",
	},
	About: {
		name: "关于我",
		url: "/about/",
		icon: "material-symbols:person",
	},
	Now: {
		name: "此刻",
		url: "/now/",
		icon: "material-symbols:auto-awesome",
	},
};

export const baseNavigation: NavBarConfig["links"] =
	getDynamicNavBarConfig().links;
const presets = Object.values(LinkPresets);
function toLink(row: { name: string; url: string }): NavBarLink {
	const preset = presets.find((p) => p.url === row.url);
	return {
		...preset,
		name: row.name,
		url: row.url,
		external: row.url.startsWith("https://"),
		icon: preset?.icon ?? "material-symbols:link",
	};
}
export const navBarConfig: NavBarConfig = {
	links:
		desk.navigation
			?.filter((r) => r.enabled)
			.map((r) => ({
				...toLink(r),
				...(r.children
					? { children: r.children.filter((c) => c.enabled).map(toLink) }
					: {}),
			})) ?? baseNavigation,
};
