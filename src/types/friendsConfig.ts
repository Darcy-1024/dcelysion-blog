export type FriendWeightProbe =
	| { type: "koharu"; suiteApiUrl: string; channelId: string }
	| {
			type: "nuxt-moments";
			archivesPath: string;
			momentsPath: string;
			sections: string[];
	  };

// 友链配置
export type FriendLink = {
	title: string; // 友链标题
	imgurl: string; // 头像图片URL
	desc: string; // 友链描述
	siteurl: string; // 友链地址
	feed?: string;
	tags?: string[]; // 标签数组
	weight: number; // 权重，数字越大排序越靠前
	fixedWeight?: boolean; // 使用本地权重，不接受远端统计覆盖
	weightProbe?: FriendWeightProbe;
	enabled: boolean; // 是否启用
};

export type FriendsPageConfig = {
	title?: string; // 页面标题，留空则使用 i18n 中的翻译
	description?: string; // 页面描述，留空则使用 i18n 中的翻译
	showCustomContent?: boolean; // 是否显示自定义内容（friends.mdx）
	showComment?: boolean; // 是否显示评论区，默认 true
	randomizeSort?: boolean; // 是否打乱排序，如果为 true，将忽略 weight，随机排序
	weightSources?: { r2?: string; tencent?: string };
	weightTimeoutMs?: number;
};

export type FriendWeightEntry = { siteUrl: string; weight: number } & (
	| {
			source: "live" | "previous";
			articles: number;
			moments: number;
			countedAt: string;
	  }
	| {
			source: "baseline";
			articles: null;
			moments: null;
			countedAt: null;
	  }
);

export type FriendWeightsSnapshot = {
	version: 1;
	generatedAt: string;
	friends: FriendWeightEntry[];
};
