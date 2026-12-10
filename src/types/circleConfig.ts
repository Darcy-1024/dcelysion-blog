export type CircleArticle = {
	id: string;
	title: string;
	summary: string;
	link: string;
	published: string;
	updated: string;
	author: string;
	siteUrl: string;
	avatar: string;
	cover?: string;
};

export type CircleSnapshot = {
	version: 1;
	generatedAt: string;
	stats: { friends: number; active: number; articles: number };
	articles: CircleArticle[];
};

export type CircleConfig = {
	title?: string;
	description?: string;
	itemsPerPage?: number;
	showSummary?: boolean;
	allFriendsUrl?: string;
	timeoutMs?: number;
	sources: { r2?: string; tencent?: string };
};
