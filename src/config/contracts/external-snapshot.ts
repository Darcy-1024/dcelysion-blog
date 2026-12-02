import { z } from "astro/zod";
import type { UserSubjectCollection } from "../../types/bangumi";
import type { StandardizedAnime } from "../../types/bilibili";
import type { MalListItem } from "../../types/mal";
import type { VndbUlistEntry } from "../../types/vndb";
import type { BangumiCategory, ExternalSource } from "../externalSources";

type SnapshotData = {
	bangumi: Partial<Record<BangumiCategory, UserSubjectCollection[]>>;
	vndb: VndbUlistEntry[];
	bilibili: StandardizedAnime[];
	mal: { anime: MalListItem[]; manga: MalListItem[] };
};
type Envelope<S extends ExternalSource> = {
	version: 1;
	source: S;
	account: string;
	fetchedAt: string;
	data: SnapshotData[S];
};
export type ExternalSnapshot<S extends ExternalSource = ExternalSource> = {
	[K in S]: Envelope<K>;
}[S];

const cover = (source: ExternalSource) =>
	z
		.string()
		.regex(new RegExp("^/images/external/" + source + "/[a-f0-9]{64}\\.webp$"));
const named = z.object({ name: z.string() });
const bangumiCover = cover("bangumi").optional();
const bangumiItem = z.object({
	subject_id: z.int(),
	type: z.literal([1, 2, 3, 4, 5]),
	comment: z.string().nullish(),
	tags: z.array(z.string()),
	subject: z.object({
		id: z.int(),
		type: z.literal([1, 2, 3, 4, 6]),
		name: z.string(),
		name_cn: z.string(),
		date: z.string().nullish(),
		score: z.number(),
		tags: z.array(named),
		nsfw: z.boolean().optional(),
		images: z.object({
			medium: bangumiCover,
			common: bangumiCover,
			small: bangumiCover,
			large: bangumiCover,
		}),
	}),
});
const bangumiData = z.partialRecord(
	z.enum(["book", "anime", "music", "game", "real"]),
	z.array(bangumiItem),
);

const vndbImage = cover("vndb").optional();
const vndbItem = z.object({
	id: z.string(),
	vote: z.number().nullable(),
	started: z.string().nullable(),
	finished: z.string().nullable(),
	notes: z.string().nullable(),
	labels: z.array(z.object({ label: z.string() })),
	vn: z.object({
		id: z.string(),
		title: z.string().nullish(),
		alttitle: z.string().nullish(),
		released: z.string().nullish(),
		languages: z.array(z.string()).optional(),
		platforms: z.array(z.string()).optional(),
		image: z
			.object({
				url: vndbImage,
				thumbnail: vndbImage,
				sexual: z.number().optional(),
				violence: z.number().optional(),
			})
			.nullish(),
		rating: z.number().nullish(),
		votecount: z.number().nullish(),
		length: z.number().nullish(),
		length_minutes: z.number().nullish(),
		developers: z.array(named).optional(),
		tags: z.array(named).optional(),
		tagCount: z.number().optional(),
	}),
});

const bilibiliItem = z.object({
	id: z.int(),
	title: z.string(),
	originalTitle: z.string(),
	poster: cover("bilibili").nullable(),
	type: z.enum(["tv", "movie"]),
	season_type: z.int(),
	rating: z.number(),
	date: z.string(),
	overview: z.string(),
	link: z
		.string()
		.regex(/^https:\/\/www\.bilibili\.com\/bangumi\/play\/ss\d+$/),
	epStatus: z.string(),
});

const malCover = cover("mal").optional();
const malItem = z.object({
	node: z.object({
		id: z.int(),
		title: z.string().optional(),
		main_picture: z.object({ medium: malCover, large: malCover }).nullish(),
		alternative_titles: z
			.object({ en: z.string().optional(), ja: z.string().optional() })
			.nullish(),
		mean: z.number().nullish(),
		media_type: z.string().optional(),
		genres: z.array(z.object({ id: z.int(), name: z.string() })).optional(),
		start_date: z.string().optional(),
		num_episodes: z.number().optional(),
		start_season: z
			.object({ year: z.int(), season: z.string().optional() })
			.nullish(),
		num_chapters: z.number().optional(),
		num_volumes: z.number().optional(),
	}),
	list_status: z
		.object({
			status: z.string().optional(),
			score: z.number().optional(),
			num_episodes_watched: z.number().optional(),
			num_chapters_read: z.number().optional(),
			num_volumes_read: z.number().optional(),
		})
		.optional(),
});

const envelope = <S extends ExternalSource, D extends z.ZodType>(
	source: S,
	data: D,
) =>
	z.object({
		version: z.literal(1),
		source: z.literal(source),
		account: z.string().min(1),
		fetchedAt: z.iso.datetime(),
		data,
	});

export const externalSnapshotSchema: z.ZodType<ExternalSnapshot> =
	z.discriminatedUnion("source", [
		envelope("bangumi", bangumiData),
		envelope("vndb", z.array(vndbItem)),
		envelope("bilibili", z.array(bilibiliItem)),
		envelope(
			"mal",
			z.object({ anime: z.array(malItem), manga: z.array(malItem) }),
		),
	]);

export function parseExternalSnapshot<S extends ExternalSource>(
	source: S,
	raw: string,
	path: string,
): ExternalSnapshot<S> {
	try {
		const snapshot = externalSnapshotSchema.parse(JSON.parse(raw));
		if (snapshot.source !== source)
			throw new Error("Snapshot source does not match the file");
		return snapshot as ExternalSnapshot<S>;
	} catch (cause) {
		throw new Error(path + ": " + (cause as Error).message, { cause });
	}
}
