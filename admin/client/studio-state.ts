import { findDuplicateGroups, makeLocalSvgThumb, restoreInitialOrder } from "./studio-media";
import type {
	BilibiliCardSnapshot, DeviceSyncState, EditState, ManagementState, PublishPlan, PublishState,
	SourceHealth, StudioArticleDraftPreview, StudioComposerDraft, StudioDynamic, StudioFeedFilter,
	StudioMoreTab, StudioNavSection, StudioPublishStep, StudioValidationIssue, StudioValidationResult, Visibility,
} from "./studio-types";

type StateMeta = { label: string; tone: "neutral" | "accent" | "green" | "amber" | "red" };

export function visibilityMeta(state: Visibility): StateMeta {
	return { public: { label: "公开", tone: "green" }, private: { label: "私密", tone: "neutral" } }[state] as StateMeta;
}

export function managementMeta(state: ManagementState): StateMeta {
	const meta: Record<ManagementState, StateMeta> = {
		normal: { label: "正常", tone: "neutral" }, archived: { label: "已归档", tone: "neutral" }, trash: { label: "回收站", tone: "red" },
	};
	return meta[state];
}

export function editMeta(state: EditState): StateMeta {
	const meta: Record<EditState, StateMeta> = {
		clean: { label: "已保存", tone: "green" }, dirty: { label: "有未发布修改", tone: "amber" }, autosaving: { label: "自动保存中", tone: "accent" },
	};
	return meta[state];
}

export function publishMeta(state: PublishState): StateMeta {
	const meta: Record<PublishState, StateMeta> = {
		unpublished: { label: "未发布", tone: "neutral" }, queued: { label: "排队中", tone: "accent" },
		submitted: { label: "已提交", tone: "accent" }, deploying: { label: "部署中", tone: "accent" },
		verifying: { label: "核验中", tone: "accent" }, pending_verify: { label: "待核验", tone: "amber" },
		partial_live: { label: "部分上线", tone: "amber" }, live: { label: "已上线", tone: "green" },
		withdrawing: { label: "撤回中", tone: "accent" }, partial_withdrawn: { label: "部分撤回", tone: "amber" },
		withdrawn: { label: "已撤回", tone: "neutral" }, failed: { label: "失败", tone: "red" },
	};
	return meta[state];
}

export function planMeta(state: PublishPlan): StateMeta {
	const meta: Record<PublishPlan, StateMeta> = {
		immediate: { label: "立即发布", tone: "neutral" }, scheduled: { label: "定时发布", tone: "accent" },
	};
	return meta[state];
}

export function deviceSyncMeta(state: DeviceSyncState): StateMeta {
	const meta: Record<DeviceSyncState, StateMeta> = {
		local_only: { label: "仅本机", tone: "amber" }, synced: { label: "已同步", tone: "green" }, needs_reupload: { label: "需重新上传", tone: "red" },
	};
	return meta[state];
}

export function sourceHealthMeta(state: SourceHealth): StateMeta {
	const meta: Record<SourceHealth, StateMeta> = {
		synced: { label: "已同步", tone: "green" }, pending: { label: "待核验", tone: "amber" },
		failed: { label: "失败", tone: "red" }, removed: { label: "已移除", tone: "neutral" },
	};
	return meta[state];
}

export function isDynamicShareable(item: StudioDynamic): boolean {
	return item.visibility === "public" && item.managementState === "normal" && !!item.verifiedSnapshot
		&& ["live", "queued", "submitted", "deploying", "verifying"].includes(item.publishState);
}

export function cardSignals(item: StudioDynamic): StateMeta[] {
	const signals: StateMeta[] = [];
	const state = item.publishState;
	const dirty = hasUnpublishedChanges(item);
	const count = (status: SourceHealth) => item.sourceReceipts.filter((receipt) => receipt.state === status).length;
	if (state === "withdrawing" || state === "partial_withdrawn") {
		signals.push({ label: count("removed") ? "部分撤回 · " + count("removed") + "/2 源已移除" : "撤回中", tone: "amber" });
	} else if (state === "partial_live") {
		signals.push({ label: "部分上线 · " + count("synced") + "/2 源已确认", tone: "amber" });
	} else if (state === "failed") {
		signals.push({ label: "发布失败", tone: "red" });
	} else if (state === "queued" && item.publishPlan === "scheduled" && item.scheduledAt) {
		signals.push({ label: "定时 · " + formatShortTime(item.scheduledAt), tone: "accent" });
	} else if (item.visibility === "private") {
		signals.push({ label: "仅自己可见", tone: "neutral" });
	} else if (state === "unpublished") {
		signals.push({ label: "草稿", tone: "neutral" });
	} else if (state !== "live") {
		signals.push(publishMeta(state));
	}
	if (dirty && state !== "unpublished") signals.push({ label: "有未发布修改", tone: "amber" });
	if (item.managementState !== "normal") signals.unshift(managementMeta(item.managementState));
	return signals.slice(0, 2);
}

export function hasUnpublishedChanges(item: StudioDynamic): boolean {
	return item.editState === "dirty" || (!!item.verifiedSnapshot && item.currentRev > item.verifiedSnapshot.rev);
}

export function topicKey(topic: string): string {
	return topic.trim().replace(/^#/, "").normalize("NFC").toLowerCase();
}

export function extractTopicsFromText(text: string): string[] {
	const topics = new Map<string, string>();
	let fence = "";
	for (const line of text.split(/\r?\n/)) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
			continue;
		}
		if (marker) { fence = marker[1]; continue; }
		if (/^(?: {4}|\t)/.test(line)) continue;
		const visible = line.replace(/(`+)(.*?)\1/g, " ").replace(/(?:https?:\/\/|www\.)[^\s<]+/gi, " ");
		for (const match of visible.matchAll(/(?<![\\\p{L}\p{N}_#])#([\p{L}\p{N}_-]+)/gu)) {
			const topic = match[1];
			if (/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(topic) || !/\p{L}/u.test(topic)) continue;
			const key = topicKey(topic);
			if (!topics.has(key)) topics.set(key, topic);
		}
	}
	return [...topics.values()];
}

export function collectTopicStats(items: StudioDynamic[]): { topic: string; count: number }[] {
	const stats = new Map<string, { topic: string; count: number }>();
	for (const item of items) {
		if (item.managementState === "trash") continue;
		const seen = new Set<string>();
		for (const rawTopic of [...item.topics, ...extractTopicsFromText(item.content)]) {
			const key = topicKey(rawTopic);
			if (!key || seen.has(key)) continue;
			seen.add(key);
			const entry = stats.get(key);
			if (entry) entry.count++;
			else stats.set(key, { topic: rawTopic.trim().replace(/^#/, ""), count: 1 });
		}
	}
	return [...stats.values()].sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic, "zh-CN"));
}

export function detectBilibiliInput(text: string): { bvid: string; url: string } | null {
	const match = /(?:^|[^\w.-])(?:https?:\/\/)?(?:[\w-]+\.)?bilibili\.com\/video\/(BV[\da-z]{10})(?![\da-z])/i.exec(text)
		?? /(?:^|[^\w])(BV1[\da-z]{9})(?![\da-z_])/i.exec(text);
	if (!match) return null;
	const bvid = `BV${match[1].slice(2)}`;
	return { bvid, url: `https://www.bilibili.com/video/${bvid}/` };
}

export async function simulateFetchBilibili(bvid: string, forceFail = false): Promise<BilibiliCardSnapshot> {
	await new Promise<void>((resolve) => setTimeout(resolve, 350));
	const snapshot = { bvid, url: `https://www.bilibili.com/video/${bvid}/`, title: "", author: "", cover: "", duration: "" };
	if (forceFail || /FAIL/i.test(bvid)) return { ...snapshot, fetchState: "failed", fetchError: "模拟获取视频信息失败，请重试或手动填写标题" };
	return {
		...snapshot, title: `哔哩哔哩视频 ${bvid}`, author: "模拟 UP 主", duration: "04:32", desc: "本地模拟视频简介",
		cover: makeLocalSvgThumb("哔哩哔哩", bvid, 330, 640, 360), views: "1.2万", danmaku: "128", fetchState: "ready",
	};
}

export function serializeComposerMarkdown(draft: Pick<StudioComposerDraft, "mode" | "content" | "topics" | "bilibili" | "media">): string {
	if (draft.mode === "markdown") return draft.content;
	const blocks = draft.content ? [draft.content] : [];
	const existingTopics = new Set(extractTopicsFromText(draft.content).map(topicKey));
	const extraTopics: string[] = [];
	for (const topic of draft.topics) {
		const key = topicKey(topic);
		if (!key || existingTopics.has(key)) continue;
		existingTopics.add(key);
		extraTopics.push(`#${topic.trim().replace(/^#/, "")}`);
	}
	if (extraTopics.length) blocks.push(extraTopics.join(" "));
	if (draft.bilibili) {
		const { bvid, title, author, cover, duration, desc, views, danmaku } = draft.bilibili;
		const escapeAttribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replace(/\r?\n/g, "&#10;");
		const attributes = Object.entries({ bvid, title, author, cover, duration, desc, views, danmaku })
			.filter((entry): entry is [string, string] => !!entry[1])
			.map(([key, value]) => `${key}="${escapeAttribute(value)}"`);
		blocks.push(`::bilibili{${attributes.join(" ")}}`);
	}
	for (const item of draft.media) {
		const url = (item.fullUrl || item.previewUrl || item.thumbUrl || "").replace(/[\s()<>]/g, (char) => encodeURIComponent(char).replace("(", "%28").replace(")", "%29"));
		const alt = item.alt.replace(/[\\[\]]/g, "\\$&").replace(/\r?\n/g, " ");
		blocks.push(`![${alt}](${url})`);
	}
	return blocks.join("\n\n");
}

export function shouldOpenInMarkdownMode(item: Pick<StudioDynamic, "isLegacyMixed" | "content" | "mode">): boolean {
	return item.mode === "markdown" || item.isLegacyMixed || /!\[[^\]]*\](?:\(|\[)|<\/?[a-z][\w.:-]*(?:\s|\/?>)|(?:^|\n)\s*:{2,}[\w-]+|:[\w-]+\[|\[grid\]/i.test(item.content);
}

export function resolveDisplayTime(draft: Pick<StudioComposerDraft, "displayTimeMode" | "customDisplayTime" | "scheduledAt" | "media">): string {
	let time = "";
	switch (draft.displayTimeMode) {
		case "custom": time = draft.customDisplayTime; break;
		case "scheduled": time = draft.scheduledAt; break;
		case "first_photo": time = draft.media[0]?.exifTime ?? ""; break;
		case "earliest_photo": {
			const earliest = Math.min(...draft.media.map((item) => Date.parse(item.exifTime ?? "")).filter(Number.isFinite));
			if (Number.isFinite(earliest)) return new Date(earliest).toISOString();
			break;
		}
		case "now": break;
	}
	const parsed = Date.parse(time);
	return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

export function createEmptyDraft(): StudioComposerDraft {
	return {
		editingId: null, mode: "structured", isLegacyMixed: false, content: "", location: "", pinned: false,
		topics: [], refs: [], visibility: "public", displayTimeMode: "now", customDisplayTime: "", scheduledAt: "",
		media: [], bilibili: null, initialMediaOrder: [], sortHistory: [], undoStack: [], redoStack: [],
		deviceSync: "local_only", lastSavedAt: null, autosaving: false, activeJobId: null, hasLiveVerifiedBase: false,
	};
}

export function createDraftFromDynamic(item: StudioDynamic): StudioComposerDraft {
	const markdownMode = shouldOpenInMarkdownMode(item);
	return {
		...createEmptyDraft(), editingId: item.id, mode: markdownMode ? "markdown" : "structured", isLegacyMixed: item.isLegacyMixed,
		content: markdownMode ? item.markdown || item.content : item.content, location: item.location, pinned: item.pinned,
		topics: [...item.topics], refs: [...item.refs], visibility: item.visibility, displayTimeMode: item.displayTimeMode,
		customDisplayTime: item.displayTime, scheduledAt: item.scheduledAt ?? "", media: item.media.map((media) => ({ ...media })),
		bilibili: item.bilibili ? { ...item.bilibili } : null, initialMediaOrder: item.media.map((media) => media.id),
		deviceSync: item.deviceSync, lastSavedAt: item.updatedAt, hasLiveVerifiedBase: !!item.verifiedSnapshot,
	};
}

export function pushContentHistory(draft: StudioComposerDraft, nextContent: string): StudioComposerDraft {
	if (draft.content === nextContent) return draft;
	return { ...draft, content: nextContent, undoStack: [...draft.undoStack, draft.content].slice(-50), redoStack: [] };
}

export function undoContentHistory(draft: StudioComposerDraft): StudioComposerDraft {
	if (!draft.undoStack.length) return draft;
	return { ...draft, content: draft.undoStack.at(-1)!, undoStack: draft.undoStack.slice(0, -1), redoStack: [...draft.redoStack, draft.content] };
}

export function redoContentHistory(draft: StudioComposerDraft): StudioComposerDraft {
	if (!draft.redoStack.length) return draft;
	return { ...draft, content: draft.redoStack.at(-1)!, redoStack: draft.redoStack.slice(0, -1), undoStack: [...draft.undoStack, draft.content].slice(-50) };
}

export function pushSortSnapshot(draft: StudioComposerDraft, label: string): StudioComposerDraft {
	return { ...draft, sortHistory: [...draft.sortHistory, { ids: draft.media.map((item) => item.id), label }] };
}

export function undoLastSort(draft: StudioComposerDraft): StudioComposerDraft {
	const snapshot = draft.sortHistory.at(-1);
	if (!snapshot) return draft;
	return { ...draft, media: restoreInitialOrder(draft.media, snapshot.ids), sortHistory: draft.sortHistory.slice(0, -1) };
}

export function validateComposerForPublish(draft: StudioComposerDraft, targetPlan: PublishPlan = "immediate"): StudioValidationResult {
	const blockers: StudioValidationIssue[] = [];
	const warnings: StudioValidationIssue[] = [];
	if (!draft.content.trim() && !draft.media.length && !draft.bilibili) blockers.push({ code: "empty_content", message: "请输入正文或添加图片、B站视频", field: "content" });
	for (const [index, item] of draft.media.entries()) {
		if (item.uploadState === "uploaded") continue;
		const failed = item.uploadState === "failed";
		blockers.push({ code: failed ? "media_failed" : "media_pending", message: `第 ${index + 1} 张图片（${item.fileName}）${failed ? "上传失败，请重试" : "尚未上传完成"}`, field: `media.${item.id}` });
	}
	if (targetPlan === "scheduled" || draft.displayTimeMode === "scheduled") {
		const scheduled = Date.parse(draft.scheduledAt);
		if (!Number.isFinite(scheduled) || scheduled <= Date.now()) blockers.push({ code: "invalid_schedule", message: "请选择晚于当前时间的定时发布时间", field: "scheduledAt" });
	}
	if (draft.bilibili && !draft.bilibili.title.trim()) {
		blockers.push({ code: "bilibili_title_required", message: draft.bilibili.fetchState === "failed" ? "B站视频信息获取失败，请重试或手动填写标题" : "请填写B站视频标题", field: "bilibili" });
	}
	for (const group of findDuplicateGroups(draft.media).groups) warnings.push({ code: "duplicate_media", message: `第 ${group.indices.join("、")} 张图片为同一文件，可确认后继续发布`, field: "media" });
	return { ok: blockers.length === 0, blockers, warnings };
}

export function filterStudioDynamics(items: StudioDynamic[], opts: { section: StudioNavSection; feedFilter: StudioFeedFilter; moreTab: StudioMoreTab; topic: string; search: string }): StudioDynamic[] {
	const topic = topicKey(opts.topic);
	const search = opts.search.trim().toLowerCase();
	return items.filter((item) => {
		if (opts.section === "more" && opts.moreTab !== "jobs") {
			if (item.managementState !== opts.moreTab) return false;
		} else if (opts.section === "more") {
			if (["unpublished", "live", "withdrawn"].includes(item.publishState)) return false;
		} else if (item.managementState !== "normal") return false;
		if (opts.section === "drafts" && item.publishState !== "unpublished" && !hasUnpublishedChanges(item)) return false;
		if (opts.section === "feed") {
			if (opts.feedFilter === "scheduled" && (item.publishPlan !== "scheduled" || !item.scheduledAt || item.publishState !== "queued")) return false;
			if (opts.feedFilter === "public" && !isDynamicShareable(item)) return false;
			if (opts.feedFilter === "private" && (item.visibility !== "private" || ["withdrawing", "partial_withdrawn"].includes(item.publishState))) return false;
		}
		const topics = [...item.topics, ...extractTopicsFromText(item.content)];
		if (topic && !topics.some((value) => topicKey(value) === topic)) return false;
		return !search || [item.content, item.markdown, item.location, item.slug, ...topics, ...item.refs, item.bilibili?.title, item.bilibili?.bvid, ...item.media.map((media) => media.fileName)].join("\n").toLowerCase().includes(search);
	});
}

export function buildArticleDraftPreview(items: StudioDynamic[]): StudioArticleDraftPreview {
	const createdAt = new Date().toISOString();
	return {
		id: `article-draft-${createdAt}-${items.map((item) => item.id).join("-")}`, title: "动态精选",
		sourceIds: items.map((item) => item.id), createdAt, includesPrivate: items.some((item) => item.visibility === "private"),
		markdown: items.map((item) => `## ${formatFullTime(item.displayTime)}\n\n${item.markdown || serializeComposerMarkdown(createDraftFromDynamic(item))}`).join("\n\n---\n\n"),
	};
}

export function formatShortTime(iso: string): string {
	const time = new Date(iso);
	return Number.isFinite(time.getTime()) ? time.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "—";
}

export function formatFullTime(iso: string): string {
	const time = new Date(iso);
	return Number.isFinite(time.getTime()) ? time.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }) : "—";
}

export function createPublishStepsForState(state: PublishState, hasMedia: boolean): StudioPublishStep[] {
	const labels = ["上传中/处理中", "已保存", "等待发布", "已提交", "部署中", "核验中", "已上线"];
	const positions: Record<PublishState, number> = {
		unpublished: 1, queued: 2, submitted: 3, deploying: 4, verifying: 5, pending_verify: 5,
		partial_live: 5, live: 7, withdrawing: 5, partial_withdrawn: 5, withdrawn: 6, failed: 3,
	};
	const position = positions[state];
	return labels.map((label, index): StudioPublishStep => ({
		label, state: index < position ? "done" : index > position ? "pending" : state === "failed" ? "failed" : "active",
	})).filter((_, index) => hasMedia || index !== 0);
}

export function buildDynamicMarkdownPreviewSource(draft: StudioComposerDraft): string {
	return draft.content;
}
