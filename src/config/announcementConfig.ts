import type { AnnouncementConfig } from "../types/announcementConfig";
import { desk } from "./manifest-adapters";

const a = desk.announcement;
export const announcementConfig: AnnouncementConfig = {
	title: a.title,
	content: a.content,
	closable: true,
	link: {
		enable: !!a.url,
		text: a.label || a.url,
		url: a.url,
		external: a.url.startsWith("https://"),
	},
};
