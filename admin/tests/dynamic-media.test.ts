import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import sharp from "sharp";
import { DraftError } from "../server/drafts.js";
import { DynamicStudioService } from "../server/dynamic-studio.js";
import { mediaFixture } from "./media-fixture.js";

type Fixture = Awaited<ReturnType<typeof mediaFixture>>;

const hasError = (status: number, code: string) => (error: unknown) =>
	error instanceof DraftError && error.status === status && error.code === code;

async function setupMedia() {
	const f = await mediaFixture();
	await f.db.exec(
		await readFile(
			new URL("../server/migrations/008_dynamic_studio.sql", import.meta.url),
			"utf8",
		),
	);
	return f;
}

async function cleanup(f: Fixture) {
	await f.media.close();
	await f.jobs.close();
	await f.db.close();
}

const png = (width: number, height: number, background: string) =>
	sharp({
		create: { width, height, channels: 3, background },
	})
		.png()
		.toBuffer();

function twoFrameGif() {
	const bytes: number[] = [];
	bytes.push(...Buffer.from("GIF89a"));
	// 1x1 logical screen, global color table with two entries.
	bytes.push(0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00);
	bytes.push(0, 0, 0, 255, 255, 255);
	for (const color of [0, 1]) {
		// Graphic control extension and one image descriptor per frame.
		bytes.push(0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00);
		bytes.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00);
		bytes.push(0x02);
		const code = 4 | (color << 3) | (5 << 6);
		bytes.push(0x02, code & 0xff, (code >> 8) & 0xff, 0x00);
	}
	bytes.push(0x3b);
	return Buffer.from(bytes);
}

async function listAvifFiles(dir: string) {
	return (await readdir(dir, { recursive: true, encoding: "utf8" }))
		.map((entry) => entry.replaceAll("\\", "/"))
		.filter((entry) => entry.endsWith(".avif"))
		.sort();
}

test("动态图片并发上传 8 张：无 MEDIA_BUSY，全部转码产出 hd 与 thumb AVIF", async () => {
	const f = await setupMedia();
	try {
		const colors = [
			"#ff0000",
			"#00aa00",
			"#0000ff",
			"#ff8800",
			"#8800ff",
			"#008888",
			"#884422",
			"#222288",
		];
		const images = await Promise.all(
			colors.map((color, index) =>
				png(1100 + index * 20, 700 + index * 10, color),
			),
		);
		const records = await Promise.all(
			images.map((bytes, index) =>
				f.media.upload(
					7,
					randomUUID(),
					`dynamic-${index}.png`,
					bytes.length,
					Readable.from([bytes]),
					"dynamic",
				),
			),
		);
		assert.equal(records.length, 8);
		await f.media.idle();
		for (const record of records) {
			const stored = await f.media.get(7, record.id);
			assert.equal(stored.purpose, "dynamic");
			assert.equal(stored.local, "ready");
			assert.equal(stored.transcodeState, "ready");
			assert.equal(stored.privateCopy, "ready");
			const pair = stored.dynamicVariants;
			assert.ok(pair);
			for (const object of [pair.hd, pair.thumb]) {
				assert.equal(object.mime, "image/avif");
				assert.equal(object.ext, "avif");
				assert.ok(Number.isSafeInteger(object.width) && object.width! > 0);
				assert.ok(Number.isSafeInteger(object.height) && object.height! > 0);
			}
			assert.ok(pair.thumb.width! <= pair.hd.width!);
			assert.ok(pair.thumb.height! <= pair.hd.height!);
		}
	} finally {
		await cleanup(f);
	}
});

test("动图上传明确拒绝：多帧 GIF 抛 MEDIA_ANIMATED_UNSUPPORTED", async () => {
	const f = await setupMedia();
	try {
		const gif = twoFrameGif();
		assert.ok(gif.subarray(0, 6).equals(Buffer.from("GIF89a")));
		await assert.rejects(
			() =>
				f.media.upload(
					7,
					randomUUID(),
					"animated.gif",
					gif.length,
					Readable.from([gif]),
					"dynamic",
				),
			hasError(422, "MEDIA_ANIMATED_UNSUPPORTED"),
		);
		assert.equal(
			(
				await f.db.query<{ count: number }>(
					"SELECT count(*)::int AS count FROM dc_admin.media WHERE document->>'purpose'='dynamic' AND document->>'local'='ready'",
				)
			).rows[0].count,
			0,
		);
	} finally {
		await cleanup(f);
	}
});

test("同一请求重试幂等：相同字节复用，不同字节 409 REQUEST_REUSE", async () => {
	const f = await setupMedia();
	try {
		const requestId = randomUUID();
		const bytes = await png(64, 48, "#336699");
		const other = await png(64, 48, "#996633");
		const first = await f.media.upload(
			7,
			requestId,
			"retry.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		await f.media.idle();
		const repeated = await f.media.upload(
			7,
			requestId,
			"retry.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		assert.equal(repeated.id, first.id);
		assert.equal(repeated.original.sha256, first.original.sha256);
		assert.equal(repeated.original.size, bytes.length);
		await assert.rejects(
			() =>
				f.media.upload(
					7,
					requestId,
					"retry.png",
					other.length,
					Readable.from([other]),
					"dynamic",
				),
			hasError(409, "REQUEST_REUSE"),
		);
	} finally {
		await cleanup(f);
	}
});

test("不同请求同图查重提醒，动态保留两个 slotId 与独立 alt", async () => {
	const f = await setupMedia();
	try {
		const bytes = await png(60, 40, "#224466");
		const firstId = randomUUID();
		const secondId = randomUUID();
		const first = await f.media.upload(
			7,
			firstId,
			"dup-a.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		const second = await f.media.upload(
			7,
			secondId,
			"dup-b.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		assert.ok(
			second.duplicateMatches?.some((match) => match.id === first.id),
		);
		assert.ok(
			second.duplicateMatches?.some((match) => match.name === "dup-a.png"),
		);
		const storedSecond = await f.media.get(7, second.id);
		assert.ok(
			storedSecond.duplicateMatches?.some((match) => match.id === first.id),
		);

		const studio = new DynamicStudioService(f.drafts, f.adapter, f.media);
		const created = await studio.create(7, {
			requestId: randomUUID(),
			content: "重复图片动态",
			media: [
				{
					slotId: "slot-one",
					mediaId: first.id,
					alt: "第一张说明",
				},
				{
					slotId: "slot-two",
					mediaId: second.id,
					alt: "第二张说明",
				},
			],
		});
		const stored = await studio.get(7, created.id);
		assert.equal(stored.media.length, 2);
		const bySlot = new Map(
			stored.media.map((slot) => [slot.slotId, slot] as const),
		);
		assert.equal(bySlot.get("slot-one")?.mediaId, first.id);
		assert.equal(bySlot.get("slot-one")?.alt, "第一张说明");
		assert.equal(bySlot.get("slot-two")?.mediaId, second.id);
		assert.equal(bySlot.get("slot-two")?.alt, "第二张说明");
		assert.notEqual(
			bySlot.get("slot-one")?.mediaId,
			bySlot.get("slot-two")?.mediaId,
		);
		await f.media.idle();
	} finally {
		await cleanup(f);
	}
});

test("跨账号隔离：不同 owner 同图查重为空且不能读取他人媒体", async () => {
	const f = await setupMedia();
	try {
		const bytes = await png(50, 50, "#884422");
		const mediaA = await f.media.upload(
			7,
			randomUUID(),
			"owner-a.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		const mediaB = await f.media.upload(
			99,
			randomUUID(),
			"owner-b.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		assert.deepEqual(mediaB.duplicateMatches ?? [], []);
		const storedB = await f.media.get(99, mediaB.id);
		assert.deepEqual(storedB.duplicateMatches ?? [], []);
		await assert.rejects(
			() => f.media.get(99, mediaA.id),
			hasError(404, "MEDIA_NOT_FOUND"),
		);
		await f.media.idle();
	} finally {
		await cleanup(f);
	}
});

test("条件复用复核完整性，plan/ensure 只公开 hd 与 thumb 绝不公开原件", async () => {
	const f = await setupMedia();
	try {
		const bytes = await png(1400, 800, "#116688");
		const first = await f.media.upload(
			7,
			randomUUID(),
			"first.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		await f.media.idle();
		const firstReady = await f.media.get(7, first.id);
		assert.ok(firstReady.dynamicVariants);
		const secondId = randomUUID();
		const second = await f.media.upload(
			7,
			secondId,
			"second.png",
			bytes.length,
			Readable.from([bytes]),
			"dynamic",
		);
		await f.media.idle();
		const stored = await f.media.get(7, second.id);
		assert.ok(stored.dynamicVariants);
		const pair = stored.dynamicVariants;
		assert.equal(pair.hd.sha256, firstReady.dynamicVariants!.hd.sha256);
		assert.equal(pair.thumb.sha256, firstReady.dynamicVariants!.thumb.sha256);
		assert.equal(pair.hd.key, `${second.id}/hd-${pair.hd.sha256}.avif`);
		assert.equal(pair.thumb.key, `${second.id}/thumb-${pair.thumb.sha256}.avif`);
		assert.ok(pair.thumb.width! <= pair.hd.width!);
		assert.ok(pair.thumb.height! <= pair.hd.height!);
		for (const object of [pair.hd, pair.thumb]) {
			const file = await readFile(
				join(f.mediaConfig.privateRoot, "originals", object.key),
			);
			assert.equal(file.length, object.size);
			assert.equal(
				createHash("sha256").update(file).digest("hex"),
				object.sha256,
			);
			const metadata = await sharp(file).metadata();
			assert.equal(metadata.format, "heif");
			assert.equal(metadata.compression, "av1");
			assert.equal(metadata.width, object.width);
			assert.equal(metadata.height, object.height);
		}

		const base = stored.destination!.publicBase.replace(/\/$/u, "");
		const marker = `/__managed-media/${second.id}/original`;
		const plan = await f.media.plan(7, `![动态图片](${marker})`);
		assert.equal(plan.source, `![动态图片](${base}/${pair.hd.key})`);
		assert.ok(!plan.source.includes("/__managed-media/"));
		assert.ok(!plan.source.includes(stored.original.key));
		assert.equal(plan.dependencies.length, 2);
		assert.ok(
			plan.dependencies.every((dependency) => dependency.id === second.id),
		);
		assert.deepEqual(
			plan.dependencies.map((dependency) => dependency.object.key).sort(),
			[pair.hd.key, pair.thumb.key].sort(),
		);
		assert.ok(
			plan.dependencies.every(
				(dependency) => dependency.object.key !== stored.original.key,
			),
		);
		assert.ok(
			plan.dependencies.some(
				(dependency) =>
					dependency.variant === "original" &&
					dependency.object.key === pair.hd.key,
			),
		);
		assert.ok(
			plan.dependencies.some(
				(dependency) =>
					dependency.variant === "preview" &&
					dependency.object.key === pair.thumb.key,
			),
		);

		await f.media.ensure(7, plan, true);
		const delivered = await f.media.get(7, second.id);
		assert.equal(delivered.publicCopy, "ready");
		assert.deepEqual(
			[...(delivered.publicKeys ?? [])].sort(),
			[pair.hd.key, pair.thumb.key].sort(),
		);
		assert.ok(!(delivered.publicKeys ?? []).includes(stored.original.key));

		const expectedPublic = [pair.hd.key, pair.thumb.key].sort();
		const localPublicFiles = await listAvifFiles(stored.destination!.tencentRoot);
		assert.deepEqual(localPublicFiles, expectedPublic);
		assert.ok(
			!localPublicFiles.some((entry) => entry.includes(stored.original.key)),
		);
		const bucketPublicFiles = await listAvifFiles(
			join(f.objects.root, "public", stored.destination!.bucket),
		);
		assert.deepEqual(bucketPublicFiles, expectedPublic);
		assert.ok(
			!bucketPublicFiles.some((entry) => entry.includes(stored.original.key)),
		);
	} finally {
		await cleanup(f);
	}
});
