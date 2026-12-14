import type {
	AnalyticsReport,
	Point,
	Rank,
	Section,
	Stats,
} from "./analytics.js";
export type Series = Record<keyof Stats, Point[]>;
export type ArticleInsight = {
	id: string;
	title: string;
	category: string;
	tags: string[];
	published: string | null;
	pv: number;
	trend: Point[];
	sources: Rank[];
	reads: number | null;
	completed: number | null;
	seconds: number | null;
	firstDay: number | null;
	firstWeek: number | null;
	weekOpen: boolean;
};
export type FriendInsight = {
	host: string;
	title: string;
	incoming: number;
	outgoing: number | null;
	inTrend: Point[];
	outTrend: Point[];
};
export type Breakdown = {
	ledger: boolean;
	series: Series;
	prior: Series;
	articles: ArticleInsight[];
	friends: FriendInsight[];
	sources: Rank[];
	priorSources: Rank[];
	heat: number[][];
	os: Rank[];
	events: Record<string, number> | null;
	terms: Rank[];
	emptyTerms: Rank[];
	songs: Rank[];
	from: number | null;
};
export type Insights = {
	report: AnalyticsReport;
	detail: Section<Breakdown>;
	eventsFrom: number | null;
};
export const actions = [
	"dc-read",
	"dc-friend",
	"dc-search",
	"dc-music",
	"dc-wallpaper-view",
	"dc-wallpaper-download",
	"dc-rss",
];
export const dayMs = 86400000;
export const localDate = (time: number) =>
	new Date(time + 28800000).toISOString().slice(0, 10);
export const bucket = (time: number, hour: boolean) =>
	new Date(time + 28800000)
		.toISOString()
		.slice(0, hour ? 13 : 10)
		.replace("T", " ");
