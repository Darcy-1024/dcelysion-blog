import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import { DraftError } from "../server/drafts.js";
import { MediaService } from "../server/media.js";
import {
	buildMigrationPlan,
	collectMemosInventory,
	executeMigrationPlan,
	rollbackMigrationBatch,
	verifyMigrationLedger,
	type MemosReadClient,
	type MemosSyncState,
	type MigrationEntry,
	type MigrationLedger,
	type MigrationRecoveryReport,
	type VerifiedMigrationBaseline,
} from "../server/memos-migration.js";
import type { StudioDynamic, StudioMediaSlot } from "../shared/dynamic-studio.js";
import { mediaFixture } from "./media-fixture.js";

type Fixture = Awaited<ReturnType<typeof mediaFixture>>;

interface MockAttachmentSpec {
	name: string;
	filename: string;
	type: string;
	bytes: Buffer;
}

interface MockMemoSpec {
	name: string;
	creator: string;
	state: "NORMAL" | "ARCHIVED";
	visibility: "PUBLIC" | "PRIVATE" | "PROTECTED" | "SPACE";
	content: string;
	createTime: string;
	updateTime: string;
	parent?: string;
	pinned?: boolean;
	location?: { placeholder?: string } | null;
	relations?: { type: string; memo?: { name: string }; relatedMemo?: { name: string } }[];
	attachments?: MockAttachmentSpec[];
}

interface MemosServerState {
	creator: string;
	memos: MockMemoSpec[];
	detailOverrides: Map<string, MockMemoSpec>;
	pageSize: number;
	attachmentPageSize: number;
	profileVersion: string;
	profileCalls: number;
	onProfileCall?: (call: number, state: MemosServerState) => void;
}

function sha256(value: string | Uint8Array): string {
	return createHash("sha256").update(value).digest("hex");
}

function gitBlobHash(value: string | Uint8Array): string {
	const bytes = Buffer.from(value);
	return createHash("sha1")
		.update(`blob ${bytes.length}\0`)
		.update(bytes)
		.digest("hex");
}

async function makeAvif(
	width: number,
	height: number,
	color: { r: number; g: number; b: number },
	quality = 80,
): Promise<Buffer> {
	return sharp({
		create: { width, height, channels: 3, background: color },
	})
		.avif({ quality })
		.toBuffer();
}

function memoSpec(
	overrides: Partial<MockMemoSpec> & Pick<MockMemoSpec, "name" | "creator" | "content">,
): MockMemoSpec {
	return {
		state: "NORMAL",
		visibility: "PRIVATE",
		createTime: "2026-01-01T00:00:00.000Z",
		updateTime: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function slicePage<T>(
	items: T[],
	token: string,
	size: number,
): { page: T[]; next?: string } {
	const start = token === "" ? 0 : Number(token);
	if (!Number.isInteger(start) || start < 0) throw new Error("INVALID_PAGE_TOKEN");
	const page = items.slice(start, start + size);
	const next =
		start + size < items.length ? String(start + size) : undefined;
	return next ? { page, next } : { page };
}

function createMemosClient(state: MemosServerState): MemosReadClient {
	const base = new URL("https://memos.example");
	const attachmentWire = (attachment: MockAttachmentSpec, memoName: string) => ({
		name: attachment.name,
		filename: attachment.filename,
		type: attachment.type,
		size: attachment.bytes.byteLength,
		memo: memoName,
	});
	const memoWire = (memo: MockMemoSpec) => ({
		name: memo.name,
		creator: memo.creator,
		state: memo.state,
		visibility: memo.visibility,
		content: memo.content,
		createTime: memo.createTime,
		updateTime: memo.updateTime,
		...(memo.parent !== undefined ? { parent: memo.parent } : {}),
		...(memo.pinned !== undefined ? { pinned: memo.pinned } : {}),
		...(memo.location !== undefined ? { location: memo.location } : {}),
		...(memo.relations !== undefined ? { relations: memo.relations } : {}),
		attachments: (memo.attachments ?? []).map((attachment) =>
			attachmentWire(attachment, memo.name),
		),
	});
	const findMemo = (name: string) =>
		state.detailOverrides.get(name) ?? state.memos.find((memo) => memo.name === name);
	const notFound = () => Object.assign(new Error("NOT_FOUND"), { status: 404 });
	return {
		base,
		async json(path: string): Promise<unknown> {
			const url = new URL(path, base);
			const pathname = url.pathname;
			if (pathname === "/api/v1/instance/profile") {
				state.profileCalls++;
				state.onProfileCall?.(state.profileCalls, state);
				return { version: state.profileVersion };
			}
			if (pathname === "/api/v1/auth/me") {
				return { user: { name: state.creator } };
			}
			if (pathname === "/api/v1/memos") {
				const memoState = url.searchParams.get("state") ?? "NORMAL";
				const items = state.memos
					.filter((memo) => memo.state === memoState)
					.sort((a, b) => a.name.localeCompare(b.name));
				const { page, next } = slicePage(
					items,
					url.searchParams.get("pageToken") ?? "",
					state.pageSize,
				);
				return {
					memos: page.map(memoWire),
					...(next ? { nextPageToken: next } : {}),
				};
			}
			const attachmentsMatch =
				/^\/api\/v1\/(memos\/[A-Za-z0-9_-]+)\/attachments$/u.exec(pathname);
			if (attachmentsMatch) {
				const name = attachmentsMatch[1];
				const memo = findMemo(name);
				if (!memo) throw notFound();
				const { page, next } = slicePage(
					memo.attachments ?? [],
					url.searchParams.get("pageToken") ?? "",
					state.attachmentPageSize,
				);
				return {
					attachments: page.map((attachment) => attachmentWire(attachment, name)),
					...(next ? { nextPageToken: next } : {}),
				};
			}
			const detailMatch = /^\/api\/v1\/(memos\/[A-Za-z0-9_-]+)$/u.exec(pathname);
			if (detailMatch) {
				const memo = findMemo(detailMatch[1]);
				if (!memo) throw notFound();
				return memoWire(memo);
			}
			throw notFound();
		},
		async bytes(path: string, limit?: number): Promise<Uint8Array> {
			const url = new URL(path, base);
			const match = /^\/file\/(attachments\/[A-Za-z0-9_-]+)$/u.exec(url.pathname);
			if (!match) throw notFound();
			const name = match[1];
			for (const memo of [...state.memos, ...state.detailOverrides.values()]) {
				const attachment = memo.attachments?.find((item) => item.name === name);
				if (!attachment) continue;
				if (limit !== undefined && attachment.bytes.byteLength > limit)
					throw new Error("ATTACHMENT_TOO_LARGE");
				return attachment.bytes;
			}
			throw notFound();
		},
	};
}

function mockMemos(
	creator: string,
	memos: MockMemoSpec[],
	options: {
		pageSize?: number;
		attachmentPageSize?: number;
		profileVersion?: string;
		detailOverrides?: Map<string, MockMemoSpec>;
		onProfileCall?: (call: number, state: MemosServerState) => void;
	} = {},
) {
	const state: MemosServerState = {
		creator,
		memos,
		detailOverrides: options.detailOverrides ?? new Map(),
		pageSize: options.pageSize ?? 100,
		attachmentPageSize: options.attachmentPageSize ?? 100,
		profileVersion: options.profileVersion ?? "0.31.0",
		profileCalls: 0,
		onProfileCall: options.onProfileCall,
	};
	return { state, client: createMemosClient(state) };
}

function baselineFor(
	markdown: string,
	commit = "b".repeat(40),
): VerifiedMigrationBaseline {
	const checkedAt = "2026-02-01T00:00:00.000Z";
	return {
		commit,
		blob: gitBlobHash(markdown),
		sourceHash: sha256(markdown),
		receipts: [
			{
				source: "cloudflare",
				label: "Cloudflare",
				state: "synced",
				sha: commit,
				checkedAt,
				detail: "verified",
			},
			{
				source: "edgeone",
				label: "EdgeOne",
				state: "synced",
				sha: commit,
				checkedAt,
				detail: "verified",
			},
		],
	};
}

function dynamicDir(f: Fixture): string {
	return join(f.root, "src", "content", "dynamic");
}

async function setup(): Promise<Fixture> {
	const f = await mediaFixture();
	for (const name of [
		"008_dynamic_studio.sql",
		"009_dynamic_studio_phase3.sql",
	]) {
		await f.db.exec(
			await readFile(
				new URL(`../server/migrations/${name}`, import.meta.url),
				"utf8",
			),
		);
	}
	return f;
}

async function cleanup(f: Fixture) {
	await f.media.close();
	await f.jobs.close();
	await f.db.close();
}

interface TakeoverFixture {
	memoName: string;
	slug: string;
	path: string;
	firstPublished: string;
	published: string;
	markdown: string;
	memo: MockMemoSpec;
	images: Array<{
		attachmentId: string;
		path: string;
		bytes: Buffer;
		alt: string;
	}>;
	state: MemosSyncState;
	baseline: VerifiedMigrationBaseline;
}

async function prepareTakeover(
	f: Fixture,
	options: {
		creator: string;
		id: string;
		slug?: string;
		firstPublished?: string;
		imageCount?: number;
		colorOffset?: number;
	},
): Promise<TakeoverFixture> {
	const memoName = `memos/${options.id}`;
	const slug = options.slug ?? `memo-${options.id}`;
	const path = `${slug}.md`;
	const firstPublished =
		options.firstPublished ?? "2026-01-02T03:04:05.123Z";
	const published = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(firstPublished)
		? firstPublished
		: `${firstPublished.replace(" ", "T")}Z`;
	const directory = dynamicDir(f);
	await mkdir(join(directory, "images"), { recursive: true });
	const imageCount = options.imageCount ?? 1;
	const images: TakeoverFixture["images"] = [];
	const attachments: MockAttachmentSpec[] = [];
	const attachmentMap: Record<
		string,
		{ path: string; sha256: string; originalSha256: string }
	> = {};
	const imageLines: string[] = [];
	for (let index = 0; index < imageCount; index++) {
		const attachmentId = `${options.id}-att${index + 1}`;
		const color = {
			r: (40 + (options.colorOffset ?? 0) + index * 17) % 240,
			g: (80 + index * 41) % 240,
			b: (160 - index * 23 + (options.colorOffset ?? 0)) % 240,
		};
		const exported = await makeAvif(8 + index, 8, color, 45);
		const original = await makeAvif(16 + index, 32, color, 85);
		const imagePath = `images/memos-image-${options.id}-${index + 1}.avif`;
		const alt = `图${index + 1}`;
		await writeFile(join(directory, imagePath), exported);
		images.push({ attachmentId, path: imagePath, bytes: exported, alt });
		imageLines.push(`![${alt}](./${imagePath})`);
		attachments.push({
			name: `attachments/${attachmentId}`,
			filename: `${attachmentId}.avif`,
			type: "image/avif",
			bytes: original,
		});
		attachmentMap[attachmentId] = {
			path: imagePath,
			sha256: sha256(exported),
			originalSha256: sha256(original),
		};
	}
	const markdown = `---\npublished: ${published}\nslug: ${slug}\n---\n\n${[
		`公开迁移正文 ${options.id} #迁移`,
		...imageLines,
	].join("\n\n")}\n`;
	await writeFile(join(directory, path), markdown);
	const memoContent = `${[
		`公开备忘 ${options.id}`,
		...images.map(
			(image) =>
				`![${image.alt}](/file/attachments/${image.attachmentId})`,
		),
	].join("\n\n")}\n`;
	const memo = memoSpec({
		name: memoName,
		creator: options.creator,
		state: "NORMAL",
		visibility: "PUBLIC",
		content: memoContent,
		createTime: published,
		updateTime: published,
		attachments,
	});
	const files: Record<string, string> = { [path]: sha256(markdown) };
	for (const image of images) files[image.path] = sha256(image.bytes);
	const state: MemosSyncState = {
		entries: {
			[memoName]: {
				active: true,
				path,
				slug,
				firstPublished,
				...(attachments.length ? { attachments: attachmentMap } : {}),
			},
		},
		files,
	};
	return {
		memoName,
		slug,
		path,
		firstPublished,
		published,
		markdown,
		memo,
		images,
		state,
		baseline: baselineFor(markdown),
	};
}

function isoOf(value: unknown): string {
	return new Date(value as string | number | Date).toISOString();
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

test("inventory collection paginates NORMAL/ARCHIVED, verifies attachments and rejects drift", async () => {
	const creator = "users/tester";
	const firstImage = await makeAvif(8, 8, { r: 10, g: 20, b: 30 }, 60);
	const secondImage = await makeAvif(8, 8, { r: 40, g: 50, b: 60 }, 60);
	const archivedImage = await makeAvif(8, 8, { r: 70, g: 80, b: 90 }, 60);
	const attachment = (id: string, bytes: Buffer): MockAttachmentSpec => ({
		name: `attachments/${id}`,
		filename: `${id}.avif`,
		type: "image/avif",
		bytes,
	});
	const memos: MockMemoSpec[] = [
		memoSpec({
			name: "memos/alpha",
			creator,
			state: "NORMAL",
			visibility: "PUBLIC",
			content: "alpha content",
			createTime: "2026-01-01T00:00:00.000Z",
			updateTime: "2026-01-02T00:00:00.000Z",
			attachments: [
				attachment("att-a", firstImage),
				attachment("att-b", secondImage),
			],
		}),
		memoSpec({
			name: "memos/beta",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "beta content",
			createTime: "2026-01-03T00:00:00.000Z",
			updateTime: "2026-01-03T00:00:00.000Z",
		}),
		memoSpec({
			name: "memos/gamma",
			creator,
			state: "ARCHIVED",
			visibility: "PRIVATE",
			content: "gamma content",
			createTime: "2026-01-04T00:00:00.000Z",
			updateTime: "2026-01-04T00:00:00.000Z",
			attachments: [attachment("att-c", archivedImage)],
		}),
	];
	const { state, client } = mockMemos(creator, memos, {
		pageSize: 1,
		attachmentPageSize: 1,
	});
	state.profileVersion = "0.30.0";
	await assert.rejects(
		() => collectMemosInventory({ creator, client }),
		(error: unknown) =>
			error instanceof Error && error.message === "MEMOS_VERSION_MISMATCH",
	);
	state.profileVersion = "0.31.0";
	const inventory = await collectMemosInventory({
		creator,
		client,
		knownMemoNames: ["memos/deleted"],
	});
	assert.equal(inventory.version, "0.31.0");
	assert.equal(inventory.creator, creator);
	assert.equal(inventory.origin, "https://memos.example");
	assert.deepEqual(Object.keys(inventory.records), [
		"memos/alpha",
		"memos/beta",
		"memos/deleted",
		"memos/gamma",
	]);
	assert.equal(inventory.records["memos/deleted"], null);
	assert.equal(inventory.records["memos/alpha"]?.attachments?.length, 2);
	assert.equal(
		inventory.records["memos/alpha"]?.attachments?.[0]?.sha256,
		sha256(firstImage),
	);
	assert.equal(inventory.records["memos/alpha"]?.attachments?.[0]?.pages, 1);
	assert.equal(
		inventory.records["memos/alpha"]?.attachments?.[1]?.sha256,
		sha256(secondImage),
	);
	assert.equal(inventory.records["memos/beta"]?.attachments?.length, 0);
	assert.equal(inventory.records["memos/gamma"]?.state, "ARCHIVED");
	assert.equal(
		inventory.records["memos/gamma"]?.attachments?.[0]?.sha256,
		sha256(archivedImage),
	);
	assert.match(inventory.sha256, /^[a-f0-9]{64}$/);

	const drifted = mockMemos(creator, memos, {
		pageSize: 1,
		attachmentPageSize: 1,
		onProfileCall: (call, server) => {
			if (call !== 3) return;
			const alpha = server.memos.find((memo) => memo.name === "memos/alpha");
			assert.ok(alpha);
			alpha.content = "alpha changed";
			alpha.updateTime = "2026-01-05T00:00:00.000Z";
		},
	});
	await assert.rejects(
		() => collectMemosInventory({ creator, client: drifted.client }),
		(error: unknown) =>
			error instanceof Error && error.message === "MEMOS_INVENTORY_CHANGED",
	);

	const overridden = mockMemos(creator, memos);
	overridden.state.detailOverrides.set("memos/alpha", {
		...memos[0],
		content: "detail differs from list",
	});
	await assert.rejects(
		() => collectMemosInventory({ creator, client: overridden.client }),
		(error: unknown) =>
			error instanceof Error && error.message === "MEMOS_LIST_DETAIL_MISMATCH",
	);
});

test("takeover_public preserves identity, UTC ms time and media order; baseline gate and replay", async () => {
	const f = await setup();
	try {
		const creator = "users/migrator";
		const built = await prepareTakeover(f, {
			creator,
			id: "pubone",
			slug: "memo-public-one",
			firstPublished: "2026-01-02 03:04:05.123",
			imageCount: 2,
			colorOffset: 15,
		});
		const { client } = mockMemos(creator, [built.memo]);
		const inventory = await collectMemosInventory({ creator, client });

		const noBaseline = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state: built.state,
		});
		const pendingEntry = noBaseline.entries.find(
			(entry) => entry.memoName === built.memoName,
		);
		assert.ok(pendingEntry);
		assert.equal(pendingEntry.disposition, "takeover_public");
		assert.equal(pendingEntry.publishState, "pending_verify");
		assert.equal(pendingEntry.baseline, undefined);
		assert.equal(pendingEntry.path, built.path);
		assert.equal(pendingEntry.slug, built.slug);
		assert.equal(pendingEntry.sourceId, built.path);
		await assert.rejects(
			() =>
				executeMigrationPlan(noBaseline, {
					db: f.adapter,
					ownerId: 7,
					contentRoot: f.root,
				}),
			(error: unknown) =>
				error instanceof Error &&
				error.message === "PUBLIC_BASELINE_VERIFICATION_REQUIRED",
		);

		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state: built.state,
			verifiedBaselines: { [built.memoName]: built.baseline },
		});
		assert.deepEqual(plan.issues, []);
		const entry = plan.entries.find(
			(candidate) => candidate.memoName === built.memoName,
		);
		assert.ok(entry);
		assert.equal(entry.disposition, "takeover_public");
		assert.equal(entry.publishState, "live");
		assert.equal(entry.path, built.path);
		assert.equal(entry.slug, built.slug);
		assert.equal(entry.firstPublished, "2026-01-02T03:04:05.123Z");
		assert.equal(entry.sourceId, built.path);
		assert.equal(entry.managementState, "normal");
		assert.deepEqual(entry.attachments, []);
		const snapshot = entry.snapshot;
		assert.ok(snapshot);
		assert.equal(snapshot.displayTime, "2026-01-02T03:04:05.123Z");
		assert.equal(snapshot.visibility, "public");
		assert.equal(snapshot.mode, "markdown");
		assert.equal(snapshot.slug, built.slug);
		assert.equal(snapshot.markdown, built.markdown);
		assert.equal(snapshot.media.length, 2);
		for (const [index, image] of built.images.entries()) {
			const mediaSlot: StudioMediaSlot = snapshot.media[index]!;
			assert.equal(mediaSlot.slotId, `historical-${index + 1}`);
			assert.equal(mediaSlot.mediaId, null);
			assert.equal(mediaSlot.isHistoricalLocal, true);
			assert.equal(mediaSlot.url, `./${image.path}`);
			assert.equal(mediaSlot.alt, image.alt);
			assert.equal(mediaSlot.digest, sha256(image.bytes));
			assert.equal(mediaSlot.uploadState, "uploaded");
		}

		let persisted: MigrationLedger | null = null;
		const result = await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
			persistLedger: async (ledger) => {
				persisted = ledger;
			},
		});
		assert.ok(persisted);
		assert.deepEqual(result.inserted, [entry.draftId]);
		assert.deepEqual(result.skipped, []);

		const draftRow = (
			await f.db.query<Record<string, unknown>>(
				"SELECT * FROM dc_admin.drafts WHERE id=$1",
				[entry.draftId],
			)
		).rows[0];
		assert.ok(draftRow);
		assert.equal(draftRow.path, built.path);
		assert.equal(draftRow.content_id, built.slug);
		assert.equal(draftRow.source_id, built.path);
		assert.equal(draftRow.revision, 1);
		assert.equal(draftRow.source, built.markdown);
		assert.equal(draftRow.base_commit, built.baseline.commit);
		assert.equal(draftRow.base_blob, built.baseline.blob);
		assert.equal(draftRow.base_hash, built.baseline.sourceHash);
		assert.equal(draftRow.base_source, built.markdown);

		const record = (
			await f.db.query<Record<string, unknown>>(
				"SELECT * FROM dc_admin.dynamic_records WHERE draft_id=$1",
				[entry.draftId],
			)
		).rows[0];
		assert.ok(record);
		assert.equal(record.slug, built.slug);
		assert.equal(record.visibility, "public");
		assert.equal(record.management_state, "normal");
		assert.equal(record.publish_state, "live");
		assert.equal(record.edit_state, "clean");
		assert.equal(record.verified_rev, 1);
		assert.equal(isoOf(record.display_time), "2026-01-02T03:04:05.123Z");
		assert.equal(
			(record.verified_snapshot as { slug?: string }).slug,
			built.slug,
		);
		assert.equal(
			(record.verified_snapshot as { markdown?: string }).markdown,
			built.markdown,
		);
		assert.equal((record.source_receipts as unknown[]).length, 2);

		const revision = (
			await f.db.query<Record<string, unknown>>(
				"SELECT * FROM dc_admin.dynamic_revision_meta WHERE draft_id=$1",
				[entry.draftId],
			)
		).rows[0];
		assert.ok(revision);
		assert.equal(revision.revision, 1);
		assert.equal(revision.snapshot_tag, "live_verified");
		const snapshotMedia = (
			revision.record_snapshot as {
				media: Array<{ url?: string; isHistoricalLocal?: boolean }>;
			}
		).media;
		assert.deepEqual(
			snapshotMedia.map((slot) => slot.url),
			built.images.map((image) => `./${image.path}`),
		);
		assert.ok(snapshotMedia.every((slot) => slot.isHistoricalLocal === true));

		const replay = await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
			ledger: result.ledger,
		});
		assert.deepEqual(replay.inserted, []);
		assert.deepEqual(replay.skipped, [entry.draftId]);
		assert.equal(replay.ledger.sha256, result.ledger.sha256);
		const counts = (
			await f.db.query<{ drafts: number; records: number; revisions: number }>(
				`SELECT
				 (SELECT count(*)::int FROM dc_admin.drafts WHERE kind='dynamic' AND (path=$1 OR content_id=$2)) AS drafts,
				 (SELECT count(*)::int FROM dc_admin.dynamic_records WHERE slug=$2) AS records,
				 (SELECT count(*)::int FROM dc_admin.dynamic_revision_meta WHERE draft_id=$3) AS revisions`,
				[built.path, built.slug, entry.draftId],
			)
		).rows[0];
		assert.deepEqual(counts, { drafts: 1, records: 1, revisions: 1 });
	} finally {
		await cleanup(f);
	}
});

test("post-takeover lifecycle: tamper conflict, save, restore, withdraw, edit and republish", async () => {
	const f = await setup();
	try {
		const creator = "users/migrator";
		const built = await prepareTakeover(f, {
			creator,
			id: "life",
			slug: "memo-lifecycle",
			firstPublished: "2026-02-03T04:05:06.789Z",
			imageCount: 2,
			colorOffset: 35,
		});
		const { client } = mockMemos(creator, [built.memo]);
		const inventory = await collectMemosInventory({ creator, client });
		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state: built.state,
			verifiedBaselines: { [built.memoName]: built.baseline },
		});
		const entry = plan.entries.find(
			(candidate) => candidate.memoName === built.memoName,
		);
		assert.ok(entry);
		await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
		});
		const studio = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const live = await studio.get(7, entry.draftId!);
		assert.equal(live.publishState, "live");
		assert.equal(live.visibility, "public");
		assert.equal(live.currentRev, 1);
		assert.equal(live.verifiedSnapshot?.markdown, built.markdown);

		const markdownPath = join(dynamicDir(f), built.path);
		const originalFile = await readFile(markdownPath);
		const editedMarkdown = built.markdown.replace(
			`公开迁移正文 life`,
			"托管后编辑正文",
		);
		await writeFile(markdownPath, `${built.markdown}\n外部篡改\n`);
		await assert.rejects(
			() =>
				studio.save(7, entry.draftId!, {
					requestId: randomUUID(),
					revision: 1,
					markdown: editedMarkdown,
					displayTime: "2026-02-03T04:05:06.789Z",
				}),
			(error: unknown) =>
				error instanceof DraftError &&
				error.status === 409 &&
				error.code === "SOURCE_CONFLICT",
		);
		await writeFile(markdownPath, originalFile);

		const saved = await studio.save(7, entry.draftId!, {
			requestId: randomUUID(),
			revision: 1,
			markdown: editedMarkdown,
			displayTime: "2026-02-03T04:05:06.789Z",
		});
		assert.equal(saved.currentRev, 2);
		assert.match(saved.content, /托管后编辑正文/u);
		assert.equal(saved.publishState, "live");
		assert.equal(saved.editState, "dirty");
		assert.equal(saved.verifiedSnapshot?.markdown, built.markdown);

		const restored = await studio.restoreRevision(7, entry.draftId!, {
			requestId: randomUUID(),
			revision: 2,
			targetRevision: 1,
		});
		assert.equal(restored.currentRev, 3);
		assert.equal(restored.content, live.content);
		assert.equal(restored.publishState, "live");
		assert.equal(restored.verifiedSnapshot?.markdown, built.markdown);
		const revisionsAfterRestore = await studio.revisions(7, entry.draftId!);
		assert.deepEqual(
			revisionsAfterRestore.map((revision) => revision.rev),
			[3, 2, 1],
		);

		const withdrawing = await changeState(studio, entry.draftId!, {
			action: "withdraw",
		});
		assert.equal(withdrawing.publishState, "withdrawing");

		const removedReceipts = [
			{
				source: "cloudflare",
				label: "Cloudflare",
				state: "removed",
				detail: "已下线",
				checkedAt: "2026-02-04T00:00:00.000Z",
			},
			{
				source: "edgeone",
				label: "EdgeOne",
				state: "removed",
				detail: "已下线",
				checkedAt: "2026-02-04T00:00:00.000Z",
			},
		];
		await f.db.query(
			`UPDATE dc_admin.dynamic_records
			 SET publish_state='withdrawn', visibility='private', pending_snapshot=NULL,
			     pending_rev=NULL, scheduled_at=NULL, source_receipts=$2::jsonb, updated_at=now()
			 WHERE draft_id=$1`,
			[entry.draftId, JSON.stringify(removedReceipts)],
		);
		await unlink(markdownPath);
		const withdrawn = await studio.get(7, entry.draftId!);
		assert.equal(withdrawn.publishState, "withdrawn");
		assert.equal(withdrawn.visibility, "private");

		const afterWithdrawMarkdown = built.markdown.replace(
			`公开迁移正文 life`,
			"撤回后继续编辑",
		);
		const savedAfterWithdraw = await studio.save(7, entry.draftId!, {
			requestId: randomUUID(),
			revision: 3,
			markdown: afterWithdrawMarkdown,
			displayTime: "2026-02-03T04:05:06.789Z",
		});
		assert.equal(savedAfterWithdraw.currentRev, 4);
		assert.match(savedAfterWithdraw.content, /撤回后继续编辑/u);
		assert.equal(savedAfterWithdraw.publishState, "withdrawn");

		const madePublic = await changeState(studio, entry.draftId!, {
			action: "visibility",
			visibility: "public",
			confirm: true,
		});
		assert.equal(madePublic.visibility, "public");
		assert.equal(madePublic.publishState, "withdrawn");
		const queued = await studio.queuePublish(7, entry.draftId!, {
			revision: 4,
			publishPlan: "immediate",
		});
		assert.equal(queued.publishState, "queued");
		assert.equal(queued.pendingRev, 4);
		const pendingSnapshot = queued.pendingSnapshot;
		assert.ok(pendingSnapshot);
		assert.equal(pendingSnapshot.slug, built.slug);
		assert.match(pendingSnapshot.markdown, /draft: false/u);
	} finally {
		await cleanup(f);
	}
});

test("excludedMemoNames excludes exact ZZZ manual memo without duplicates and rejects managed overlap", async () => {
	const f = await setup();
	try {
		const studio = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const manual = await studio.create(7, {
			requestId: randomUUID(),
			path: "zzz-manual.md",
			slug: "zzz-manual",
			content: "ZZZ 手动动态",
		});
		const creator = "users/migrator";
		const zzz = memoSpec({
			name: "memos/zzzmanual",
			creator,
			state: "NORMAL",
			visibility: "PUBLIC",
			content: "ZZZ 手动动态来源备忘",
			createTime: "2026-01-01T00:00:00.000Z",
			updateTime: "2026-01-01T00:00:00.000Z",
		});
		const privateOk = memoSpec({
			name: "memos/privateok",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "可导入私密",
			createTime: "2026-01-02T00:00:00.000Z",
			updateTime: "2026-01-02T00:00:00.000Z",
		});
		const { client } = mockMemos(creator, [zzz, privateOk]);
		const inventory = await collectMemosInventory({ creator, client });
		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			excludedMemoNames: ["memos/zzzmanual"],
		});
		const excluded = plan.entries.find(
			(entry) => entry.memoName === "memos/zzzmanual",
		);
		assert.deepEqual(excluded, {
			memoName: "memos/zzzmanual",
			disposition: "excluded_manual",
		});
		const imported = plan.entries.find(
			(entry) => entry.memoName === "memos/privateok",
		);
		assert.ok(imported);
		assert.equal(imported.disposition, "import_private");
		assert.equal(
			plan.entries.filter((entry) => entry.disposition === "excluded_manual")
				.length,
			1,
		);

		const near = memoSpec({
			name: "memos/zzzmanual2",
			creator,
			state: "NORMAL",
			visibility: "PUBLIC",
			content: "相近但未被排除的公开备忘",
			createTime: "2026-01-03T00:00:00.000Z",
			updateTime: "2026-01-03T00:00:00.000Z",
		});
		const nearInventory = await collectMemosInventory({
			creator,
			client: mockMemos(creator, [zzz, near]).client,
		});
		const nearPlan = await buildMigrationPlan({
			inventory: nearInventory,
			contentRoot: f.root,
			excludedMemoNames: ["memos/zzzmanual"],
		});
		assert.equal(
			nearPlan.entries.find((entry) => entry.memoName === "memos/zzzmanual")
				?.disposition,
			"excluded_manual",
		);
		const nearEntry = nearPlan.entries.find(
			(entry) => entry.memoName === "memos/zzzmanual2",
		);
		assert.equal(nearEntry?.disposition, "quarantine_review");
		assert.equal(nearEntry?.reason, "PUBLIC_MEMO_MAPPING_MISMATCH");

		const result = await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
		});
		assert.deepEqual(result.inserted, [imported.draftId]);
		const zzzRows = await f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.drafts WHERE path=$1 OR content_id=$2 OR source_id=$3",
			["zzz-manual.md", "zzz-manual", "zzz-manual.md"],
		);
		assert.equal(zzzRows.rows.length, 1);
		assert.equal(zzzRows.rows[0].id, manual.id);
		const zzzRecords = await f.db.query<{ count: number }>(
			"SELECT count(*)::int AS count FROM dc_admin.dynamic_records WHERE slug=$1",
			["zzz-manual"],
		);
		assert.equal(zzzRecords.rows[0].count, 1);
		const totalDrafts = await f.db.query<{ count: number }>(
			"SELECT count(*)::int AS count FROM dc_admin.drafts WHERE kind='dynamic'",
		);
		assert.equal(totalDrafts.rows[0].count, 2);

		const overlapState: MemosSyncState = {
			entries: {
				"memos/zzzmanual": {
					active: false,
					path: "zzz-manual.md",
					slug: "zzz-manual",
					firstPublished: "2026-01-01T00:00:00.000Z",
				},
			},
			files: {},
		};
		await assert.rejects(
			() =>
				buildMigrationPlan({
					inventory,
					contentRoot: f.root,
					state: overlapState,
					excludedMemoNames: ["memos/zzzmanual"],
				}),
			(error: unknown) =>
				error instanceof Error && error.message === "EXCLUDED_MANAGED_MEMO",
		);
	} finally {
		await cleanup(f);
	}
});

test("private, archived and withdrawn memos import privately with media refs and zero jobs", async () => {
	const f = await setup();
	const offlineMedia = new MediaService(f.mediaConfig, null, "", f.adapter);
	try {
		const creator = "users/migrator";
		const privateOne = await makeAvif(8, 8, { r: 200, g: 10, b: 10 }, 55);
		const privateTwo = await makeAvif(8, 8, { r: 10, g: 200, b: 10 }, 55);
		const archivedOne = await makeAvif(8, 8, { r: 10, g: 10, b: 200 }, 55);
		const attachmentBytes = new Map<string, Buffer>([
			["attachments/attpriv1", privateOne],
			["attachments/attpriv2", privateTwo],
			["attachments/attarch1", archivedOne],
		]);
		const privateMemo = memoSpec({
			name: "memos/private1",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content:
				"私密正文\n\n![第一张](/file/attachments/attpriv1)\n\n![第二张](/file/attachments/attpriv2)\n",
			createTime: "2026-03-01T08:00:00.000Z",
			updateTime: "2026-03-01T09:00:00.000Z",
			attachments: [
				{
					name: "attachments/attpriv1",
					filename: "priv1.avif",
					type: "image/avif",
					bytes: privateOne,
				},
				{
					name: "attachments/attpriv2",
					filename: "priv2.avif",
					type: "image/avif",
					bytes: privateTwo,
				},
			],
		});
		const archivedMemo = memoSpec({
			name: "memos/archived1",
			creator,
			state: "ARCHIVED",
			visibility: "PRIVATE",
			content: "归档正文\n\n![归档图](/file/attachments/attarch1)\n",
			createTime: "2026-03-02T08:00:00.000Z",
			updateTime: "2026-03-02T09:00:00.000Z",
			pinned: true,
			location: { placeholder: "广州" },
			attachments: [
				{
					name: "attachments/attarch1",
					filename: "arch1.avif",
					type: "image/avif",
					bytes: archivedOne,
				},
			],
		});
		const withdrawnMemo = memoSpec({
			name: "memos/withdrawn1",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "撤回正文",
			createTime: "2026-03-03T08:00:00.000Z",
			updateTime: "2026-03-03T09:00:00.000Z",
		});
		const state: MemosSyncState = {
			entries: {
				"memos/withdrawn1": {
					active: false,
					path: "withdrawn-one.md",
					slug: "withdrawn-one",
					firstPublished: "2026-03-04T10:20:30.456Z",
				},
			},
			files: {},
		};
		const { client } = mockMemos(creator, [
			privateMemo,
			archivedMemo,
			withdrawnMemo,
		]);
		const inventory = await collectMemosInventory({ creator, client });
		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state,
		});
		assert.deepEqual(plan.issues, []);
		assert.equal(
			plan.entries.filter((entry) => entry.disposition === "quarantine_review")
				.length,
			0,
		);
		const byName = new Map(plan.entries.map((entry) => [entry.memoName, entry]));
		const privateEntry = byName.get("memos/private1");
		const archivedEntry = byName.get("memos/archived1");
		const withdrawnEntry = byName.get("memos/withdrawn1");
		assert.ok(privateEntry);
		assert.ok(archivedEntry);
		assert.ok(withdrawnEntry);
		assert.equal(privateEntry.disposition, "import_private");
		assert.equal(privateEntry.managementState, "normal");
		assert.equal(privateEntry.publishState, "unpublished");
		assert.equal(privateEntry.sourceId, null);
		assert.equal(privateEntry.snapshot?.visibility, "private");
		assert.match(privateEntry.snapshot?.markdown ?? "", /draft: true/u);
		assert.equal(privateEntry.attachments?.length, 2);
		assert.equal(privateEntry.attachments?.[0]?.sha256, sha256(privateOne));
		assert.equal(privateEntry.attachments?.[1]?.sha256, sha256(privateTwo));
		assert.deepEqual(
			privateEntry.snapshot?.media.map((slot) => slot.alt),
			["第一张", "第二张"],
		);
		assert.deepEqual(
			privateEntry.snapshot?.media.map((slot) => slot.mediaId),
			privateEntry.attachments?.map((attachment) => attachment.mediaId),
		);
		assert.equal(archivedEntry.disposition, "import_archived");
		assert.equal(archivedEntry.managementState, "archived");
		assert.equal(archivedEntry.publishState, "unpublished");
		assert.equal(archivedEntry.sourceId, null);
		assert.equal(archivedEntry.snapshot?.visibility, "private");
		assert.match(archivedEntry.snapshot?.markdown ?? "", /draft: true/u);
		assert.equal(archivedEntry.snapshot?.pinned, true);
		assert.equal(archivedEntry.snapshot?.location, "广州");
		assert.equal(archivedEntry.attachments?.length, 1);
		assert.equal(withdrawnEntry.disposition, "import_withdrawn");
		assert.equal(withdrawnEntry.managementState, "normal");
		assert.equal(withdrawnEntry.publishState, "withdrawn");
		assert.equal(withdrawnEntry.sourceId, null);
		assert.equal(withdrawnEntry.firstPublished, "2026-03-04T10:20:30.456Z");
		assert.equal(withdrawnEntry.snapshot?.visibility, "private");
		assert.match(withdrawnEntry.snapshot?.markdown ?? "", /draft: true/u);
		assert.deepEqual(plan.absentPaths, ["withdrawn-one.md"]);

		let persisted: MigrationLedger | null = null;
		const result = await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
			media: offlineMedia,
			fetchAttachment: async (attachment) => {
				const bytes = attachmentBytes.get(attachment.name);
				if (!bytes) throw new Error("MISSING_ATTACHMENT");
				return bytes;
			},
			persistLedger: async (ledger) => {
				persisted = ledger;
			},
		});
		assert.ok(persisted);
		assert.equal(result.inserted.length, 3);
		assert.equal(result.skipped.length, 0);
		assert.equal(offlineMedia.info().syncConfigured, false);

		const rows = await f.db.query<Record<string, unknown>>(
			`SELECT r.*, d.source AS draft_source, d.source_id AS draft_source_id,
			        d.path AS draft_path
			 FROM dc_admin.dynamic_records r
			 JOIN dc_admin.drafts d ON d.id=r.draft_id`,
		);
		const byDraft = new Map(
			rows.rows.map((row) => [String(row.draft_id), row]),
		);
		const expectations: Array<[MigrationEntry, string, string]> = [
			[privateEntry, "normal", "unpublished"],
			[archivedEntry, "archived", "unpublished"],
			[withdrawnEntry, "normal", "withdrawn"],
		];
		for (const [entry, management, publish] of expectations) {
			const row = byDraft.get(entry.draftId!);
			assert.ok(row);
			assert.equal(row.visibility, "private");
			assert.equal(row.management_state, management);
			assert.equal(row.publish_state, publish);
			assert.equal(row.edit_state, "clean");
			assert.equal(row.draft_source_id, null);
			assert.match(String(row.draft_source), /draft: true/u);
			assert.equal(row.verified_snapshot, null);
			assert.equal(row.verified_rev, null);
			assert.equal(row.draft_path, entry.path);
		}
		const privateSource = String(
			byDraft.get(privateEntry.draftId!)?.draft_source ?? "",
		);
		for (const attachment of privateEntry.attachments ?? []) {
			assert.ok(
				privateSource.includes(
					`/__managed-media/${attachment.mediaId}/original`,
				),
			);
		}
		for (const entry of [privateEntry, archivedEntry]) {
			for (const attachment of entry.attachments ?? []) {
				const mediaRow = (
					await f.db.query<{
						owner_id: number;
						document: Record<string, unknown>;
					}>(
						"SELECT owner_id, document FROM dc_admin.media WHERE id=$1",
						[attachment.mediaId],
					)
				).rows[0];
				assert.ok(mediaRow);
				assert.equal(mediaRow.owner_id, 7);
				const document = mediaRow.document;
				const original = document.original as {
					sha256: string;
					size: number;
				};
				assert.equal(document.purpose, "dynamic");
				assert.equal(document.local, "ready");
				assert.equal(document.publicCopy, "absent");
				assert.ok(!document.publicKeys);
				assert.notEqual(document.privateCopy, "ready");
				assert.equal(original.sha256, attachment.sha256);
				assert.equal(Number(original.size), Number(attachment.size));
				const refs = await f.db.query<{
					media_id: string;
					kind: string;
					ref_id: string;
				}>(
					"SELECT media_id::text AS media_id, kind, ref_id FROM dc_admin.media_refs WHERE media_id=$1 ORDER BY kind, ref_id",
					[attachment.mediaId],
				);
				assert.deepEqual(
					refs.rows.map((ref) => `${ref.kind}:${ref.ref_id}`).sort(),
					[
						`draft:${entry.draftId}`,
						`dynamic_active:${entry.draftId}`,
						`dynamic_revision:${entry.draftId}:1`,
					].sort(),
				);
			}
		}
		const jobsCount = (
			await f.db.query<{ count: number }>(
				"SELECT count(*)::int AS count FROM dc_admin.jobs",
			)
		).rows[0].count;
		const requestCount = (
			await f.db.query<{ count: number }>(
				"SELECT count(*)::int AS count FROM dc_admin.dynamic_publish_requests",
			)
		).rows[0].count;
		const savesCount = (
			await f.db.query<{ count: number }>(
				"SELECT count(*)::int AS count FROM dc_admin.draft_saves",
			)
		).rows[0].count;
		assert.equal(jobsCount, 0);
		assert.equal(requestCount, 0);
		assert.equal(savesCount, 0);
		await assert.rejects(
			() => readdir(f.objects.root),
			(error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
		);
	} finally {
		await offlineMedia.close();
		await cleanup(f);
	}
});

test("planning flags withdrawn mappings, tombstones, unmapped public memos and comment relations", async () => {
	const f = await setup();
	try {
		const creator = "users/migrator";
		const image = await makeAvif(8, 8, { r: 5, g: 25, b: 45 }, 60);
		const unmappedPublic = memoSpec({
			name: "memos/unmapped",
			creator,
			state: "NORMAL",
			visibility: "PUBLIC",
			content: "未登记的公开备忘",
		});
		const commentRelation = memoSpec({
			name: "memos/comment",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "带评论关系的私密备忘",
			relations: [
				{
					type: "COMMENT",
					memo: { name: "memos/other" },
					relatedMemo: { name: "memos/parent" },
				},
			],
		});
		const withdrawnMemo = memoSpec({
			name: "memos/withdrawn",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "已撤回备忘\n\n![图](/file/attachments/attw)\n",
			createTime: "2026-04-02T00:00:00.000Z",
			updateTime: "2026-04-02T00:00:00.000Z",
			attachments: [
				{
					name: "attachments/attw",
					filename: "w.avif",
					type: "image/avif",
					bytes: image,
				},
			],
		});
		const { client } = mockMemos(creator, [
			unmappedPublic,
			commentRelation,
			withdrawnMemo,
		]);
		const inventory = await collectMemosInventory({
			creator,
			client,
			knownMemoNames: ["memos/deleted"],
		});
		const state: MemosSyncState = {
			entries: {
				"memos/withdrawn": {
					active: false,
					path: "withdrawn-entry.md",
					slug: "withdrawn-entry",
					firstPublished: "2026-04-03T00:00:00.000Z",
				},
				"memos/deleted": {
					active: false,
					path: "deleted-entry.md",
					slug: "deleted-entry",
					firstPublished: "2026-04-04T00:00:00.000Z",
				},
			},
			files: {},
		};
		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state,
		});
		const byName = new Map(plan.entries.map((entry) => [entry.memoName, entry]));
		const unmappedEntry = byName.get("memos/unmapped");
		assert.equal(unmappedEntry?.disposition, "quarantine_review");
		assert.equal(unmappedEntry?.reason, "PUBLIC_MEMO_MAPPING_MISMATCH");
		const relationEntry = byName.get("memos/comment");
		assert.equal(relationEntry?.disposition, "quarantine_review");
		assert.equal(relationEntry?.reason, "MEMO_RELATION_OR_IDENTITY");
		const withdrawnEntry = byName.get("memos/withdrawn");
		assert.equal(withdrawnEntry?.disposition, "import_withdrawn");
		assert.equal(withdrawnEntry?.publishState, "withdrawn");
		assert.equal(withdrawnEntry?.firstPublished, "2026-04-03T00:00:00.000Z");
		assert.equal(withdrawnEntry?.attachments?.length, 1);
		const tombstone = byName.get("memos/deleted");
		assert.equal(tombstone?.disposition, "tombstone_deleted");
		assert.equal(tombstone?.path, "deleted-entry.md");
		assert.equal(tombstone?.slug, "deleted-entry");
		assert.deepEqual(plan.absentPaths, [
			"deleted-entry.md",
			"withdrawn-entry.md",
		]);
		assert.equal(
			plan.entries.filter((entry) => entry.disposition === "quarantine_review")
				.length,
			2,
		);
		await assert.rejects(
			() =>
				executeMigrationPlan(plan, {
					db: f.adapter,
					ownerId: 7,
					contentRoot: f.root,
				}),
			(error: unknown) =>
				error instanceof Error &&
				error.message === "MIGRATION_REVIEW_REQUIRED",
		);
	} finally {
		await cleanup(f);
	}
});

test("verifyMigrationLedger passes on valid state and flags row, file and ledger drift", async () => {
	const f = await setup();
	const offlineMedia = new MediaService(f.mediaConfig, null, "", f.adapter);
	try {
		const creator = "users/migrator";
		const built = await prepareTakeover(f, {
			creator,
			id: "verify",
			slug: "memo-verify",
			firstPublished: "2026-05-01T00:00:00.000Z",
			imageCount: 1,
			colorOffset: 65,
		});
		const privateImage = await makeAvif(8, 8, { r: 9, g: 99, b: 199 }, 55);
		const privateMemo = memoSpec({
			name: "memos/verifyprivate",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "私密校验\n\n![图](/file/attachments/attverify)\n",
			createTime: "2026-05-02T00:00:00.000Z",
			updateTime: "2026-05-02T00:00:00.000Z",
			attachments: [
				{
					name: "attachments/attverify",
					filename: "v.avif",
					type: "image/avif",
					bytes: privateImage,
				},
			],
		});
		const { client } = mockMemos(creator, [built.memo, privateMemo]);
		const inventory = await collectMemosInventory({ creator, client });
		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state: built.state,
			verifiedBaselines: { [built.memoName]: built.baseline },
		});
		const attachmentBytes = new Map<string, Buffer>([
			["attachments/attverify", privateImage],
		]);
		const result = await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
			media: offlineMedia,
			fetchAttachment: async (attachment) => {
				const bytes = attachmentBytes.get(attachment.name);
				if (!bytes) throw new Error("MISSING_ATTACHMENT");
				return bytes;
			},
		});
		const ledger = result.ledger;
		const options = { db: f.adapter, ownerId: 7, contentRoot: f.root };
		const valid = await verifyMigrationLedger(ledger, options);
		assert.deepEqual(valid, { ok: true, checked: 2, conflicts: [] });

		const takeoverEntry = plan.entries.find(
			(entry) => entry.memoName === built.memoName,
		);
		const privateEntry = plan.entries.find(
			(entry) => entry.memoName === "memos/verifyprivate",
		);
		assert.ok(takeoverEntry);
		assert.ok(privateEntry);

		await f.db.query(
			"UPDATE dc_admin.drafts SET source=$2 WHERE id=$1",
			[takeoverEntry.draftId, `${built.markdown}\n局部改动`],
		);
		const draftDrift = await verifyMigrationLedger(ledger, options);
		assert.equal(draftDrift.ok, false);
		assert.ok(
			draftDrift.conflicts.some(
				(conflict) =>
					conflict.draftId === takeoverEntry.draftId &&
					conflict.reason === "DRAFT_MODIFIED_OR_MISSING",
			),
		);
		await f.db.query(
			"UPDATE dc_admin.drafts SET source=$2 WHERE id=$1",
			[takeoverEntry.draftId, built.markdown],
		);

		await f.db.query(
			"UPDATE dc_admin.dynamic_records SET management_state='archived' WHERE draft_id=$1",
			[privateEntry.draftId],
		);
		const recordDrift = await verifyMigrationLedger(ledger, options);
		assert.equal(recordDrift.ok, false);
		assert.ok(
			recordDrift.conflicts.some(
				(conflict) =>
					conflict.draftId === privateEntry.draftId &&
					conflict.reason === "RECORD_MODIFIED_OR_MISSING",
			),
		);
		await f.db.query(
			"UPDATE dc_admin.dynamic_records SET management_state='normal' WHERE draft_id=$1",
			[privateEntry.draftId],
		);

		await f.db.query(
			"INSERT INTO dc_admin.draft_saves(draft_id,request_id,payload,result) VALUES($1,$2,'x','{}'::jsonb)",
			[takeoverEntry.draftId, randomUUID()],
		);
		const activity = await verifyMigrationLedger(ledger, options);
		assert.ok(
			activity.conflicts.some(
				(conflict) =>
					conflict.draftId === takeoverEntry.draftId &&
					conflict.reason === "NATIVE_ACTIVITY_PRESENT",
			),
		);
		await f.db.query("DELETE FROM dc_admin.draft_saves WHERE draft_id=$1", [
			takeoverEntry.draftId,
		]);

		const markdownPath = join(dynamicDir(f), built.path);
		const originalMarkdown = await readFile(markdownPath);
		await writeFile(markdownPath, `${built.markdown}\n篡改\n`);
		const markdownConflict = await verifyMigrationLedger(ledger, options);
		assert.equal(markdownConflict.ok, false);
		assert.ok(
			markdownConflict.conflicts.some(
				(conflict) =>
					conflict.reason === `HISTORICAL_FILE_CHANGED: ${built.path}`,
			),
		);
		await writeFile(markdownPath, originalMarkdown);

		const imagePath = join(dynamicDir(f), built.images[0].path);
		const originalImage = await readFile(imagePath);
		await writeFile(
			imagePath,
			Buffer.concat([originalImage, Buffer.from([0])]),
		);
		const imageConflict = await verifyMigrationLedger(ledger, options);
		assert.ok(
			imageConflict.conflicts.some(
				(conflict) =>
					conflict.reason ===
					`HISTORICAL_FILE_CHANGED: ${built.images[0].path}`,
			),
		);
		await writeFile(imagePath, originalImage);

		const recovered = await verifyMigrationLedger(ledger, options);
		assert.deepEqual(recovered, { ok: true, checked: 2, conflicts: [] });

		await assert.rejects(
			() =>
				verifyMigrationLedger(
					{ ...ledger, sha256: "0".repeat(64) },
					options,
				),
			(error: unknown) =>
				error instanceof Error &&
				error.message === "MIGRATION_CHECKSUM_MISMATCH",
		);
		await assert.rejects(
			() => verifyMigrationLedger(ledger, { ...options, ownerId: 8 }),
			(error: unknown) =>
				error instanceof Error &&
				error.message === "MIGRATION_OWNER_MISMATCH",
		);
	} finally {
		await offlineMedia.close();
		await cleanup(f);
	}
});

test("rollback removes untouched batch rows, preserves native edits and new drafts, leaves files untouched", async () => {
	const f = await setup();
	const offlineMedia = new MediaService(f.mediaConfig, null, "", f.adapter);
	try {
		const creator = "users/migrator";
		const takeA = await prepareTakeover(f, {
			creator,
			id: "rolla",
			slug: "memo-roll-a",
			firstPublished: "2026-06-01T00:00:00.000Z",
			imageCount: 1,
			colorOffset: 10,
		});
		const takeB = await prepareTakeover(f, {
			creator,
			id: "rollb",
			slug: "memo-roll-b",
			firstPublished: "2026-06-02T00:00:00.000Z",
			imageCount: 1,
			colorOffset: 80,
		});
		const privateImage = await makeAvif(8, 8, { r: 120, g: 30, b: 210 }, 60);
		const privateMemo = memoSpec({
			name: "memos/rollprivate",
			creator,
			state: "NORMAL",
			visibility: "PRIVATE",
			content: "回滚私密\n\n![图](/file/attachments/attroll)\n",
			createTime: "2026-06-03T00:00:00.000Z",
			updateTime: "2026-06-03T00:00:00.000Z",
			attachments: [
				{
					name: "attachments/attroll",
					filename: "roll.avif",
					type: "image/avif",
					bytes: privateImage,
				},
			],
		});
		const combinedState: MemosSyncState = {
			entries: {
				...takeA.state.entries,
				...takeB.state.entries,
			},
			files: {
				...takeA.state.files,
				...takeB.state.files,
			},
		};
		const { client } = mockMemos(creator, [
			takeA.memo,
			takeB.memo,
			privateMemo,
		]);
		const inventory = await collectMemosInventory({ creator, client });
		const plan = await buildMigrationPlan({
			inventory,
			contentRoot: f.root,
			state: combinedState,
			verifiedBaselines: {
				[takeA.memoName]: takeA.baseline,
				[takeB.memoName]: takeB.baseline,
			},
		});
		const entryA = plan.entries.find(
			(entry) => entry.memoName === takeA.memoName,
		);
		const entryB = plan.entries.find(
			(entry) => entry.memoName === takeB.memoName,
		);
		const entryP = plan.entries.find(
			(entry) => entry.memoName === "memos/rollprivate",
		);
		assert.ok(entryA);
		assert.ok(entryB);
		assert.ok(entryP);
		assert.equal(entryP.attachments?.length, 1);
		const attachmentBytes = new Map<string, Buffer>([
			["attachments/attroll", privateImage],
		]);
		const executed = await executeMigrationPlan(plan, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
			media: offlineMedia,
			fetchAttachment: async (attachment) => {
				const bytes = attachmentBytes.get(attachment.name);
				if (!bytes) throw new Error("MISSING_ATTACHMENT");
				return bytes;
			},
		});
		assert.equal(executed.inserted.length, 3);

		const studio = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const editedA = takeA.markdown.replace(
			`公开迁移正文 rolla`,
			"回滚前原生编辑",
		);
		const saved = await studio.save(7, entryA.draftId!, {
			requestId: randomUUID(),
			revision: 1,
			markdown: editedA,
			displayTime: "2026-06-01T00:00:00.000Z",
		});
		assert.equal(saved.currentRev, 2);
		const native = await studio.create(7, {
			requestId: randomUUID(),
			content: "回滚后的新建原生动态",
		});

		const relativeFiles = [
			takeA.path,
			takeB.path,
			...takeA.images.map((image) => image.path),
			...takeB.images.map((image) => image.path),
		];
		const filesBefore = new Map<string, Buffer>();
		for (const relative of relativeFiles) {
			filesBefore.set(
				relative,
				await readFile(join(dynamicDir(f), relative)),
			);
		}

		let recovery: MigrationRecoveryReport | null = null;
		const report = await rollbackMigrationBatch(executed.ledger, {
			db: f.adapter,
			ownerId: 7,
			contentRoot: f.root,
			persistRecovery: async (document) => {
				recovery = document;
			},
		});
		assert.ok(recovery);
		const persistedRecovery = recovery as MigrationRecoveryReport;
		assert.equal(report.batchId, plan.batchId);
		assert.equal(persistedRecovery.batchId, plan.batchId);
		assert.deepEqual(
			[...report.removed].sort(),
			[entryB.draftId!, entryP.draftId!].sort(),
		);
		assert.equal(report.preserved.length, 2);
		const preservedEdit = report.preserved.find(
			(entry) => entry.draftId === entryA.draftId,
		);
		assert.ok(preservedEdit);
		assert.equal(preservedEdit.reason, "DRAFT_MODIFIED_OR_MISSING");
		const preservedRows = preservedEdit.rows as unknown as {
			draft: Record<string, unknown> | null;
			revisions: unknown[];
			saves: unknown[];
		};
		assert.equal(Number(preservedRows.draft?.revision), 2);
		assert.equal(preservedRows.revisions.length, 2);
		assert.equal(preservedRows.saves.length, 1);
		const preservedNative = report.preserved.find(
			(entry) => entry.draftId === native.id,
		);
		assert.ok(preservedNative);
		assert.equal(preservedNative.reason, "NEW_NATIVE_DRAFT");
		const preservedNativeRows = preservedNative.rows as unknown as {
			draft: Record<string, unknown> | null;
		};
		assert.ok(preservedNativeRows.draft);
		assert.ok(
			persistedRecovery.preserved.some(
				(entry) => entry.draftId === entryA.draftId,
			),
		);
		assert.deepEqual(report.retainedMediaIds, [
			entryP.attachments?.[0]?.mediaId,
		]);

		const remainingDrafts = await f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.drafts WHERE kind='dynamic' ORDER BY id",
		);
		assert.deepEqual(
			remainingDrafts.rows.map((row) => row.id).sort(),
			[entryA.draftId!, native.id].sort(),
		);
		const remainingRecords = await f.db.query<{ draft_id: string }>(
			"SELECT draft_id::text AS draft_id FROM dc_admin.dynamic_records ORDER BY draft_id",
		);
		assert.deepEqual(
			remainingRecords.rows.map((row) => row.draft_id).sort(),
			[entryA.draftId!, native.id].sort(),
		);
		const retainedMedia = await f.db.query<{ id: string }>(
			"SELECT id::text AS id FROM dc_admin.media WHERE id=$1",
			[entryP.attachments?.[0]?.mediaId],
		);
		assert.equal(retainedMedia.rows.length, 1);
		const leftoverRefs = await f.db.query<{ count: number }>(
			"SELECT count(*)::int AS count FROM dc_admin.media_refs WHERE ref_id=$1::text OR ref_id LIKE ($1::text || ':%')",
			[entryP.draftId],
		);
		assert.equal(leftoverRefs.rows[0].count, 0);
		for (const [relative, before] of filesBefore) {
			const after = await readFile(join(dynamicDir(f), relative));
			assert.ok(after.equals(before), `historical file changed: ${relative}`);
		}
	} finally {
		await offlineMedia.close();
		await cleanup(f);
	}
});
