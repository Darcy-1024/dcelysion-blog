import type { CircleConfig } from "../types/circleConfig";

export const circleConfig: CircleConfig = {
	title: "",
	description: "",
	itemsPerPage: 20,
	showSummary: true,
	allFriendsUrl: "/friends/",
	timeoutMs: 8000,
	sources: {
		r2: import.meta.env.PUBLIC_CIRCLE_R2_URL || "",
		tencent: import.meta.env.PUBLIC_CIRCLE_TENCENT_URL || "",
	},
};
