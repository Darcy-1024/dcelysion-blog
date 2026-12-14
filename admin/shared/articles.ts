export type ArticleRow = {
	contentId: string;
	path: string;
	draftId?: string;
	copy: boolean;
	title: string;
	category: string;
	tags: string[];
	cover: string;
	updated: string;
	state: "published" | "draft" | "unverified";
	revised: boolean;
};
export type ArticlePage = {
	items: ArticleRow[];
	total: number;
	page: number;
	pages: number;
	categories: string[];
	tags: string[];
	verified: boolean;
};
export type LiveIndex = {
	commit: string;
	posts: Map<string, string>;
	albumAvailable?: boolean;
	photos: { src: string; sources: string[] }[];
};
