import { makeLocalSvgThumb } from "./studio-media";
import {
	createPublishStepsForState,
	extractTopicsFromText,
	resolveDisplayTime,
	serializeComposerMarkdown,
} from "./studio-state";
import type {
	PublishPlan,
	StudioComposerDraft,
	StudioDynamic,
	StudioMediaItem,
	StudioPublishJob,
} from "./studio-types";

type Revision = StudioDynamic["revisions"][number];
type Snapshot = NonNullable<StudioDynamic["verifiedSnapshot"]>;
type ReceiptState = StudioDynamic["sourceReceipts"][number]["state"];
type RevisionEntry = [
	rev: number,
	savedAt: string,
	summary: string,
	snapshotTag?: Revision["snapshotTag"],
	body?: string,
	mode?: StudioDynamic["mode"],
	visibility?: StudioDynamic["visibility"],
	mediaCount?: number,
];

let mediaSerial = 0;

function makePhoto(
	label: string,
	hue: number,
	overrides: Partial<StudioMediaItem> = {},
): StudioMediaItem {
	const serial = ++mediaSerial;
	const previewUrl = makeLocalSvgThumb(
		label,
		`本地模拟图 ${String(serial).padStart(2, "0")}`,
		hue,
		640,
		480,
	);
	const uploadState = overrides.uploadState ?? "uploaded";
	return {
		id: `mock-media-${serial}`,
		fileName: `mock-${String(serial).padStart(2, "0")}.jpg`,
		alt: label,
		size: 210_000 + serial * 4096,
		digest: `mock-digest-${serial}`,
		width: 1600,
		height: 1200,
		mime: "image/jpeg",
		previewUrl,
		...(uploadState === "uploaded"
			? { thumbUrl: previewUrl, fullUrl: previewUrl }
			: {}),
		exifTime: `2026-12-${String(1 + (serial % 18)).padStart(2, "0")}T08:40:00.000Z`,
		gpsStripped: true,
		selectedIndex: serial,
		uploadState,
		uploadProgress: uploadState === "uploaded" ? 100 : 0,
		attemptId: 1,
		...overrides,
	};
}

function makePhotos(
	prefix: string,
	count: number,
	startHue: number,
	overrides: Partial<StudioMediaItem> = {},
): StudioMediaItem[] {
	return Array.from({ length: count }, (_, i) =>
		makePhoto(`${prefix} ${i + 1}`, startHue + i * 23, {
			fileName: `${prefix}-${String(i + 1).padStart(2, "0")}.jpg`,
			alt: `${prefix} 第 ${i + 1} 张`,
			selectedIndex: i,
			...overrides,
		}),
	);
}

function makeRevisions(
	content: string,
	mediaCount: number,
	entries: RevisionEntry[],
): StudioDynamic["revisions"] {
	return entries.map(
		([rev, savedAt, summary, snapshotTag, body, mode, visibility, count]) => ({
			rev,
			savedAt,
			summary,
			content: body ?? content,
			mode: mode ?? "structured",
			mediaCount: count ?? mediaCount,
			visibility: visibility ?? "public",
			snapshotTag,
		}),
	);
}

function makeReceipts(
	sha: string | undefined,
	checkedAt: string,
	cloudflare: { state?: ReceiptState; detail?: string } = {},
	edgeone: { state?: ReceiptState; detail?: string } = {},
): StudioDynamic["sourceReceipts"] {
	const shaField = sha ? { sha } : {};
	return [
		{
			source: "cloudflare",
			label: "Cloudflare Pages",
			state: cloudflare.state ?? "synced",
			detail: cloudflare.detail ?? "主站已同步至最新提交并通过访问核验",
			checkedAt,
			...shaField,
		},
		{
			source: "edgeone",
			label: "腾讯云 EdgeOne",
			state: edgeone.state ?? "synced",
			detail: edgeone.detail ?? "边缘节点缓存已刷新，页面返回 200",
			checkedAt,
			...shaField,
		},
	];
}

function makeSnapshot(
	rev: number,
	slug: string,
	publishedAt: string,
	displayTime: string,
	content: string,
	media: StudioMediaItem[],
	extras: Partial<Snapshot> = {},
): Snapshot {
	return {
		rev,
		slug,
		publicUrl: `/dynamic/${slug}/`,
		publishedAt,
		displayTime,
		content,
		markdown: content,
		topics: [],
		location: "",
		pinned: false,
		media: media.map((item) => ({ ...item })),
		...extras,
	};
}

const SHA_LIVE = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const SHA_PARTIAL = "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";
const SHA_WITHDRAW = "4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f";

export function createMockDynamics(): StudioDynamic[] {
	const pinnedContent =
		"冷空气终于把广州吹到了 12 度，窝在宿舍把《原神》的雪地图又跑了一遍。十二张截图按时间顺序排好，最后一张是回望雪山的那一帧，留着当壁纸。\n\n#冬日游戏记录 #广州天气";
	const pinnedMedia = makePhotos("原神雪景", 12, 190);
	const pinnedSnapshot = makeSnapshot(
		3,
		"guangzhou-cold-snap",
		"2026-12-18T09:22:00.000Z",
		"2026-12-18T09:20:00.000Z",
		pinnedContent,
		pinnedMedia,
		{
			topics: ["广州天气", "冬日记录"],
			location: "广东广州",
			pinned: true,
		},
	);

	const biliCard: NonNullable<StudioDynamic["bilibili"]> = {
		bvid: "BV1xx411c7mD",
		url: "/mock/bilibili/BV1xx411c7mD/",
		title: "【原神】雪夜里的旧城灯火：八分钟看完冬幕节隐藏剧情",
		author: "冬夜放映室",
		cover: makeLocalSvgThumb(
			"B站视频",
			"BV1xx411c7mD · 16:9 封面",
			335,
			640,
			360,
		),
		duration: "08:42",
		desc: "本地模拟的 B 站视频卡片，用于验证列表卡片与详情内嵌 16:9 播放器。",
		views: "2.4万",
		danmaku: "316",
		fetchState: "ready",
	};
	const biliContent =
		"B 站上刷到一个很合冬天氛围的游戏切片，八分多钟把整段冬幕节支线讲得又暖又好笑，配饭刚好。\n\n#B站分享 #原神";
	const biliSnapshot = makeSnapshot(
		2,
		"bili-winter-playlist",
		"2026-12-17T11:18:00.000Z",
		"2026-12-17T11:15:00.000Z",
		biliContent,
		[],
		{
			topics: ["B站分享", "原神"],
			location: "广东广州",
			markdown: `${biliContent}\n\n::bilibili{bvid="${biliCard.bvid}"}`,
			bilibili: { ...biliCard },
		},
	);

	const dirtyOld =
		"周末把桌面重新收拾了一遍，给显示器换了个木色支架，顺手把线材全塞进了理线槽。晚上开灯之后终于不像机房了。";
	const dirtyNew = `${dirtyOld}\n\n补充：又加了一张夜间开灯后的效果图，准备下次一起发布。`;
	const dirtyMedia = makePhotos("桌面改造", 3, 32);
	const dirtySnapshot = makeSnapshot(
		3,
		"dirty-edit-demo",
		"2026-12-16T07:22:00.000Z",
		"2026-12-16T07:30:00.000Z",
		dirtyOld,
		dirtyMedia.slice(0, 2),
		{
			topics: ["桌面改造"],
			location: "广东广州",
		},
	);

	const partialContent =
		"周末去了一趟老城区的花市，天色暗下来后摊位上的暖黄灯泡特别好看，随手拍了几张。EdgeOne 那边好像还没刷新，先等它补齐。\n\n#广州花市 #扫街";
	const partialMedia = makePhotos("花市夜景", 4, 36);

	const withdrawingContent =
		"之前那条带门牌号的照片被朋友提醒可能暴露住址，已经申请撤回。等 Cloudflare 和 EdgeOne 都核验下线才算真正结束，这期间它仍显示为公开。\n\n#记录修正";
	const withdrawingMedia = makePhotos("撤回演示", 2, 4);
	const withdrawingSnapshot = makeSnapshot(
		2,
		"withdrawing-privacy-fix",
		"2026-12-15T13:10:00.000Z",
		"2026-12-15T13:05:00.000Z",
		withdrawingContent,
		withdrawingMedia,
		{
			topics: ["记录修正"],
			location: "广东广州",
		},
	);

	const failedContent =
		"整理了一组冬至包饺子的照片，馅料是玉米猪肉和香菇青菜，结果发布时主仓库推送超时了。草稿和图片都还在，等会儿点重试。\n\n#冬至 #家常饭";
	const failedMedia = makePhotos("冬至饺子", 3, 12);
	const privateContent =
		"只留给自己的年末复盘：今年最满意的事是坚持把每天的碎碎念写下来，虽然很多都没有公开发布。\n\n#私人记录";
	const privateMedia = makePhotos("私密日记", 2, 280);
	const scheduledContent =
		"平安夜那天下午准备发一条年度歌单总结，先放在定时队列里，等圣诞当天中午再和大家见面。\n\n#圣诞 #年度歌单";
	const scheduledMedia = makePhotos("年度歌单", 3, 260);

	const legacyMedia = makePhotos("旧图文", 2, 205);
	const legacyMarkdown = `去年冬天沿着珠江走了一下午，风很大，但江边的灯亮起来时觉得值了。\n\n> 有些路适合慢慢走，有些风景适合回头再看。\n\n![江边路灯](<${legacyMedia[0].previewUrl}>)\n\n路过一座旧码头，船靠岸的声音很轻。\n\n![码头暮色](<${legacyMedia[1].previewUrl}>)\n\n#广州漫步 #旧照片`;
	const legacySnapshot = makeSnapshot(
		2,
		"legacy-mixed-trip",
		"2026-12-05T10:05:00.000Z",
		"2026-12-05T10:00:00.000Z",
		legacyMarkdown,
		legacyMedia,
		{
			topics: ["广州漫步", "旧照片"],
			location: "广东广州",
			markdown: legacyMarkdown,
		},
	);

	const draftContent =
		"还没整理完的一组草稿：前两张是同一张照片误选了两次，第三张上传时断网失败了。等网络好点再重试上传。\n\n#草稿箱";
	const draftMedia = makePhotos("草稿随拍", 3, 15, {
		uploadState: "local_only",
		uploadProgress: 0,
		attemptId: 1,
	});
	draftMedia[1] = {
		...draftMedia[1],
		digest: draftMedia[0].digest,
		size: draftMedia[0].size,
	};
	draftMedia[2] = {
		...draftMedia[2],
		uploadState: "failed",
		uploadProgress: 50,
		uploadError: "模拟上传失败，请重试",
		attemptId: 2,
	};

	const archivedContent =
		"翻到夏末去海边拍的几张照片，风把头发吹得乱七八糟，但天真的很蓝。这条已经归档，留作纪念。\n\n#夏日海边 #归档";
	const archivedMedia = makePhotos("夏日海边", 4, 195);
	const archivedSnapshot = makeSnapshot(
		1,
		"archived-summer-trip",
		"2026-12-03T09:44:00.000Z",
		"2026-12-03T09:40:00.000Z",
		archivedContent,
		archivedMedia,
		{
			topics: ["夏日海边", "归档"],
			location: "广东珠海",
		},
	);

	const trashContent =
		"测试发布时重复的一条动态，已经撤回并移入回收站，保留一段时间后彻底清理。\n\n#测试";
	const trashMedia = makePhotos("回收站图片", 1, 0, {
		isHistoricalLocal: true,
	});

	return [
		{
			id: "dyn-pinned-live",
			slug: "guangzhou-cold-snap",
			mode: "structured",
			isLegacyMixed: false,
			content: pinnedContent,
			markdown: pinnedContent,
			location: "广东广州",
			pinned: true,
			topics: ["广州天气", "冬日记录"],
			refs: ["dyn-bili-live"],
			displayTime: "2026-12-18T09:20:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-18T09:10:00.000Z",
			updatedAt: "2026-12-18T09:25:00.000Z",
			media: pinnedMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "live",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 3,
			verifiedSnapshot: pinnedSnapshot,
			revisions: makeRevisions(pinnedContent, 12, [
				[1, "2026-12-18T09:12:00.000Z", "创建草稿", "autosave"],
				[2, "2026-12-18T09:16:00.000Z", "补充标签与地理位置", "manual"],
				[3, "2026-12-18T09:22:00.000Z", "发布上线并置顶", "live_verified"],
			]),
			sourceReceipts: makeReceipts(SHA_LIVE, "2026-12-18T09:24:00.000Z"),
			commentCount: 86,
			likeCount: 412,
		},
		{
			id: "dyn-bili-live",
			slug: "bili-winter-playlist",
			mode: "structured",
			isLegacyMixed: false,
			content: biliContent,
			markdown: biliSnapshot.markdown,
			location: "广东广州",
			pinned: false,
			topics: ["B站分享", "原神"],
			refs: ["dyn-pinned-live", "dyn-legacy-mixed"],
			displayTime: "2026-12-17T11:15:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-17T11:00:00.000Z",
			updatedAt: "2026-12-17T11:20:00.000Z",
			media: [],
			bilibili: { ...biliCard },
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "live",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 2,
			verifiedSnapshot: biliSnapshot,
			revisions: makeRevisions(biliContent, 0, [
				[1, "2026-12-17T11:04:00.000Z", "粘贴 B 站链接并抓取卡片", "autosave"],
				[2, "2026-12-17T11:18:00.000Z", "核验完成并上线", "live_verified"],
			]),
			sourceReceipts: makeReceipts(
				"b2c3d4e5f6a708192a3b4c5d6e7f809123456789",
				"2026-12-17T11:19:00.000Z",
			),
			commentCount: 24,
			likeCount: 68,
		},
		{
			id: "dyn-dirty-edit",
			slug: "dirty-edit-demo",
			mode: "structured",
			isLegacyMixed: false,
			content: dirtyNew,
			markdown: dirtyNew,
			location: "广东广州",
			pinned: false,
			topics: ["桌面改造"],
			refs: ["dyn-pinned-live"],
			displayTime: "2026-12-16T07:30:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-16T07:00:00.000Z",
			updatedAt: "2026-12-19T08:10:00.000Z",
			media: dirtyMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "dirty",
			publishState: "live",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 4,
			pendingRev: 4,
			verifiedSnapshot: dirtySnapshot,
			revisions: makeRevisions(dirtyOld, 2, [
				[1, "2026-12-16T07:04:00.000Z", "创建草稿", "autosave"],
				[2, "2026-12-16T07:12:00.000Z", "调整配图顺序", "manual"],
				[3, "2026-12-16T07:22:00.000Z", "发布上线", "live_verified"],
				[
					4,
					"2026-12-19T08:10:00.000Z",
					"补充夜间效果图（待发布）",
					"pending_publish",
					dirtyNew,
					undefined,
					undefined,
					3,
				],
			]),
			sourceReceipts: makeReceipts(
				"c3d4e5f6a7b8091a2b3c4d5e6f708192a3b4c5d6",
				"2026-12-16T07:23:00.000Z",
			),
			commentCount: 15,
			likeCount: 47,
		},
		{
			id: "dyn-partial-live",
			slug: "partial-edgeone-outage",
			mode: "structured",
			isLegacyMixed: false,
			content: partialContent,
			markdown: partialContent,
			location: "广东广州",
			pinned: false,
			topics: ["广州花市", "扫街"],
			refs: ["dyn-withdrawing"],
			displayTime: "2026-12-19T06:25:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-19T06:20:00.000Z",
			updatedAt: "2026-12-19T06:50:00.000Z",
			media: partialMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "partial_live",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 2,
			verifiedSnapshot: null,
			revisions: makeRevisions(partialContent, 4, [
				[1, "2026-12-19T06:22:00.000Z", "创建草稿", "autosave"],
				[2, "2026-12-19T06:34:00.000Z", "提交双源发布", "pending_publish"],
			]),
			sourceReceipts: makeReceipts(
				SHA_PARTIAL,
				"2026-12-19T06:50:00.000Z",
				{ state: "synced", detail: "Cloudflare 主站已上线，页面访问正常" },
				{
					state: "failed",
					detail:
						"EdgeOne 刷新超时（30s 未返回）：边缘节点未完成页面刷新，待重试补发",
				},
			),
			commentCount: 0,
			likeCount: 2,
		},
		{
			id: "dyn-withdrawing",
			slug: "withdrawing-privacy-fix",
			mode: "structured",
			isLegacyMixed: false,
			content: withdrawingContent,
			markdown: withdrawingContent,
			location: "广东广州",
			pinned: false,
			topics: ["记录修正"],
			refs: ["dyn-pinned-live"],
			displayTime: "2026-12-15T13:05:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-15T13:00:00.000Z",
			updatedAt: "2026-12-20T02:10:00.000Z",
			media: withdrawingMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "withdrawing",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 2,
			verifiedSnapshot: withdrawingSnapshot,
			revisions: makeRevisions(withdrawingContent, 2, [
				[1, "2026-12-15T13:04:00.000Z", "创建草稿", "autosave"],
				[2, "2026-12-15T13:10:00.000Z", "发布上线", "live_verified"],
			]),
			sourceReceipts: makeReceipts(
				SHA_WITHDRAW,
				"2026-12-20T02:12:00.000Z",
				{ state: "removed", detail: "Cloudflare 主站页面已下线并返回 404" },
				{ state: "pending", detail: "EdgeOne 正在核验下线状态，尚未返回结果" },
			),
			commentCount: 12,
			likeCount: 33,
		},
		{
			id: "dyn-publish-failed",
			slug: "publish-failed-timeout",
			mode: "structured",
			isLegacyMixed: false,
			content: failedContent,
			markdown: failedContent,
			location: "广东广州",
			pinned: false,
			topics: ["冬至", "家常饭"],
			refs: ["dyn-dirty-edit"],
			displayTime: "2026-12-20T03:08:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-20T03:05:00.000Z",
			updatedAt: "2026-12-20T03:12:00.000Z",
			media: failedMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "failed",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 2,
			verifiedSnapshot: null,
			lastError: "模拟主仓库推送超时：远端基线检查未通过，草稿与附件均已保留",
			revisions: makeRevisions(failedContent, 3, [
				[1, "2026-12-20T03:06:00.000Z", "创建草稿并上传图片", "autosave"],
				[
					2,
					"2026-12-20T03:10:00.000Z",
					"尝试发布失败，保留现场",
					"pending_publish",
				],
			]),
			sourceReceipts: makeReceipts(
				undefined,
				"2026-12-20T03:12:00.000Z",
				{
					state: "failed",
					detail: "主仓库推送超时：远端基线检查未通过，提交已回滚",
				},
				{ state: "pending", detail: "等待主站提交成功后才会触发同步" },
			),
			commentCount: 0,
			likeCount: 0,
		},
		{
			id: "dyn-private-notes",
			slug: "private-notes",
			mode: "structured",
			isLegacyMixed: false,
			content: privateContent,
			markdown: privateContent,
			location: "广东广州",
			pinned: false,
			topics: ["私人记录"],
			refs: ["dyn-pinned-live"],
			displayTime: "2026-12-14T15:05:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-14T15:00:00.000Z",
			updatedAt: "2026-12-14T15:06:00.000Z",
			media: privateMedia,
			bilibili: null,
			visibility: "private",
			managementState: "normal",
			editState: "clean",
			publishState: "unpublished",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 1,
			verifiedSnapshot: null,
			revisions: makeRevisions(privateContent, 2, [
				[
					1,
					"2026-12-14T15:06:00.000Z",
					"保存仅自己可见记录",
					"manual",
					undefined,
					undefined,
					"private",
				],
			]),
			sourceReceipts: makeReceipts(
				undefined,
				"2026-12-14T15:06:00.000Z",
				{ state: "pending", detail: "私密动态仅保存在工作台，不进入公开站点" },
				{ state: "pending", detail: "私密动态仅保存在工作台，不进入公开站点" },
			),
			commentCount: 0,
			likeCount: 0,
		},
		{
			id: "dyn-scheduled-newyear",
			slug: "scheduled-christmas-post",
			mode: "structured",
			isLegacyMixed: false,
			content: scheduledContent,
			markdown: scheduledContent,
			location: "广东广州",
			pinned: false,
			topics: ["圣诞", "年度歌单"],
			refs: ["dyn-legacy-mixed"],
			displayTime: "2026-12-25T12:00:00.000Z",
			displayTimeMode: "scheduled",
			scheduledAt: "2026-12-25T12:00:00.000Z",
			createdAt: "2026-12-19T10:00:00.000Z",
			updatedAt: "2026-12-19T10:02:00.000Z",
			media: scheduledMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "queued",
			publishPlan: "scheduled",
			deviceSync: "synced",
			currentRev: 1,
			verifiedSnapshot: null,
			revisions: makeRevisions(scheduledContent, 3, [
				[1, "2026-12-19T10:02:00.000Z", "加入定时发布队列", "pending_publish"],
			]),
			sourceReceipts: makeReceipts(
				undefined,
				"2026-12-19T10:02:00.000Z",
				{
					state: "pending",
					detail: "定时任务已排队，将于 2026-12-25T12:00:00.000Z 自动触发",
				},
				{ state: "pending", detail: "等待定时任务触发后同步并核验" },
			),
			commentCount: 0,
			likeCount: 0,
		},
		{
			id: "dyn-legacy-mixed",
			slug: "legacy-mixed-trip",
			mode: "markdown",
			isLegacyMixed: true,
			content: legacyMarkdown,
			markdown: legacyMarkdown,
			location: "广东广州",
			pinned: false,
			topics: ["广州漫步", "旧照片"],
			refs: ["dyn-pinned-live"],
			displayTime: "2026-12-05T10:00:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-05T09:40:00.000Z",
			updatedAt: "2026-12-05T10:10:00.000Z",
			media: legacyMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "clean",
			publishState: "live",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 2,
			verifiedSnapshot: legacySnapshot,
			revisions: makeRevisions(legacyMarkdown, 2, [
				[
					1,
					"2026-12-05T09:45:00.000Z",
					"迁移旧图文混排内容",
					"manual",
					undefined,
					"markdown",
				],
				[
					2,
					"2026-12-05T10:05:00.000Z",
					"发布历史动态",
					"live_verified",
					undefined,
					"markdown",
				],
			]),
			sourceReceipts: makeReceipts(
				"d4e5f6a7b8c9012a3b4c5d6e7f8091a2b3c4d5e6",
				"2026-12-05T10:06:00.000Z",
			),
			commentCount: 19,
			likeCount: 57,
		},
		{
			id: "dyn-draft-local",
			slug: "draft-local-photos",
			mode: "structured",
			isLegacyMixed: false,
			content: draftContent,
			markdown: draftContent,
			location: "广东深圳",
			pinned: false,
			topics: ["草稿箱"],
			refs: ["dyn-dirty-edit"],
			displayTime: "2026-12-19T14:42:00.000Z",
			displayTimeMode: "now",
			createdAt: "2026-12-19T14:30:00.000Z",
			updatedAt: "2026-12-19T14:42:00.000Z",
			media: draftMedia,
			bilibili: null,
			visibility: "public",
			managementState: "normal",
			editState: "dirty",
			publishState: "unpublished",
			publishPlan: "immediate",
			deviceSync: "local_only",
			currentRev: 1,
			verifiedSnapshot: null,
			revisions: makeRevisions(draftContent, 3, [
				[
					1,
					"2026-12-19T14:42:00.000Z",
					"本机自动保存草稿（3 张图未传完）",
					"autosave",
				],
			]),
			sourceReceipts: makeReceipts(
				undefined,
				"2026-12-19T14:42:00.000Z",
				{ state: "pending", detail: "草稿仅保存在本机，尚未上传到主站" },
				{ state: "pending", detail: "草稿仅保存在本机，尚未上传到主站" },
			),
			commentCount: 0,
			likeCount: 0,
		},
		{
			id: "dyn-archived-trip",
			slug: "archived-summer-trip",
			mode: "structured",
			isLegacyMixed: false,
			content: archivedContent,
			markdown: archivedContent,
			location: "广东珠海",
			pinned: false,
			topics: ["夏日海边", "归档"],
			refs: ["dyn-legacy-mixed"],
			displayTime: "2026-12-03T09:40:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-03T09:30:00.000Z",
			updatedAt: "2026-12-10T11:00:00.000Z",
			media: archivedMedia,
			bilibili: null,
			visibility: "public",
			managementState: "archived",
			editState: "clean",
			publishState: "live",
			publishPlan: "immediate",
			deviceSync: "synced",
			currentRev: 1,
			verifiedSnapshot: archivedSnapshot,
			revisions: makeRevisions(archivedContent, 4, [
				[1, "2026-12-03T09:44:00.000Z", "发布后归档保留", "live_verified"],
			]),
			sourceReceipts: makeReceipts(
				"e5f6a7b8c9d0123a4b5c6d7e8f9012a3b4c5d6e7",
				"2026-12-03T09:45:00.000Z",
			),
			commentCount: 9,
			likeCount: 31,
		},
		{
			id: "dyn-trash-duplicate",
			slug: "trash-duplicate-post",
			mode: "structured",
			isLegacyMixed: false,
			content: trashContent,
			markdown: trashContent,
			location: "广东广州",
			pinned: false,
			topics: ["测试"],
			refs: [],
			displayTime: "2026-12-08T16:00:00.000Z",
			displayTimeMode: "custom",
			createdAt: "2026-12-08T15:50:00.000Z",
			updatedAt: "2026-12-12T09:30:00.000Z",
			media: trashMedia,
			bilibili: null,
			visibility: "private",
			managementState: "trash",
			editState: "clean",
			publishState: "withdrawn",
			publishPlan: "immediate",
			deviceSync: "local_only",
			currentRev: 2,
			verifiedSnapshot: null,
			revisions: makeRevisions(trashContent, 1, [
				[1, "2026-12-08T15:55:00.000Z", "测试发布", "manual"],
				[2, "2026-12-12T09:30:00.000Z", "撤回并移入回收站", "manual"],
			]),
			sourceReceipts: makeReceipts(
				"f6a7b8c9d0e1234a5b6c7d8e9f012a3b4c5d6e7f",
				"2026-12-12T09:32:00.000Z",
				{ state: "removed", detail: "已从 Cloudflare 主站移除" },
				{ state: "removed", detail: "已从 EdgeOne 边缘节点移除" },
			),
			commentCount: 0,
			likeCount: 0,
		},
	];
}

export function createMockPublishJobs(): StudioPublishJob[] {
	return [
		{
			id: "job-pinned-live",
			dynamicId: "dyn-pinned-live",
			title: "广州冷空气：十二张原神雪景截图",
			kind: "publish",
			state: "live",
			rev: 3,
			sha: SHA_LIVE,
			createdAt: "2026-12-18T09:18:00.000Z",
			updatedAt: "2026-12-18T09:24:00.000Z",
			sources: makeReceipts(SHA_LIVE, "2026-12-18T09:24:00.000Z"),
			steps: createPublishStepsForState("live", true),
		},
		{
			id: "job-partial-live",
			dynamicId: "dyn-partial-live",
			title: "老城区花市夜景（EdgeOne 待补发）",
			kind: "publish",
			state: "partial_live",
			rev: 2,
			sha: SHA_PARTIAL,
			createdAt: "2026-12-19T06:35:00.000Z",
			updatedAt: "2026-12-19T06:50:00.000Z",
			sources: makeReceipts(
				SHA_PARTIAL,
				"2026-12-19T06:50:00.000Z",
				{ state: "synced", detail: "Cloudflare 主站已上线，页面访问正常" },
				{
					state: "failed",
					detail: "EdgeOne 刷新超时（30s 未返回）：边缘节点未完成页面刷新",
				},
			),
			steps: createPublishStepsForState("partial_live", true),
		},
		{
			id: "job-withdrawing",
			dynamicId: "dyn-withdrawing",
			title: "撤回带门牌号的照片动态",
			kind: "withdraw",
			state: "withdrawing",
			rev: 2,
			sha: SHA_WITHDRAW,
			createdAt: "2026-12-20T02:05:00.000Z",
			updatedAt: "2026-12-20T02:12:00.000Z",
			sources: makeReceipts(
				SHA_WITHDRAW,
				"2026-12-20T02:12:00.000Z",
				{ state: "removed", detail: "Cloudflare 主站页面已下线并返回 404" },
				{ state: "pending", detail: "EdgeOne 正在核验下线状态，尚未返回结果" },
			),
			steps: createPublishStepsForState("withdrawing", true),
		},
		{
			id: "job-publish-failed",
			dynamicId: "dyn-publish-failed",
			title: "冬至包饺子记录（发布失败可重试）",
			kind: "publish",
			state: "failed",
			rev: 2,
			error: "模拟主仓库推送超时：远端基线检查未通过，草稿与附件均已保留",
			createdAt: "2026-12-20T03:06:00.000Z",
			updatedAt: "2026-12-20T03:12:00.000Z",
			sources: makeReceipts(
				undefined,
				"2026-12-20T03:12:00.000Z",
				{
					state: "failed",
					detail: "主仓库推送超时：远端基线检查未通过，提交已回滚",
				},
				{ state: "pending", detail: "等待主站提交成功后才会触发同步" },
			),
			steps: createPublishStepsForState("failed", true),
		},
		{
			id: "job-scheduled-christmas",
			dynamicId: "dyn-scheduled-newyear",
			title: "平安夜年度歌单总结（定时发布）",
			kind: "schedule",
			state: "queued",
			rev: 1,
			scheduledFor: "2026-12-25T12:00:00.000Z",
			createdAt: "2026-12-19T10:00:00.000Z",
			updatedAt: "2026-12-19T10:02:00.000Z",
			sources: makeReceipts(
				undefined,
				"2026-12-19T10:02:00.000Z",
				{
					state: "pending",
					detail: "定时任务已排队，将于 2026-12-25T12:00:00.000Z 自动触发",
				},
				{ state: "pending", detail: "等待定时任务触发后同步并核验" },
			),
			steps: createPublishStepsForState("queued", true),
		},
	];
}

export function mockDraftRecord(
	draft: StudioComposerDraft,
	dynamics: StudioDynamic[],
	plan: PublishPlan,
	nextPublishState: StudioDynamic["publishState"],
): StudioDynamic {
	const now = new Date().toISOString();
	const mergedTopics = Array.from(
		new Set([...draft.topics, ...extractTopicsFromText(draft.content)]),
	);
	const displayTime = resolveDisplayTime(draft);
	const markdown = serializeComposerMarkdown({
		...draft,
		topics: mergedTopics,
	});
	const existing = draft.editingId
		? dynamics.find((d) => d.id === draft.editingId)
		: undefined;
	if (existing) {
		const updated: StudioDynamic = {
			...existing,
			mode: draft.mode,
			isLegacyMixed: draft.isLegacyMixed,
			content: draft.content,
			markdown,
			location: draft.location,
			pinned: draft.pinned,
			topics: mergedTopics,
			refs: [...draft.refs],
			displayTime,
			displayTimeMode: draft.displayTimeMode,
			scheduledAt:
				nextPublishState === "unpublished" && existing.pendingRev
					? existing.scheduledAt
					: plan === "scheduled"
						? draft.scheduledAt
						: undefined,
			updatedAt: now,
			media: draft.media.map((m) => ({ ...m })),
			bilibili: draft.bilibili ? { ...draft.bilibili } : null,
			visibility:
				nextPublishState === "unpublished" &&
				existing.publishState !== "unpublished"
					? existing.visibility
					: draft.visibility,
			editState: nextPublishState === "unpublished" ? "dirty" : "clean",
			publishState:
				nextPublishState === "unpublished"
					? existing.publishState
					: nextPublishState,
			publishPlan:
				nextPublishState === "unpublished" && existing.pendingRev
					? existing.publishPlan
					: plan,
			deviceSync: "synced",
			currentRev: existing.currentRev + 1,
			pendingRev:
				nextPublishState === "unpublished"
					? existing.pendingRev
					: existing.currentRev + 1,
			revisions: [
				{
					rev: existing.currentRev + 1,
					savedAt: now,
					summary: draft.content.slice(0, 60) || "更新动态",
					content: draft.content,
					mode: draft.mode,
					mediaCount: draft.media.length,
					visibility: draft.visibility,
					snapshotTag:
						nextPublishState === "unpublished" ? "manual" : "pending_publish",
				},
				...existing.revisions,
			],
		};
		return updated;
	}
	const id = `dyn-${Date.now().toString(36)}`;
	const slug = `${now.slice(0, 10).replaceAll("-", "")}-${id.slice(-5)}`;
	const created: StudioDynamic = {
		id,
		slug,
		mode: draft.mode,
		isLegacyMixed: false,
		content: draft.content,
		markdown,
		location: draft.location,
		pinned: draft.pinned,
		topics: mergedTopics,
		refs: [...draft.refs],
		displayTime,
		displayTimeMode: draft.displayTimeMode,
		scheduledAt: plan === "scheduled" ? draft.scheduledAt : undefined,
		createdAt: now,
		updatedAt: now,
		media: draft.media.map((m) => ({ ...m })),
		bilibili: draft.bilibili ? { ...draft.bilibili } : null,
		visibility: draft.visibility,
		managementState: "normal",
		editState: nextPublishState === "unpublished" ? "dirty" : "clean",
		publishState: nextPublishState,
		publishPlan: plan,
		deviceSync: "synced",
		currentRev: 1,
		pendingRev: nextPublishState === "unpublished" ? undefined : 1,
		verifiedSnapshot: null,
		revisions: [
			{
				rev: 1,
				savedAt: now,
				summary: draft.content.slice(0, 60) || "新建动态",
				content: draft.content,
				mode: draft.mode,
				mediaCount: draft.media.length,
				visibility: draft.visibility,
				snapshotTag:
					nextPublishState === "unpublished" ? "manual" : "pending_publish",
			},
		],
		sourceReceipts: [],
		commentCount: 0,
		likeCount: 0,
	};
	return created;
}

export function mockJobTransition(
	jobs: StudioPublishJob[],
	dynamics: StudioDynamic[],
	jobId: string,
	state:
		| "deploying"
		| "live"
		| "partial_live"
		| "failed"
		| "withdrawing"
		| "partial_withdrawn"
		| "withdrawn",
) {
	const targetJob = jobs.find((j) => j.id === jobId);
	if (!targetJob || targetJob.cancelled) return;
	const item = dynamics.find((d) => d.id === targetJob.dynamicId);
	if (!item) return;
	const snapshot = targetJob.snapshot;
	const withdrawing = [
		"withdrawing",
		"partial_withdrawn",
		"withdrawn",
	].includes(state);
	if (withdrawing !== (targetJob.kind === "withdraw")) return;
	if (
		!withdrawing &&
		(!snapshot ||
			snapshot.currentRev !== targetJob.rev ||
			snapshot.visibility !== "public" ||
			item.visibility !== "public" ||
			item.managementState !== "normal" ||
			["withdrawing", "partial_withdrawn", "withdrawn"].includes(
				item.publishState,
			))
	)
		return;
	if (
		jobs.find((job) => job.dynamicId === item.id && !job.cancelled)?.id !==
		jobId
	)
		return;
	const now = new Date().toISOString();
	const sources =
		state === "live"
			? [
					{
						source: "cloudflare" as const,
						label: "Cloudflare",
						state: "synced" as const,
						detail: `已核验 ${targetJob.sha?.slice(0, 7) || "sha"}`,
						checkedAt: now,
					},
					{
						source: "edgeone" as const,
						label: "EdgeOne",
						state: "synced" as const,
						detail: `已核验 ${targetJob.sha?.slice(0, 7) || "sha"}`,
						checkedAt: now,
					},
				]
			: state === "partial_live"
				? [
						{
							source: "cloudflare" as const,
							label: "Cloudflare",
							state: "synced" as const,
							detail: "版本与图片一致",
							checkedAt: now,
						},
						{
							source: "edgeone" as const,
							label: "EdgeOne",
							state: "failed" as const,
							detail: "模拟核验超时",
							checkedAt: now,
						},
					]
				: state === "partial_withdrawn"
					? [
							{
								source: "cloudflare" as const,
								label: "Cloudflare",
								state: "removed" as const,
								detail: "列表已移除",
								checkedAt: now,
							},
							{
								source: "edgeone" as const,
								label: "EdgeOne",
								state: "pending" as const,
								detail: "等待重建下线",
								checkedAt: now,
							},
						]
					: state === "withdrawn"
						? [
								{
									source: "cloudflare" as const,
									label: "Cloudflare",
									state: "removed" as const,
									detail: "已下线",
									checkedAt: now,
								},
								{
									source: "edgeone" as const,
									label: "EdgeOne",
									state: "removed" as const,
									detail: "已下线",
									checkedAt: now,
								},
							]
						: state === "failed"
							? [
									{
										source: "cloudflare" as const,
										label: "Cloudflare",
										state: "failed" as const,
										detail: "构建门禁未通过",
										checkedAt: now,
									},
									{
										source: "edgeone" as const,
										label: "EdgeOne",
										state: "pending" as const,
										detail: "未执行部署",
										checkedAt: now,
									},
								]
							: targetJob.sources;

	const updatedJob: StudioPublishJob = {
		...targetJob,
		state,
		updatedAt: now,
		error:
			state === "failed"
				? "模拟远端基线检查冲突，草稿与所有附件已完整保留，可重试。"
				: undefined,
		sources,
		steps: createPublishStepsForState(
			state,
			(snapshot ?? item).media.length > 0,
		),
	};
	const updatedDynamic: StudioDynamic = {
		...item,
		publishState: state,
		editState:
			state === "live"
				? item.currentRev === targetJob.rev
					? "clean"
					: "dirty"
				: item.editState,
		pendingRev:
			state === "live" || state === "withdrawn" ? undefined : item.pendingRev,
		revisions:
			state === "live"
				? item.revisions.map((rev) =>
						rev.rev === targetJob.rev
							? { ...rev, snapshotTag: "live_verified" }
							: rev,
					)
				: item.revisions,
		lastError: state === "failed" ? updatedJob.error : undefined,
		sourceReceipts: sources,
		visibility: state === "withdrawn" ? "private" : item.visibility,
		verifiedSnapshot:
			state === "live" && snapshot
				? {
						rev: targetJob.rev,
						slug: snapshot.slug,
						publicUrl: `https://dcelysion.example/dynamic/${snapshot.slug}/`,
						publishedAt: now,
						displayTime: snapshot.displayTime,
						content: snapshot.content,
						markdown: snapshot.markdown,
						topics: [...snapshot.topics],
						location: snapshot.location,
						pinned: snapshot.pinned,
						media: snapshot.media.map((m) => ({ ...m })),
						bilibili: snapshot.bilibili ? { ...snapshot.bilibili } : null,
					}
				: state === "withdrawn"
					? null
					: item.verifiedSnapshot,
	};
	return { updatedDynamic, updatedJob };
}

export function createMockPublishJob(
	saved: StudioDynamic,
	plan: PublishPlan,
): StudioPublishJob {
	const now = new Date().toISOString();
	const sha = Array.from({ length: 40 }, (_, i) =>
		((i * 7 + Date.now()) % 16).toString(16),
	).join("");
	const job: StudioPublishJob = {
		id: `job-${Date.now().toString(36)}`,
		dynamicId: saved.id,
		title: saved.content.slice(0, 26) || saved.slug,
		kind: plan === "scheduled" ? "schedule" : "publish",
		state: "queued",
		createdAt: now,
		updatedAt: now,
		scheduledFor: plan === "scheduled" ? saved.scheduledAt : undefined,
		rev: saved.currentRev,
		snapshot: structuredClone(saved),
		sha,
		sources: [
			{
				source: "cloudflare",
				label: "Cloudflare",
				state: "pending",
				detail: "等待共享产物",
			},
			{
				source: "edgeone",
				label: "EdgeOne",
				state: "pending",
				detail: "等待共享产物",
			},
		],
		steps: createPublishStepsForState("queued", saved.media.length > 0),
	};
	return job;
}

export function createMockWithdrawalJob(
	current: StudioDynamic,
): StudioPublishJob {
	const now = new Date().toISOString();
	const job: StudioPublishJob = {
		id: "job-wd-" + crypto.randomUUID(),
		dynamicId: current.id,
		title: "撤回：" + current.slug,
		kind: "withdraw",
		state: "withdrawing",
		createdAt: now,
		updatedAt: now,
		rev:
			current.verifiedSnapshot?.rev ?? current.pendingRev ?? current.currentRev,
		sources: [
			{
				source: "cloudflare",
				label: "Cloudflare",
				state: "pending",
				detail: "等待下线核验",
			},
			{
				source: "edgeone",
				label: "EdgeOne",
				state: "pending",
				detail: "等待下线核验",
			},
		],
		steps: createPublishStepsForState("withdrawing", false),
	};
	return job;
}

export function createMockJobTimers(
	transition: (
		id: string,
		state: "deploying" | "live" | "partial_withdrawn" | "withdrawn",
	) => void,
) {
	const timers: ReturnType<typeof setTimeout>[] = [];

	return {
		publish(id: string) {
			timers.push(setTimeout(() => transition(id, "deploying"), 700));
			timers.push(setTimeout(() => transition(id, "live"), 1800));
		},
		withdraw(id: string, after: () => void) {
			timers.push(setTimeout(() => transition(id, "partial_withdrawn"), 700));
			timers.push(
				setTimeout(() => {
					transition(id, "withdrawn");
					after();
				}, 1800),
			);
		},
		watchSchedules(jobs: () => StudioPublishJob[]) {
			return setInterval(() => {
				for (const job of jobs()) {
					if (
						job.kind !== "schedule" ||
						job.cancelled ||
						job.state !== "queued" ||
						!job.scheduledFor ||
						Date.parse(job.scheduledFor) > Date.now()
					)
						continue;
					transition(job.id, "deploying");
					if (
						jobs().find((entry) => entry.id === job.id)?.state === "deploying"
					)
						timers.push(setTimeout(() => transition(job.id, "live"), 1100));
				}
			}, 1000);
		},
		stop() {
			timers.forEach(clearTimeout);
		},
	};
}
