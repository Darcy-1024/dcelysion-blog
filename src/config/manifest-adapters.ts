import type { GalleryConfig } from "../types/galleryConfig";
import type { MusicPlayerConfig } from "../types/musicConfig";
import type { SiteConfig } from "../types/siteConfig";
import { type ResolvedDesk, resolveDesk } from "./contracts/desk";
import {
	galleryManifestSchema,
	musicManifestSchema,
	type SettingsManifest,
	settingsManifestSchema,
} from "./contracts/manifests";
import settings from "./manifests/settings.json";

export function musicFromManifest(
	data: unknown,
): Pick<MusicPlayerConfig, "local"> {
	const { tracks, coverPalettes } = musicManifestSchema.parse(data);
	return {
		local: {
			playlist: tracks.map(({ id: _id, ...track }) => track),
			...(coverPalettes ? { coverPalettes } : {}),
		},
	};
}

export function galleryFromManifest(
	data: unknown,
): Pick<GalleryConfig, "albums"> {
	return { albums: galleryManifestSchema.parse(data).albums };
}

const parsed = settingsManifestSchema.parse(settings);
export const hasSidebarOverride: boolean = !!parsed.desk?.sidebar;
export const hasFooterOverride: boolean = !!parsed.desk?.footer;
export const desk: ResolvedDesk = resolveDesk(parsed.desk);
const { title, subtitle, description, keywords, navbarTitle, mediaRouting } =
	parsed;

export const siteSettings: Pick<
	SiteConfig,
	"title" | "subtitle" | "description" | "keywords"
> & {
	navbar: Pick<SiteConfig["navbar"], "title">;
} = { title, subtitle, description, keywords, navbar: { title: navbarTitle } };

export const manifestMediaPolicy: SettingsManifest["mediaRouting"] =
	mediaRouting;
