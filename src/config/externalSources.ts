import type { NsfwMode } from "../types/nsfw";

export const bangumiSubjectTypes = {
	book: 1,
	anime: 2,
	music: 3,
	game: 4,
	real: 6,
} as const;
export type BangumiCategory = keyof typeof bangumiSubjectTypes;

export type ExternalSources = {
	bangumi: {
		userId: string;
		subjectBaseUrl: string;
		categoryOrder: BangumiCategory[];
		categories: Record<BangumiCategory, boolean>;
		nsfw: NsfwMode;
	};
	vndb: {
		userId: string;
		vnBaseUrl: string;
		nsfw: NsfwMode;
		downloadCovers: boolean;
	};
	bilibili: { uid: string };
	mal: {
		username: string;
		animeBaseUrl: string;
		mangaBaseUrl: string;
		nsfw: NsfwMode;
	};
};
export type ExternalSource = keyof ExternalSources;

export const externalSources: ExternalSources = {
	bangumi: {
		userId: "1243561",
		subjectBaseUrl: "https://bgm.tv/subject/",
		categoryOrder: ["anime", "book", "music", "game"],
		categories: {
			book: true,
			anime: true,
			music: true,
			game: true,
			real: false,
		},
		nsfw: "hide",
	},
	vndb: {
		userId: "u358145",
		vnBaseUrl: "https://vndb.org/",
		downloadCovers: true,
		nsfw: "hide",
	},
	bilibili: { uid: "83533320" },
	mal: {
		username: "",
		animeBaseUrl: "https://myanimelist.net/anime/",
		mangaBaseUrl: "https://myanimelist.net/manga/",
		nsfw: "hide",
	},
};

export function isExternalSource(value: string): value is ExternalSource {
	return Object.hasOwn(externalSources, value);
}

export function externalAccount(source: ExternalSource): string {
	const { bangumi, vndb, bilibili, mal } = externalSources;
	const value = {
		bangumi: bangumi.userId,
		vndb: vndb.userId,
		bilibili: bilibili.uid,
		mal: mal.username,
	}[source].trim();
	return value === "you-user-id" ? "" : value;
}
