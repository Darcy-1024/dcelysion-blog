import type { CommentConfig } from "../types/commentConfig";
import { desk } from "./manifest-adapters";

const buildEnv = import.meta.env ?? process.env;
// 正式站默认使用 Waline；需要回退时显式设置为 twikoo 并重新构建。
const useWaline = buildEnv.PUBLIC_COMMENT_PROVIDER !== "twikoo";

export const commentConfig: CommentConfig = {
	// 评论系统类型: none, twikoo, waline, giscus, disqus, artalk，当前默认 Waline
	type: !desk.comments ? "none" : useWaline ? "waline" : "twikoo",

	//twikoo评论系统配置
	twikoo: {
		envId: "https://twikoo.blog.dcelysion.cn/",
		envIdFallback: "https://twikoo-nu-dun.vercel.app/",
		// 设置 Twikoo 评论系统语言
		lang: "zh-CN",
		// 是否启用文章访问量统计功能
		visitorCount: true,
		// Twikoo JS 文件地址，支持 CDN 链接
		// 中国推荐1: https://registry.npmmirror.com/twikoo/1.7.14/files/dist/twikoo.min.js
		// 中国推荐2: https://s4.zstatic.net/npm/twikoo@1.7.14/dist/twikoo.min.js
		// 国际推荐: https://cdn.jsdelivr.net/npm/twikoo@1.7.14/dist/twikoo.min.js
		jsUrl: "https://s4.zstatic.net/npm/twikoo@1.7.14/dist/twikoo.min.js",
		// Twikoo 自定义 CSS 文件地址，为空则不加载
		cssUrl: "/assets/css/twikoo-custom.css",
	},

	//waline评论系统配置
	waline: {
		// waline 后端服务地址
		serverURL:
			buildEnv.PUBLIC_WALINE_SERVER_URL || "https://comments.dcelysion.cn",
		// 设置 Waline 评论系统语言
		lang: "zh-CN",
		locale: { anonymous: "匿名用户" },
		// 设置 Waline 评论系统表情地址
		emoji: [
			"https://s4.zstatic.net/npm/@waline/emojis@1.4.0/weibo",
			"https://s4.zstatic.net/npm/@waline/emojis@1.4.0/bilibili",
			"https://s4.zstatic.net/npm/@waline/emojis@1.4.0/bmoji",
		],
		// 允许注册登录，也允许访客直接评论。默认显示昵称、邮箱和网址，均非必填。
		login: "enable",
		// 评论字数上限（放宽以避免长评论与配图被卡住）
		wordLimit: 1500,
		// 是否启用文章访问量统计功能
		visitorCount: true,
	},

	// artalk评论系统配置
	artalk: {
		// artalk后端程序 API 地址
		server: "https://artalk.example.com/",
		// 设置 Artalk 语言
		locale: "zh-CN",
		// 是否启用文章访问量统计功能
		visitorCount: true,
	},

	//giscus评论系统配置
	giscus: {
		// 设置 Giscus 评论系统仓库
		repo: "Darcy-1024/dcelysion-blog",
		// 设置 Giscus 评论系统仓库ID
		repoId: "R_kgD2gfdFGd",
		// 设置 Giscus 评论系统分类
		category: "General",
		// 获取 Giscus 评论系统分类ID
		categoryId: "DIC_kwDOKy9HOc4CegmW",
		// 获取 Giscus 评论系统映射方式
		mapping: "title",
		// 获取 Giscus 评论系统严格模式
		strict: "0",
		// 获取 Giscus 评论系统反应功能
		reactionsEnabled: "1",
		// 获取 Giscus 评论系统元数据功能
		emitMetadata: "1",
		// 获取 Giscus 评论系统输入位置
		inputPosition: "top",
		// 获取 Giscus 评论系统语言
		lang: "zh-CN",
		// 获取 Giscus 评论系统加载方式
		loading: "lazy",
	},

	//disqus评论系统配置
	disqus: {
		// 获取 Disqus 评论系统
		shortname: "firefly",
	},
};
