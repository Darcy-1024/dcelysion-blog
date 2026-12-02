import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import type { MalListItem } from "@/types/mal";

export type MalListKind = "anime" | "manga";

export type MalCategory = {
	id: MalListKind;
	name: string;
	count: number;
	items: MalListItem[];
};

const MAL_ANIME_STATUS_ORDER = [
	"watching",
	"completed",
	"on_hold",
	"dropped",
	"plan_to_watch",
];

const MAL_MANGA_STATUS_ORDER = [
	"reading",
	"completed",
	"on_hold",
	"dropped",
	"plan_to_read",
];

export function getMalStatusOrder(kind: MalListKind): string[] {
	return kind === "manga" ? MAL_MANGA_STATUS_ORDER : MAL_ANIME_STATUS_ORDER;
}

export function getMalStatusText(status: string, fallback = ""): string {
	switch (status) {
		case "watching":
			return i18n(I18nKey.malStatusWatching);
		case "reading":
			return i18n(I18nKey.malStatusReading);
		case "completed":
			return i18n(I18nKey.malStatusCompleted);
		case "on_hold":
			return i18n(I18nKey.malStatusOnHold);
		case "dropped":
			return i18n(I18nKey.malStatusDropped);
		case "plan_to_watch":
			return i18n(I18nKey.malStatusPlanToWatch);
		case "plan_to_read":
			return i18n(I18nKey.malStatusPlanToRead);
		default:
			return fallback || status;
	}
}

export function getMalSeasonText(season: string): string {
	switch (season) {
		case "winter":
			return i18n(I18nKey.malSeasonWinter);
		case "spring":
			return i18n(I18nKey.malSeasonSpring);
		case "summer":
			return i18n(I18nKey.malSeasonSummer);
		case "fall":
			return i18n(I18nKey.malSeasonFall);
		default:
			return season;
	}
}
