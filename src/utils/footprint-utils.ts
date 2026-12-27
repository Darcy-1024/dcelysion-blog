/**
 * 年度足迹纯静态聚合工具：
 * 仅在构建期消费本地内容集合与 src/data/external/ 离线快照，
 * 严格排除 draft: true 与加密文章，禁止任何外部网络请求。
 */

export interface FootprintPostInput {
	id: string;
	title: string;
	published: Date;
	draft?: boolean;
	encrypted?: boolean;
	password?: string;
	description?: string;
	category?: string | null;
	tags?: string[];
	body?: string;
	href: string;
}

export interface FootprintDynamicInput {
	id: string;
	published: Date;
	draft?: boolean;
	summary: string;
	topics?: string[];
	href: string;
}

export interface FootprintBangumiItem {
	type: number;
	subject?: {
		date?: string | null;
		tags?: Array<{ name?: string }>;
	};
}

export interface FootprintBangumiSnapshot {
	fetchedAt: string;
	data: {
		anime?: FootprintBangumiItem[];
		book?: FootprintBangumiItem[];
		music?: FootprintBangumiItem[];
		game?: FootprintBangumiItem[];
	};
}

export interface FootprintVndbItem {
	vote?: number | null;
	labels?: Array<{ label?: string }>;
}

export interface FootprintVndbSnapshot {
	fetchedAt: string;
	data: FootprintVndbItem[];
}

export interface FootprintCircleSnapshot {
	generatedAt: string;
	stats: {
		friends: number;
		active: number;
		articles: number;
	};
}

export interface FootprintTimelineItem {
	kind: "post" | "dynamic";
	id: string;
	year: number;
	month: number; // 1-12
	dateStr: string;
	timestamp: number;
	title: string;
	excerpt: string;
	href: string;
	category?: string;
	topics: string[];
	chars?: number;
}

export interface FootprintMonthStat {
	month: number; // 1-12
	posts: number;
	dynamics: number;
	total: number;
}

export interface FootprintYearSummary {
	year: number;
	postCount: number;
	dynamicCount: number;
	totalChars: number;
	longestPost: FootprintTimelineItem | null;
	activeMonths: number;
	peakMonth: { month: number; total: number } | null;
	months: FootprintMonthStat[];
	topTopics: Array<{ topic: string; count: number }>;
	timeline: FootprintTimelineItem[];
}

export interface FootprintEraBucket {
	label: string;
	count: number;
	percent: number;
}

export interface FootprintBangumiSummary {
	fetchedAt: string;
	animeTotal: number;
	animeWatched: number;
	animeWish: number;
	animeOther: number;
	bookCount: number;
	musicCount: number;
	gameCount: number;
	releaseEras: FootprintEraBucket[];
}

export interface FootprintVndbSummary {
	fetchedAt: string;
	total: number;
	finished: number;
	playing: number;
	wishlist: number;
	voted: number;
}

export interface FootprintCircleSummary {
	generatedAt: string;
	friends: number;
	active: number;
	articles: number;
}

export interface FootprintSummary {
	years: number[];
	defaultYear: number | null;
	byYear: Record<number, FootprintYearSummary>;
	allYears: FootprintYearSummary;
	bangumi: FootprintBangumiSummary | null;
	vndb: FootprintVndbSummary | null;
	circle: FootprintCircleSummary | null;
	musicTrackCount: number;
	galleryAlbumCount: number;
	runningDays: number;
}

/** 计算纯文本字数（排除代码块、图片标记、HTML 标签和空白） */
export function countReadableChars(markdown: string | undefined): number {
	if (!markdown) return 0;
	const plain = markdown
		.replace(/^---[\s\S]*?---/, " ")
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/::[\w-]+(?:\[[^\]]*\])?(?:\{[^}]*\})?/g, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/[#>*_`~|-]/g, " ")
		.replace(/\s+/g, "");
	return Array.from(plain).length;
}

function isPublicPost(post: FootprintPostInput): boolean {
	if (post.draft === true) return false;
	if (post.encrypted === true) return false;
	if (typeof post.password === "string" && post.password.trim().length > 0) {
		return false;
	}
	return true;
}

function formatDateParts(
	date: Date,
	formatter: Intl.DateTimeFormat,
): { year: number; month: number; dateStr: string } {
	const parts = formatter.formatToParts(date);
	const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
	const year = Number.parseInt(map.year ?? String(date.getUTCFullYear()), 10);
	const month = Number.parseInt(
		map.month ?? String(date.getUTCMonth() + 1),
		10,
	);
	const day = map.day ?? String(date.getUTCDate()).padStart(2, "0");
	return {
		year,
		month,
		dateStr: `${year}-${String(month).padStart(2, "0")}-${day}`,
	};
}

function aggregateYearBucket(
	year: number,
	items: FootprintTimelineItem[],
): FootprintYearSummary {
	const months: FootprintMonthStat[] = Array.from({ length: 12 }, (_, idx) => ({
		month: idx + 1,
		posts: 0,
		dynamics: 0,
		total: 0,
	}));

	let postCount = 0;
	let dynamicCount = 0;
	let totalChars = 0;
	let longestPost: FootprintTimelineItem | null = null;
	const topicMap = new Map<string, { topic: string; count: number }>();

	for (const item of items) {
		const bucket = months[item.month - 1];
		if (bucket) {
			if (item.kind === "post") bucket.posts += 1;
			else bucket.dynamics += 1;
			bucket.total += 1;
		}
		if (item.kind === "post") {
			postCount += 1;
			totalChars += item.chars ?? 0;
			if ((item.chars ?? 0) > (longestPost?.chars ?? 0)) {
				longestPost = item;
			}
		} else {
			dynamicCount += 1;
		}
		for (const topic of item.topics) {
			const clean = topic.trim();
			if (!clean) continue;
			const key = clean.toLocaleLowerCase();
			const existing = topicMap.get(key);
			if (existing) existing.count += 1;
			else topicMap.set(key, { topic: clean, count: 1 });
		}
	}

	const activeMonths = months.filter((m) => m.total > 0).length;
	let peakMonth: { month: number; total: number } | null = null;
	for (const m of months) {
		if (m.total > 0 && (!peakMonth || m.total > peakMonth.total)) {
			peakMonth = { month: m.month, total: m.total };
		}
	}

	const topTopics = [...topicMap.values()]
		.sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic))
		.slice(0, 10);

	const timeline = [...items].sort(
		(a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id),
	);

	return {
		year,
		postCount,
		dynamicCount,
		totalChars,
		longestPost,
		activeMonths,
		peakMonth,
		months,
		topTopics,
		timeline,
	};
}

function summarizeBangumi(
	snapshot: FootprintBangumiSnapshot | null | undefined,
): FootprintBangumiSummary | null {
	if (!snapshot) return null;
	const anime = snapshot.data.anime ?? [];
	const bookCount = snapshot.data.book?.length ?? 0;
	const musicCount = snapshot.data.music?.length ?? 0;
	const gameCount = snapshot.data.game?.length ?? 0;

	let animeWatched = 0;
	let animeWish = 0;
	let animeOther = 0;

	const eraCounts = new Map<string, number>([
		["≤1999", 0],
		["2000s", 0],
		["2010s", 0],
		["2020s", 0],
	]);

	for (const item of anime) {
		if (item.type === 2) animeWatched += 1;
		else if (item.type === 1) animeWish += 1;
		else animeOther += 1;

		const yearMatch = /^(\d{4})/.exec(item.subject?.date ?? "");
		if (yearMatch) {
			const y = Number.parseInt(yearMatch[1], 10);
			const key =
				y < 2000 ? "≤1999" : y < 2010 ? "2000s" : y < 2020 ? "2010s" : "2020s";
			eraCounts.set(key, (eraCounts.get(key) ?? 0) + 1);
		}
	}

	const totalDated = [...eraCounts.values()].reduce((acc, n) => acc + n, 0);
	const releaseEras: FootprintEraBucket[] = [...eraCounts.entries()].map(
		([label, count]) => ({
			label,
			count,
			percent: totalDated > 0 ? Math.round((count / totalDated) * 100) : 0,
		}),
	);

	return {
		fetchedAt: snapshot.fetchedAt,
		animeTotal: anime.length,
		animeWatched,
		animeWish,
		animeOther,
		bookCount,
		musicCount,
		gameCount,
		releaseEras,
	};
}

function summarizeVndb(
	snapshot: FootprintVndbSnapshot | null | undefined,
): FootprintVndbSummary | null {
	if (!snapshot) return null;
	let finished = 0;
	let playing = 0;
	let wishlist = 0;
	let voted = 0;

	for (const item of snapshot.data) {
		const labels = new Set((item.labels ?? []).map((l) => l.label));
		if (labels.has("Finished")) finished += 1;
		if (labels.has("Playing")) playing += 1;
		if (labels.has("Wishlist")) wishlist += 1;
		if (labels.has("Voted") || typeof item.vote === "number") voted += 1;
	}

	return {
		fetchedAt: snapshot.fetchedAt,
		total: snapshot.data.length,
		finished,
		playing,
		wishlist,
		voted,
	};
}

function calculateRunningDays(siteStartDate: string, today: string): number {
	// Both values are calendar dates in the site timezone. Comparing dates rather
	// than local instants keeps midnight and daylight-saving changes consistent.
	const parsed = Date.parse(siteStartDate);
	if (Number.isNaN(parsed)) return 0;
	const diff = Date.parse(today) - parsed;
	return Math.max(0, Math.floor(diff / 86_400_000) + 1);
}

export function buildFootprintSummary(input: {
	posts: readonly FootprintPostInput[];
	dynamics: readonly FootprintDynamicInput[];
	bangumi?: FootprintBangumiSnapshot | null;
	vndb?: FootprintVndbSnapshot | null;
	circle?: FootprintCircleSnapshot | null;
	musicTrackCount?: number;
	galleryAlbumCount?: number;
	siteStartDate?: string;
	timeZone?: string;
	now?: Date;
}): FootprintSummary {
	const formatter = new Intl.DateTimeFormat("en-CA", {
		timeZone: input.timeZone || "Asia/Shanghai",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	const allItems: FootprintTimelineItem[] = [];

	for (const post of input.posts) {
		if (!isPublicPost(post)) continue;
		const { year, month, dateStr } = formatDateParts(post.published, formatter);
		const chars = countReadableChars(post.body);
		allItems.push({
			kind: "post",
			id: post.id,
			year,
			month,
			dateStr,
			timestamp: post.published.getTime(),
			title: post.title,
			excerpt: (post.description || "").trim(),
			href: post.href,
			category: post.category?.trim() || undefined,
			topics: (post.tags ?? []).filter(Boolean),
			chars,
		});
	}

	for (const dyn of input.dynamics) {
		if (dyn.draft === true) continue;
		const { year, month, dateStr } = formatDateParts(dyn.published, formatter);
		const summary = dyn.summary.trim();
		const chars = Array.from(summary);
		const headline =
			chars.length > 72 ? `${chars.slice(0, 72).join("")}…` : summary;
		allItems.push({
			kind: "dynamic",
			id: dyn.id,
			year,
			month,
			dateStr,
			timestamp: dyn.published.getTime(),
			title: headline || dateStr,
			excerpt: summary,
			href: dyn.href,
			topics: (dyn.topics ?? []).filter(Boolean),
		});
	}

	const grouped = new Map<number, FootprintTimelineItem[]>();
	for (const item of allItems) {
		const list = grouped.get(item.year);
		if (list) list.push(item);
		else grouped.set(item.year, [item]);
	}

	const years = [...grouped.keys()].sort((a, b) => b - a);
	const byYear: Record<number, FootprintYearSummary> = {};
	for (const y of years) {
		byYear[y] = aggregateYearBucket(y, grouped.get(y) ?? []);
	}

	return {
		years,
		defaultYear: years[0] ?? null,
		byYear,
		allYears: aggregateYearBucket(0, allItems),
		bangumi: summarizeBangumi(input.bangumi),
		vndb: summarizeVndb(input.vndb),
		circle: input.circle
			? {
					generatedAt: input.circle.generatedAt,
					friends: input.circle.stats.friends,
					active: input.circle.stats.active,
					articles: input.circle.stats.articles,
				}
			: null,
		musicTrackCount: input.musicTrackCount ?? 0,
		galleryAlbumCount: input.galleryAlbumCount ?? 0,
		runningDays: calculateRunningDays(
			input.siteStartDate || "2026-07-09",
			formatDateParts(input.now ?? new Date(), formatter).dateStr,
		),
	};
}
