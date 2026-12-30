import type { NowPage } from "../config/contracts/desk.js";

// 未发布过「此刻」设置时的初始内容；日常更新使用后台「站点设置 → 此刻」。
export const now: NowPage = {
	date: "2026-12-30",
	intro: "十二月底，把博客歌单又打磨了一遍，也给自己刻了一对电子印章。",
	photo: {
		entry: "2026-12-02-082800",
		file: "morning-tyndall-sunbeams.avif",
		alt: "晨光穿过树影与薄雾",
		caption: "12.02 · 今日份达利园效应",
	},
	notes: [
		{
			title: "在做",
			text: "持续打磨博客里的「我的歌单」播放器——添了逐字歌词和单曲分享，希望来逛博客时不只是看文字，也能顺手听几首喜欢的歌。",
			link: { label: "去听我的歌单", path: "/music/" },
		},
		{
			title: "在想",
			text: "把同一份歌单交给 Gemini 和 ChatGPT，让它们猜猜我是个怎样的人。何尝不是一种赛博算命。",
			link: { label: "看看它们怎么说", path: "/dynamic/2026-12-29-075433/" },
		},
		{
			title: "刚做完",
			text: "给自己做了「東方未晞」一白一朱两枚电子对章，从《说文》正篆和古印一路考据到矢量落款。现在打开关于页或原创文章末尾，就能看见它们盖在纸尾了。",
			link: { label: "从篆字到落款", path: "/projects/seal-dongfang-weixi/" },
		},
		{
			title: "接下来",
			text: "博客的骨架已经搭得差不多了。接下来想少折腾一点代码，多留点时间给生活，把年底的总结和攒下的随笔慢慢写出来。",
		},
	],
};
