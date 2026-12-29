import type { FriendLink, FriendsPageConfig } from "../types/friendsConfig";

const buildEnv = import.meta.env ?? process.env;

// 可以在src/content/spec/friends.md中编写友链页面下方的自定义内容

// 友链页面配置
export const friendsPageConfig: FriendsPageConfig = {
	// 页面标题，如果留空则使用 i18n 中的翻译
	title: "",

	// 页面描述文本，如果留空则使用 i18n 中的翻译
	description: "",

	// 是否显示底部自定义内容（friends.mdx 中的内容）
	showCustomContent: true,

	// 是否显示评论区，需要先在commentConfig.ts启用评论系统
	showComment: true,

	// 是否开启随机排序配置，如果开启，就会忽略权重，构建时进行一次随机排序
	randomizeSort: false,
	weightSources: {
		r2: buildEnv.PUBLIC_FRIEND_WEIGHTS_R2_URL || "",
		tencent: buildEnv.PUBLIC_FRIEND_WEIGHTS_TENCENT_URL || "",
	},
	weightTimeoutMs: 8000,
};

// 友链配置
import { desk } from "./manifest-adapters";
export const baseFriends: FriendLink[] = [
	{
		title: "Maki Cat の小破站",
		imgurl: "https://makicat.cn/images/avatar-maki.jpg",
		desc: "在飘雪的蓝调时光里，收藏生活碎片、游戏与二次元星光",
		siteurl: "https://makicat.cn",
		feed: "https://makicat.cn/rss.xml",
		tags: ["Blog"],
		weight: 13,
		enabled: true,
	},
	{
		title: "户目怀南",
		imgurl: "https://blog.lernuo.tech/favicon/len-72.png",
		desc: "记录一些迟早会忘的事。",
		siteurl: "https://blog.lernuo.tech",
		feed: "https://blog.lernuo.tech/rss.xml",
		tags: ["Blog"],
		weight: 2,
		enabled: true,
	},
	{
		title: "Furinafans",
		imgurl: "https://furinafans.com/favicon/furinafans-32.png",
		desc: "Furinafans 是一款基于 Astro 框架和 Firefly 模板开发的清新美观且现代化个人博客",
		siteurl: "https://furinafans.com",
		feed: "https://furinafans.com/rss.xml",
		tags: ["Blog"],
		weight: 33,
		enabled: true,
	},
	{
		title: "年华",
		imgurl: "https://q1.qlogo.cn/g?b=qq&nk=1323860289&s=640",
		desc: "分享生活和技术。",
		siteurl: "https://blog.amamo.top",
		feed: "https://blog.amamo.top/rss.xml",
		tags: ["Blog"],
		weight: 63,
		enabled: true,
	},
	{
		title: "张萌萌",
		imgurl: "https://blog.nw177.cn/assets/avatar.webp",
		desc: "春风得意马蹄疾 一日看尽长安花",
		siteurl: "https://blog.nw177.cn",
		feed: "https://blog.nw177.cn/rss.xml",
		tags: ["Blog"],
		weight: 117,
		weightProbe: {
			type: "nuxt-moments",
			archivesPath: "/archives/",
			momentsPath: "/moments/",
			sections: ["日记", "相册", "视频"],
		},
		enabled: true,
	},
	{
		title: "余弦の博客",
		imgurl: "https://blog.cosine.ren/img/avatar.webp",
		desc: "WA 的一声就哭了",
		siteurl: "https://blog.cosine.ren/",
		feed: "https://blog.cosine.ren/rss.xml",
		tags: ["Blog"],
		weight: 4141,
		weightProbe: {
			type: "koharu",
			suiteApiUrl: "https://suite.cosine.ren",
			channelId: "693f36a8-cb69-4d99-b150-b627debc56e3",
		},
		enabled: true,
	},
	{
		title: "One",
		imgurl:
			"https://oneimg.onedayxyy.cn/images/site-icons/xyy-logo_5d4db049.webp",
		desc: "明心见性，爱自己",
		siteurl: "https://onedayxyy.cn/",
		feed: "https://onedayxyy.cn/feed",
		tags: ["Blog"],
		weight: 9, // 7 篇精选文章 + 2 分动态加分
		fixedWeight: true,
		enabled: true,
	},
	{
		title: "Replow的小站",
		imgurl:
			"https://cdn.replow.org/media/site/258cdcb7507847d5b1ebf3d9542c7775.png",
		desc: "一个个人网站",
		siteurl: "https://www.replow.org/",
		feed: "https://www.replow.org/rss.xml",
		tags: ["Blog"],
		weight: 12,
		enabled: true,
	},
	{
		title: "朝朝听雨",
		imgurl: "https://rainzt.cn/zzty.gif?v=20261130",
		desc: "物物而不物于物，念念而不念于念",
		siteurl: "https://rainzt.cn/",
		feed: "https://rainzt.cn/rss.xml",
		tags: ["Blog"],
		weight: 35,
		enabled: true,
	},
	{
		title: "夏夜流萤",
		imgurl:
			"https://weavatar.com/avatar/d252655d40d6874417a720bad0a6c5f77f8f6a1fd2f882f8f338402dc37e4190?s=640",
		desc: "飞萤之火自无梦的长夜亮起，绽放在终竟的明天。",
		siteurl: "https://blog.cuteleaf.cn",
		tags: ["Blog"],
		weight: 10, // 权重，数字越大排序越靠前
		enabled: false, // 是否启用
	},
	{
		title: "Firefly Docs",
		imgurl: "https://docs-firefly.cuteleaf.cn/logo.png",
		desc: "Firefly主题模板文档",
		siteurl: "https://docs-firefly.cuteleaf.cn",
		tags: ["Docs"],
		weight: 9,
		enabled: false,
	},
	{
		title: "Astro",
		imgurl: "https://avatars.githubusercontent.com/u/44914786?v=4&s=640",
		desc: "The web framework for content-driven websites. ⭐️ Star to support our work!",
		siteurl: "https://github.com/withastro/astro",
		tags: ["Framework"],
		weight: 8,
		enabled: false,
	},
];

// 获取启用的友链并进行排序
export function projectFriends(
	rows: typeof desk.friends | null = desk.friends,
): FriendLink[] {
	if (!rows) return baseFriends;
	return rows.map(({ automaticWeight: _original, ...row }) => {
		const original = baseFriends.find((f) => f.siteurl === row.siteurl);
		return {
			...row,
			...(original?.weightProbe ? { weightProbe: original.weightProbe } : {}),
		};
	});
}
export const friendsConfig: FriendLink[] = projectFriends();
export const getEnabledFriends = (): FriendLink[] => {
	const friends = friendsConfig.filter((friend) => friend.enabled);

	if (friendsPageConfig.randomizeSort) {
		return friends.sort(() => Math.random() - 0.5);
	}

	return friends.sort((a, b) => b.weight - a.weight);
};
