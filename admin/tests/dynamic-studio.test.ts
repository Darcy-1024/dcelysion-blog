import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import type {
	BilibiliSnapshot,
	DynamicDocumentInput,
	StudioDynamic,
} from "../shared/dynamic-studio.js";
import {
	isLegacyMixedDynamic,
	serializeDynamicDocument,
} from "../shared/dynamic-studio.js";
import { fields, inspect, patchField } from "../shared/editor.js";
import { createApi } from "../server/api.js";
import type { BilibiliFetcher } from "../server/bilibili-fetch.js";
import { DraftError } from "../server/drafts.js";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import { listenLocal } from "./local-listener.js";
import { mediaFixture } from "./media-fixture.js";

type Fixture = Awaited<ReturnType<typeof mediaFixture>>;

const hasError = (status: number, code: string) => (error: unknown) =>
	error instanceof DraftError && error.status === status && error.code === code;

async function setup(fetcher?: BilibiliFetcher) {
	const f = await mediaFixture();
	await f.db.exec(
		await readFile(
			new URL("../server/migrations/008_dynamic_studio.sql", import.meta.url),
			"utf8",
		),
	);
	const studio = new DynamicStudioService(
		f.drafts,
		f.adapter,
		f.media,
		fetcher,
	);
	return { f, studio };
}

async function cleanup(f: Fixture) {
	await f.media.close();
	await f.jobs.close();
	await f.db.close();
}

function snapshotOf(item: Awaited<ReturnType<DynamicStudioService["get"]>>) {
	return {
		rev: item.currentRev,
		slug: item.slug,
		content: item.content,
		markdown: item.markdown,
		mode: item.mode,
		isLegacyMixed: item.isLegacyMixed,
		visibility: item.visibility,
		displayTime: item.displayTime,
		displayTimeMode: item.displayTimeMode,
		location: item.location,
		pinned: item.pinned,
		topics: item.topics,
		refs: item.refs,
		media: item.media,
		bilibili: item.bilibili,
	};
}

async function markLive(
	f: Fixture,
	studio: DynamicStudioService,
	id: string,
) {
	const snapshot = snapshotOf(await studio.get(7, id));
	await f.db.query(
		`UPDATE dc_admin.dynamic_records
		 SET publish_state='live', verified_rev=$1, verified_snapshot=$2::jsonb, edit_state='clean'
		 WHERE draft_id=$3 AND owner_id=$4`,
		[snapshot.rev, JSON.stringify(snapshot), id, 7],
	);
	return snapshot;
}

async function changeState(
	studio: DynamicStudioService,
	id: string,
	input: Record<string, unknown>,
): Promise<StudioDynamic> {
	const result = await studio.updateState(7, id, input);
	assert.ok(!("deleted" in result));
	return result as StudioDynamic;
}

test("editor 契约：topics/refs 读写清空保留注释，序列化确定，混合动态识别", () => {
	assert.ok(fields.dynamic.includes("topics"));
	assert.ok(fields.dynamic.includes("refs"));

	const source = [
		"---",
		"published: 2026-09-30 12:00:00 # 发布时间",
		'location: "广州" # 地点保留',
		"pinned: false",
		"draft: true",
		"topics: # 话题注释",
		"  - 旅行",
		"  # 条目间注释",
		"  - 摄影",
		"# 参考注释",
		'refs: ["2026-09-01-ref"]',
		"unknown:",
		"  nested: {a: 1}",
		"---",
		"正文",
	].join("\n");
	const info = inspect(source, "dynamic");
	assert.deepEqual(info.errors, []);
	assert.deepEqual(info.values.topics, ["旅行", "摄影"]);
	assert.deepEqual(info.values.refs, ["2026-09-01-ref"]);
	assert.ok(info.editable.includes("topics"));
	assert.ok(info.editable.includes("refs"));

	const keepFormat = (value: string) => {
		assert.ok(value.includes("# 发布时间"));
		assert.ok(value.includes('location: "广州" # 地点保留'));
		assert.ok(value.includes("unknown:\n  nested: {a: 1}"));
	};
	const writeTopics = patchField(source, "dynamic", "topics", [
		"美食",
		"摄影",
	]);
	assert.deepEqual(
		inspect(writeTopics, "dynamic").values.topics,
		["美食", "摄影"],
	);
	assert.ok(writeTopics.includes("# 话题注释"));
	assert.ok(writeTopics.includes("# 条目间注释"));
	keepFormat(writeTopics);
	const clearTopics = patchField(source, "dynamic", "topics", []);
	const clearedInfo = inspect(clearTopics, "dynamic");
	assert.equal(clearedInfo.values.topics, undefined);
	assert.ok(!clearTopics.includes("topics:"));
	assert.ok(clearTopics.includes("# 话题注释"));
	assert.ok(clearTopics.includes("# 条目间注释"));
	keepFormat(clearTopics);

	const writeRefs = patchField(source, "dynamic", "refs", [
		"ref-one",
		"ref-two",
	]);
	assert.deepEqual(
		inspect(writeRefs, "dynamic").values.refs,
		["ref-one", "ref-two"],
	);
	assert.ok(writeRefs.includes("# 参考注释"));
	keepFormat(writeRefs);
	const clearRefs = patchField(source, "dynamic", "refs", []);
	assert.equal(inspect(clearRefs, "dynamic").values.refs, undefined);
	assert.ok(!clearRefs.includes("refs:"));
	assert.ok(clearRefs.includes("# 参考注释"));
	keepFormat(clearRefs);

	const input: DynamicDocumentInput = {
		mode: "structured",
		content: "今天的晚霞 #随记",
		displayTime: "2026-09-30T12:00:00.000Z",
		draft: true,
		location: "广州",
		pinned: false,
		topics: ["旅行", "随记"],
		refs: ["2026-09-01-ref"],
		media: [],
		bilibili: null,
	};
	const first = serializeDynamicDocument(input);
	const second = serializeDynamicDocument(input);
	assert.equal(first, second);
	assert.equal(
		first,
		[
			"---",
			"published: 2026-09-30T12:00:00.000Z",
			"draft: true",
			"pinned: false",
			'location: "广州"',
			'topics: ["旅行","随记"]',
			'refs: ["2026-09-01-ref"]',
			"---",
			"",
			"今天的晚霞 #随记",
			"",
			"#旅行",
			"",
		].join("\n"),
	);

	assert.equal(
		isLegacyMixedDynamic("---\npublished: 2026-09-30\n---\n\n普通内容\n"),
		false,
	);
	assert.equal(
		isLegacyMixedDynamic("正文\n\n![图](https://example.invalid/a.jpg)"),
		false,
	);
	assert.equal(
		isLegacyMixedDynamic(
			"前文\n\n![图](https://example.invalid/a.jpg)\n\n后文",
		),
		true,
	);
	assert.equal(isLegacyMixedDynamic("正文\n\n<div>块</div>"), true);
	assert.equal(isLegacyMixedDynamic(":::note\n内容\n:::"), true);
	assert.equal(
		isLegacyMixedDynamic(
			'::bilibili{bvid="BV1xx411c7mD" title="一"}\n::bilibili{bvid="BV1xx411c7mD" title="二"}',
		),
		true,
	);
});

test("创建幂等/CAS 与三版本分离：live、verified 与 pending 互不覆盖", async () => {
	const { f, studio } = await setup();
	try {
		const requestId = randomUUID();
		const input = {
			requestId,
			content: "第一版动态",
			topics: ["测试"],
			refs: ["ref-one"],
		};
		const first = await studio.create(7, input);
		assert.equal(first.id, requestId);
		assert.equal(first.currentRev, 1);
		assert.equal(first.publishState, "unpublished");
		assert.equal(first.visibility, "public");
		assert.equal(first.editState, "clean");
		assert.deepEqual(first.topics, ["测试"]);
		assert.deepEqual(first.refs, ["ref-one"]);

		const replayed = await studio.create(7, input);
		assert.equal(replayed.id, first.id);
		assert.equal(replayed.currentRev, 1);
		assert.equal(replayed.content, first.content);
		await assert.rejects(
			() => studio.create(7, { ...input, content: "不同负载" }),
			hasError(409, "REQUEST_REUSE"),
		);

		await assert.rejects(
			() =>
				studio.save(7, first.id, {
					requestId: randomUUID(),
					revision: 99,
					content: "错误修订",
				}),
			hasError(409, "REVISION_CONFLICT"),
		);
		const saved = await studio.save(7, first.id, {
			requestId: randomUUID(),
			revision: 1,
			content: "第二版动态",
		});
		assert.equal(saved.currentRev, 2);
		assert.equal(saved.content, "第二版动态");
		assert.equal(saved.editState, "dirty");
		await assert.rejects(
			() =>
				studio.save(7, first.id, {
					requestId: randomUUID(),
					revision: 1,
					content: "过期修订",
				}),
			hasError(409, "REVISION_CONFLICT"),
		);

		const verified = await markLive(f, studio, first.id);
		const liveSaved = await studio.save(7, first.id, {
			requestId: randomUUID(),
			revision: 2,
			content: "上线后的新修订",
		});
		assert.equal(liveSaved.currentRev, 3);
		assert.equal(liveSaved.publishState, "live");
		assert.equal(liveSaved.editState, "dirty");
		assert.equal(liveSaved.verifiedRev, verified.rev);
		assert.deepEqual(liveSaved.verifiedSnapshot, verified);
		assert.equal(liveSaved.content, "上线后的新修订");

		const scheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
		const queued = await studio.queuePublish(7, first.id, {
			revision: 3,
			publishPlan: "scheduled",
			scheduledAt,
		});
		assert.equal(queued.publishState, "queued");
		assert.ok(queued.pendingSnapshot);
		assert.equal(queued.pendingRev, 3);
		assert.ok(queued.pendingSnapshot?.markdown.includes("draft: false"));
		const pendingSnapshot = queued.pendingSnapshot;

		const pendingSaved = await studio.save(7, first.id, {
			requestId: randomUUID(),
			revision: 3,
			content: "预约锁定后保存的新修订",
		});
		assert.equal(pendingSaved.currentRev, 4);
		assert.equal(pendingSaved.publishState, "queued");
		assert.equal(pendingSaved.pendingRev, 3);
		assert.deepEqual(pendingSaved.pendingSnapshot, pendingSnapshot);
		assert.deepEqual(pendingSaved.verifiedSnapshot, verified);
	} finally {
		await cleanup(f);
	}
});

test("历史版本恢复：生成新修订且不篡改旧修订与 verifiedSnapshot", async () => {
	const { f, studio } = await setup();
	try {
		const created = await studio.create(7, {
			requestId: randomUUID(),
			content: "版本一",
		});
		const rev2 = await studio.save(7, created.id, {
			requestId: randomUUID(),
			revision: 1,
			content: "版本二",
		});
		const rev3 = await studio.save(7, created.id, {
			requestId: randomUUID(),
			revision: rev2.currentRev,
			content: "版本三",
		});
		assert.equal(rev3.currentRev, 3);
		const verified = await markLive(f, studio, created.id);
		const before = await studio.revisions(7, created.id);
		assert.deepEqual(
			before.map((revision) => revision.rev),
			[3, 2, 1],
		);

		const restored = await studio.restoreRevision(7, created.id, {
			requestId: randomUUID(),
			revision: 3,
			targetRevision: 1,
		});
		assert.equal(restored.currentRev, 4);
		assert.equal(restored.content, "版本一");
		assert.equal(restored.editState, "dirty");
		assert.equal(restored.publishState, "live");
		assert.deepEqual(restored.verifiedSnapshot, verified);

		const after = await studio.revisions(7, created.id);
		assert.deepEqual(
			after.map((revision) => revision.rev),
			[4, 3, 2, 1],
		);
		assert.equal(after[0].summary, "恢复修订 1");
		assert.equal(after[0].snapshotTag, "restore");
		assert.equal(after[0].content, "版本一");
		for (const revision of before) {
			const unchanged = after.find((entry) => entry.rev === revision.rev);
			assert.ok(unchanged);
			assert.deepEqual(unchanged, revision);
		}
	} finally {
		await cleanup(f);
	}
});

test("可见性与管理态流转：撤回不提前私有、归档、回收站与彻底删除", async () => {
	const { f, studio } = await setup();
	try {
		const liveVisibility = await studio.create(7, {
			requestId: randomUUID(),
			content: "已上线动态",
		});
		await markLive(f, studio, liveVisibility.id);
		const withdrawing = await changeState(studio, liveVisibility.id, {
			action: "visibility",
			visibility: "private",
		});
		assert.equal(withdrawing.publishState, "withdrawing");
		assert.equal(withdrawing.visibility, "public");

		const liveWithdraw = await studio.create(7, {
			requestId: randomUUID(),
			content: "已上线撤回动态",
		});
		await markLive(f, studio, liveWithdraw.id);
		const withdrawn = await changeState(studio, liveWithdraw.id, {
			action: "withdraw",
		});
		assert.equal(withdrawn.publishState, "withdrawing");
		assert.equal(withdrawn.visibility, "public");

		const draft = await studio.create(7, {
			requestId: randomUUID(),
			content: "未发布直接私有",
		});
		const privateItem = await changeState(studio, draft.id, {
			action: "visibility",
			visibility: "private",
		});
		assert.equal(privateItem.visibility, "private");
		assert.equal(privateItem.publishState, "unpublished");

		const archived = await changeState(studio, draft.id, {
			action: "archive",
		});
		assert.equal(archived.managementState, "archived");
		const normal = await changeState(studio, draft.id, {
			action: "unarchive",
		});
		assert.equal(normal.managementState, "normal");

		const trashed = await changeState(studio, draft.id, { action: "trash" });
		assert.equal(trashed.managementState, "trash");
		assert.ok(trashed.deletedAt);
		const restored = await changeState(studio, draft.id, {
			action: "restore",
		});
		assert.equal(restored.managementState, "normal");
		assert.equal(restored.deletedAt, undefined);

		const doomed = await studio.create(7, {
			requestId: randomUUID(),
			content: "待彻底删除",
		});
		await assert.rejects(
			() =>
				studio.updateState(7, doomed.id, {
					action: "delete",
					confirm: true,
				}),
			hasError(422, "DELETE_CONFIRM_REQUIRED"),
		);
		await changeState(studio, doomed.id, { action: "trash" });
		await assert.rejects(
			() => studio.updateState(7, doomed.id, { action: "delete" }),
			hasError(422, "DELETE_CONFIRM_REQUIRED"),
		);
		const deleted = await studio.updateState(7, doomed.id, {
			action: "delete",
			confirm: true,
		});
		assert.deepEqual(deleted, { id: doomed.id, deleted: true });
		await assert.rejects(
			() => studio.get(7, doomed.id),
			hasError(404, "NOT_FOUND"),
		);
	} finally {
		await cleanup(f);
	}
});

test("定时发布：未来锁定 pending_snapshot、过去报错、撤销清除预约", async () => {
	const { f, studio } = await setup();
	try {
		const item = await studio.create(7, {
			requestId: randomUUID(),
			content: "定时发布内容",
		});
		const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		const queued = await studio.queuePublish(7, item.id, {
			revision: 1,
			publishPlan: "scheduled",
			scheduledAt: future,
		});
		assert.equal(queued.publishState, "queued");
		assert.equal(queued.publishPlan, "scheduled");
		assert.equal(queued.scheduledAt, future);
		assert.equal(queued.pendingRev, 1);
		assert.ok(queued.pendingSnapshot);
		assert.equal(queued.pendingSnapshot?.content, "定时发布内容");
		assert.ok(queued.pendingSnapshot?.markdown.includes("draft: false"));

		const cancelled = await studio.cancelSchedule(7, item.id);
		assert.equal(cancelled.publishState, "unpublished");
		assert.equal(cancelled.publishPlan, "immediate");
		assert.equal(cancelled.pendingSnapshot, null);
		assert.equal(cancelled.pendingRev, undefined);
		assert.equal(cancelled.scheduledAt, undefined);
		await assert.rejects(
			() => studio.cancelSchedule(7, item.id),
			hasError(409, "NO_SCHEDULE"),
		);

		await assert.rejects(
			() =>
				studio.queuePublish(7, item.id, {
					revision: 1,
					publishPlan: "scheduled",
					scheduledAt: new Date(Date.now() - 60_000).toISOString(),
				}),
			hasError(422, "INVALID_SCHEDULE"),
		);
	} finally {
		await cleanup(f);
	}
});

test("话题统计与 refs 搜索排除回收站", async () => {
	const { f, studio } = await setup();
	try {
		const first = await studio.create(7, {
			requestId: randomUUID(),
			content: "周末去 #广州 #摄影 alpha-ref",
			refs: ["alpha-ref"],
		});
		const second = await studio.create(7, {
			requestId: randomUUID(),
			content: "海边 #广州 #美食 alpha-ref",
		});
		const third = await studio.create(7, {
			requestId: randomUUID(),
			content: "待回收 #广州 #回收标签 beta-ref",
		});
		const matchesBefore = await studio.searchRefs(7, {
			search: "alpha-ref",
		});
		assert.deepEqual(
			new Set(matchesBefore.map((entry) => entry.id)),
			new Set([first.id, second.id]),
		);
		await studio.updateState(7, second.id, { action: "trash" });
		await studio.updateState(7, third.id, { action: "trash" });

		const topics = await studio.topics(7);
		assert.deepEqual(
			topics.find((entry) => entry.topic === "广州"),
			{ topic: "广州", count: 1 },
		);
		assert.ok(topics.some((entry) => entry.topic === "摄影"));
		assert.ok(!topics.some((entry) => entry.topic === "回收标签"));
		assert.ok(!topics.some((entry) => entry.topic === "美食"));

		const matchesAfter = await studio.searchRefs(7, {
			search: "alpha-ref",
		});
		assert.deepEqual(
			matchesAfter.map((entry) => entry.id),
			[first.id],
		);
		assert.equal(matchesAfter[0].slug, first.slug);
		assert.equal(matchesAfter[0].visibility, "public");
		const excluded = await studio.searchRefs(7, {
			search: "alpha-ref",
			excludeId: first.id,
		});
		assert.deepEqual(excluded, []);
	} finally {
		await cleanup(f);
	}
});

test("多选动态转文章草稿：私密动态必须显式确认全部 ID", async () => {
	const { f, studio } = await setup();
	try {
		const publicItem = await studio.create(7, {
			requestId: randomUUID(),
			content: "公开动态",
		});
		const privateOne = await studio.create(7, {
			requestId: randomUUID(),
			visibility: "private",
			content: "私密动态一",
		});
		const privateTwo = await studio.create(7, {
			requestId: randomUUID(),
			visibility: "private",
			content: "私密动态二",
		});
		const ids = [publicItem.id, privateOne.id, privateTwo.id];

		await assert.rejects(
			() =>
				studio.createArticleDraft(7, {
					requestId: randomUUID(),
					ids,
					title: "动态精选",
					confirmedPrivateIds: [privateOne.id, privateTwo.id],
				}),
			hasError(422, "PRIVATE_CONFIRM_REQUIRED"),
		);
		await assert.rejects(
			() =>
				studio.createArticleDraft(7, {
					requestId: randomUUID(),
					ids,
					title: "动态精选",
					includePrivate: true,
					confirmedPrivateIds: [privateOne.id],
				}),
			hasError(422, "PRIVATE_CONFIRM_REQUIRED"),
		);
		await assert.rejects(
			() =>
				studio.createArticleDraft(7, {
					requestId: randomUUID(),
					ids,
					title: "动态精选",
					includePrivate: true,
					confirmedPrivateIds: [],
				}),
			hasError(422, "PRIVATE_CONFIRM_REQUIRED"),
		);

		const created = await studio.createArticleDraft(7, {
			requestId: randomUUID(),
			ids,
			title: "动态精选",
			includePrivate: true,
			confirmedPrivateIds: [privateOne.id, privateTwo.id],
		});
		assert.equal(created.title, "动态精选");
		assert.equal(created.includesPrivate, true);
		assert.deepEqual(created.sourceIds, ids);
		assert.match(created.markdown, /sourceDynamics:/);
		for (const item of [publicItem, privateOne, privateTwo])
			assert.ok(created.markdown.includes(item.slug));
		const draft = await f.drafts.get(created.id, 7);
		assert.equal(draft.kind, "posts");
		assert.match(draft.source, /sourceDynamics:/);
	} finally {
		await cleanup(f);
	}
});

test("B 站抓取：mock 成功落盘、失败 502 与手填快照", async () => {
	const bvid = "BV1xx411c7mD";
	const failedBvid = "BV1yy411c7mE";
	const requests: URL[] = [];
	const fetcher: BilibiliFetcher = async (url) => {
		requests.push(url);
		if (url.searchParams.get("bvid") !== bvid)
			throw new Error("simulated network failure");
		return {
			url,
			status: 200,
			headers: {},
			text: JSON.stringify({
				code: 0,
				data: {
					bvid,
					title: "测试视频",
					owner: { name: "测试UP" },
					pic: "https://i0.hdslb.com/bfs/test.jpg",
					duration: 125,
					desc: "视频简介",
					stat: { view: 1234, danmaku: 56 },
				},
			}),
		};
	};
	const { f, studio } = await setup(fetcher);
	try {
		const snapshot = await studio.fetchBilibili(7, { bvid });
		assert.equal(snapshot.bvid, bvid);
		assert.equal(snapshot.title, "测试视频");
		assert.equal(snapshot.author, "测试UP");
		assert.equal(snapshot.cover, "https://i0.hdslb.com/bfs/test.jpg");
		assert.equal(snapshot.duration, "02:05");
		assert.equal(snapshot.views, "1234");
		assert.equal(snapshot.danmaku, "56");
		assert.equal(snapshot.manual, false);
		assert.equal(snapshot.fetchState, "ready");
		assert.equal(requests.length, 1);
		assert.equal(
			requests[0].href,
			`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
		);
		const stored = (
			await f.db.query<{ snapshot: BilibiliSnapshot; fetched_at: string }>(
				"SELECT snapshot,fetched_at FROM dc_admin.bilibili_snapshots WHERE owner_id=$1 AND bvid=$2",
				[7, bvid],
			)
		).rows[0];
		assert.ok(stored);
		const saved = stored.snapshot as BilibiliSnapshot;
		assert.equal(saved.bvid, bvid);
		assert.equal(saved.title, "测试视频");
		assert.equal(saved.manual, false);

		await assert.rejects(
			() => studio.fetchBilibili(7, { bvid: failedBvid }),
			hasError(502, "BILIBILI_FETCH_FAILED"),
		);
		assert.equal(requests.length, 2);
		assert.equal(
			(
				await f.db.query<{ count: number }>(
					"SELECT count(*)::int AS count FROM dc_admin.bilibili_snapshots WHERE owner_id=$1 AND bvid=$2",
					[7, failedBvid],
				)
			).rows[0].count,
			0,
		);

		const manual = await studio.saveManualBilibili(7, {
			bvid: failedBvid,
			title: "手动补全视频",
			author: "手动UP",
		});
		assert.equal(manual.bvid, failedBvid);
		assert.equal(manual.title, "手动补全视频");
		assert.equal(manual.manual, true);
		const manualRow = (
			await f.db.query<{ snapshot: BilibiliSnapshot }>(
				"SELECT snapshot FROM dc_admin.bilibili_snapshots WHERE owner_id=$1 AND bvid=$2",
				[7, failedBvid],
			)
		).rows[0];
		assert.ok(manualRow);
		const storedManual = manualRow.snapshot as BilibiliSnapshot;
		assert.equal(storedManual.title, "手动补全视频");
		assert.equal(storedManual.manual, true);
	} finally {
		await cleanup(f);
	}
});

test("HTTP API 集成：未登录 401、错误 Origin 403、登录后工作台路由 200", async () => {
	const { f, studio } = await setup();
	const api = createApi(
		f.config,
		f.auth,
		f.drafts,
		f.jobs,
		f.media,
		undefined,
		undefined,
		undefined,
		studio,
	);
	const server = createServer((req, res) => {
		void api(req, res, new URL(req.url || "/", f.config.origin)).catch(() => {
			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});
	try {
		const address = await listenLocal(server);
		const base = `http://127.0.0.1:${address.port}`;
		f.config.origin = base;
		const get = (path: string, cookie = "") =>
			fetch(base + path, { headers: cookie ? { cookie } : {} });
		const post = (
			path: string,
			payload: unknown,
			cookie = "",
			origin = f.config.origin,
		) =>
			fetch(base + path, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin,
					...(cookie ? { cookie } : {}),
				},
				body: JSON.stringify(payload),
			});

		const unauthorized = await get("/api/studio/dynamics");
		assert.equal(unauthorized.status, 401);
		assert.equal((await unauthorized.json()).error.code, "UNAUTHORIZED");

		const login = await post("/api/login", {
			identity: "preview",
			password: "preview",
		});
		assert.equal(login.status, 200);
		const cookie = login.headers.get("set-cookie")?.split(";")[0] || "";
		assert.ok(cookie.startsWith("dc_admin_local="));

		const wrongOrigin = await post(
			"/api/studio/dynamics",
			{ requestId: randomUUID(), content: "错误来源" },
			cookie,
			"https://evil.invalid",
		);
		assert.equal(wrongOrigin.status, 403);
		assert.equal((await wrongOrigin.json()).error.code, "ORIGIN");

		const list = await get("/api/studio/dynamics", cookie);
		assert.equal(list.status, 200);
		assert.equal((await list.json()).ok, true);

		const createdResponse = await post(
			"/api/studio/dynamics",
			{
				requestId: randomUUID(),
				content: "API 创建的动态 #接口",
				topics: ["接口"],
				refs: ["ref-api-search"],
			},
			cookie,
		);
		assert.equal(createdResponse.status, 200);
		const created = await createdResponse.json();
		assert.equal(created.ok, true);
		const id = created.data.id as string;

		const saveResponse = await post(
			`/api/studio/dynamics/${id}/save`,
			{
				requestId: randomUUID(),
				revision: 1,
				content: "API 更新后的动态 #接口",
			},
			cookie,
		);
		assert.equal(saveResponse.status, 200);
		assert.equal((await saveResponse.json()).data.currentRev, 2);

		const topics = await get("/api/studio/topics", cookie);
		assert.equal(topics.status, 200);
		const topicBody = await topics.json();
		assert.equal(topicBody.ok, true);
		assert.ok(topicBody.data.some((entry: { topic: string }) => entry.topic === "接口"));

		const refs = await get("/api/studio/refs?search=ref-api-search", cookie);
		assert.equal(refs.status, 200);
		const refsBody = await refs.json();
		assert.equal(refsBody.ok, true);
		assert.ok(refsBody.data.some((entry: { id: string }) => entry.id === id));

		const article = await post(
			"/api/studio/to-article",
			{
				requestId: randomUUID(),
				ids: [id],
				title: "接口精选",
			},
			cookie,
		);
		assert.equal(article.status, 200);
		const articleBody = await article.json();
		assert.equal(articleBody.ok, true);
		assert.match(articleBody.data.markdown, /sourceDynamics:/);

		const manual = await post(
			"/api/studio/bilibili/manual",
			{
				bvid: "BV1zz411c7mF",
				title: "接口手填视频",
				author: "接口UP",
			},
			cookie,
		);
		assert.equal(manual.status, 200);
		const manualBody = await manual.json();
		assert.equal(manualBody.ok, true);
		assert.equal(manualBody.data.title, "接口手填视频");

		const state = await post(
			`/api/studio/dynamics/${id}/state`,
			{ action: "archive" },
			cookie,
		);
		assert.equal(state.status, 200);
		const stateBody = await state.json();
		assert.equal(stateBody.ok, true);
		assert.equal(stateBody.data.managementState, "archived");
	} finally {
		await new Promise<void>((accept) => server.close(() => accept()));
		await cleanup(f);
	}
});
