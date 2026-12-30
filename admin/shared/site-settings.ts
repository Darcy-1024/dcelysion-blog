import type { Desk, DeskFriend } from "../../src/config/contracts/desk.js";
import { siteKey } from "../../src/utils/site-key.js";
import type { Configuration } from "./configuration.js";
export type SiteDefaults = {
	values: Required<Desk>;
	weights: Record<string, number>;
	checked: string | null;
	probe: boolean;
};
export type SiteDraft = Configuration & { desk: Required<Desk> };
export type Revision = {
	revision: number;
	updatedAt: string | null;
	source: string;
};
export const titles = {
	basic: "基本设置",
	profile: "个人资料",
	now: "此刻",
	announcement: "公告管理",
	friends: "友情链接",
	navigation: "导航管理",
	pages: "页面管理",
	appearance: "外观设置",
	sidebar: "侧栏管理",
	reading: "阅读设置",
	comments: "评论设置",
	footer: "页脚设置",
	sharing: "订阅与分享",
	history: "设置历史",
};
export type Tab = keyof typeof titles;
export function compareSettings(before: string | null, after: string) {
	const old = JSON.parse(before || "{}");
	const next = JSON.parse(after);
	const parts = new Set<string>();
	for (const key of Object.keys(next).concat(Object.keys(old)))
		if (
			key !== "desk" &&
			JSON.stringify(old[key]) !== JSON.stringify(next[key])
		)
			parts.add(key === "mediaRouting" ? "媒体选路" : titles.basic);
	for (const key of Object.keys(titles) as (keyof Desk)[])
		if (JSON.stringify(old.desk?.[key]) !== JSON.stringify(next.desk?.[key]))
			parts.add(titles[key as Tab] || titles.basic);
	for (const key of ["icon", "startDate"])
		if (old.desk?.[key] !== next.desk?.[key]) parts.add(titles.basic);
	return [...parts].join("、");
}
export function effective(f: DeskFriend, weights: Record<string, number>) {
	return f.fixedWeight
		? f.weight
		: (weights[siteKey(f.siteurl)] ?? f.automaticWeight ?? f.weight);
}
export function pin(f: DeskFriend, n: number) {
	f.automaticWeight ??= f.weight;
	f.weight = n;
	f.fixedWeight = true;
}
export function automatic(f: DeskFriend) {
	f.weight = f.automaticWeight ?? f.weight;
	delete f.automaticWeight;
	delete f.fixedWeight;
}
// Adjust the moved item, then only its colliding neighbours, keeping the rest automatic.
export function reorder(
	list: DeskFriend[],
	from: number,
	to: number,
	weights: Record<string, number>,
) {
	const rows = structuredClone(list);
	if (from === to || !rows[from] || !rows[to]) return rows;
	const [moved] = rows.splice(from, 1);
	rows.splice(to, 0, moved);
	const weight = (i: number) => effective(rows[i], weights);
	// Only open space at the insertion point. Distant ties must remain
	// automatic; touching them would silently freeze unrelated sites.
	const ceiling = 1_000_000_000;
	let first = to;
	let last = to;
	if (to + 1 < rows.length && weight(to + 1) === 0) {
		while (last + 1 < rows.length && weight(last + 1) === 0) last++;
	}
	const upper = () => (first ? weight(first - 1) : ceiling + 1);
	const lower = () => (last + 1 < rows.length ? weight(last + 1) : -1);
	while (upper() - lower() - 1 < last - first + 1) {
		if (first > 0 && lower() + last - first + 1 < ceiling) first--;
		else if (last + 1 < rows.length) last++;
		else first--;
	}
	const size = last - first + 1;
	const top =
		size > 1
			? Math.min(
					upper() - 1,
					Math.max(
						lower() + size,
						first === to ? weight(first + 1) + 1 : weight(first),
					),
				)
			: first === 0
				? lower() + 1
				: Math.floor((upper() + lower()) / 2);
	for (let i = first; i <= last; i++) {
		const score = top - (i - first);
		if (i === to || weight(i) !== score) pin(rows[i], score);
	}
	return rows;
}
