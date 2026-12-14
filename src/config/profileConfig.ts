import type { ProfileConfig } from "../types/profileConfig";

import { desk } from "./manifest-adapters";
export const baseProfile: ProfileConfig = {
	// 头像
	// 图片路径支持三种格式：
	// 1. public 目录（以 "/" 开头，不优化）："/assets/images/avatar.webp"
	// 2. src 目录（不以 "/" 开头，自动优化但会增加构建时间，推荐）："assets/images/avatar.webp"
	// 3. 远程 URL："https://example.com/auka.jpg"
	avatar: "assets/images/asuka.jpg",

	// 名字
	name: "Darcy",

	// 个人签名
	bio: "唯有那份炫目，未曾忘却",

	// 链接配置
	// 已经预装的图标集：fa7-brands，fa7-regular，fa7-solid，material-symbols，simple-icons
	// 访问https://icones.js.org/ 获取图标代码，
	// 如果想使用尚未包含相应的图标集，则需要安装它
	// `pnpm add @iconify-json/<icon-set-name>`
	// showName: true 时显示图标和名称，false 时只显示图标
	links: [
		{
			name: "QQ",
			icon: "fa7-brands:qq",
			url: "https://qm.qq.com/q/Nql06wlskw",
			showName: false,
		},
		{
			name: "Bilibili",
			icon: "fa7-brands:bilibili",
			url: "https://space.bilibili.com/83533320",
			showName: false,
		},
		{
			name: "Email",
			icon: "fa7-solid:envelope",
			url: "mailto:lin507793465@gmail.com",
			showName: false,
		},
		{
			name: "订阅",
			icon: "fa7-solid:rss",
			url: "/rss/",
			showName: false,
		},
	],
};

const selected = desk.profile ?? baseProfile;
export const profileConfig: ProfileConfig = {
	...selected,
	links: selected.links.filter(
		(link) => desk.sharing.rss || !/^\/rss(?:\/|\.xml)?$/.test(link.url),
	),
};
