import type { CircleConfig } from "../types/circleConfig";

const buildEnv = import.meta.env ?? process.env;

export const circleConfig: CircleConfig = {
	title: "",
	description: "",
	itemsPerPage: 20,
	showSummary: true,
	allFriendsUrl: "/friends/",
	timeoutMs: 8000,
	sources: {
		r2: buildEnv.PUBLIC_CIRCLE_R2_URL || "",
		tencent: buildEnv.PUBLIC_CIRCLE_TENCENT_URL || "",
	},
};
