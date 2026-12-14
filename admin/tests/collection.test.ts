import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import sharp from "sharp";
import {
	configurationDependencies,
	configurationMedia,
} from "../server/configuration.js";
import { DraftError } from "../server/drafts.js";
import { writeControlled } from "../server/executor.js";
import { MediaService } from "../server/media.js";
import { inspectUpload } from "../server/media-validation.js";
import { parseConfiguration } from "../shared/configuration.js";
import { mediaMarker } from "../shared/media.js";
import { fixture } from "./fixture.js";
import { MockObjects } from "./media-fixture.js";

test("wallpapers and music covers render validated AVIF while retaining original bytes", async () => {
	const root = await mkdtemp(join(tmpdir(), "dc-collection-media-"));
	try {
		const original = await sharp({
			create: { width: 48, height: 32, channels: 3, background: "#b26ad5" },
		})
			.png()
			.toBuffer();
		const file = join(root, "original.png");
		await writeFile(file, original);
		for (const purpose of ["wallpaper", "music"] as const) {
			const avif = join(root, `${purpose}.partial`);
			const result = await inspectUpload(
				file,
				"photo.png",
				original.length,
				avif,
				purpose,
			);
			assert.equal(result.previewExt, "avif");
			const encoded = await sharp(avif).metadata();
			assert.equal(encoded.compression, "av1");
			assert.deepEqual([encoded.width, encoded.height], [48, 32]);
			assert.deepEqual(await readFile(file), original);
			const ready = await inspectUpload(
				avif,
				"ready.avif",
				(await stat(avif)).size,
				join(root, "unused"),
				purpose,
			);
			assert.equal(ready.mime, "image/avif");
			assert.equal(ready.previewPath, undefined);
		}
		await assert.rejects(
			inspectUpload(
				file,
				"spoof.mp4",
				original.length,
				join(root, "spoof"),
				"wallpaper",
			),
			(error: unknown) =>
				error instanceof DraftError && error.code === "MEDIA_TYPE",
		);
		const video = join(
			import.meta.dirname,
			"../../public/assets/videos/elysia-gate-mobile-952x1344.mp4",
		);
		const { size } = await stat(video);
		const mp4 = await inspectUpload(
			video,
			"wallpaper.mp4",
			size,
			join(root, "unused"),
			"wallpaper",
		);
		assert.equal(mp4.mime, "video/mp4");
		assert.equal(mp4.previewPath, undefined);
		await assert.rejects(
			inspectUpload(video, "cover.mp4", size, join(root, "unused"), "music"),
			(error: unknown) =>
				error instanceof DraftError && error.code === "MEDIA_PURPOSE_TYPE",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("public retirement keeps a previous reference and never promotes a draft-only reference", async () => {
	const baseSource = JSON.stringify({
		version: 1,
		albums: [],
		wallpapers: [
			{
				id: "previous-wallpaper",
				name: "Previously public",
				kind: "image",
				device: "desktop",
				original: "assets/images/DesktopWallpaper/d8.avif",
			},
		],
	});
	const draft = parseConfiguration("gallery", baseSource);
	const privateSource = mediaMarker(randomUUID(), "preview");
	assert.ok(draft.wallpapers?.length);
	draft.wallpapers[0].removed = true;
	draft.wallpapers[0].name = "Private name edit";
	draft.wallpapers.push({
		id: "private-wallpaper",
		name: "Never published",
		kind: "image",
		device: "mobile",
		original: privateSource,
		removed: true,
	});
	const validated: string[] = [];
	const media = {
		async validateSource(_owner: number, source: string) {
			validated.push(source);
		},
		async plan(_owner: number, source: string) {
			assert.equal(source, "");
			return { source, dependencies: [], fingerprint: "test" };
		},
	} as unknown as MediaService;
	const source = JSON.stringify(draft);
	const result = await configurationMedia(
		1,
		{ kind: "gallery", source, baseSource },
		media,
	);
	assert.ok(validated.some((entry) => entry.includes(privateSource)));
	assert.ok(result);
	assert.equal(result.dependencies.length, 0);
	assert.equal(result.source.includes(privateSource), false);
	assert.equal(result.source.includes("Private name edit"), false);
	assert.equal(result.source.includes("Never published"), false);
	const publicData = parseConfiguration("gallery", result.source);
	assert.deepEqual(publicData.wallpapers, [
		{
			...JSON.parse(baseSource).wallpapers[0],
			removed: true,
		},
	]);
});

test("wallpaper AVIF survives a draft save, retirement and restore with indexed history", async () => {
	const f = await fixture();
	const storage = await mkdtemp(join(tmpdir(), "dc-collection-objects-"));
	const publicRoot = join(storage, "objects-public");
	const objects = new MockObjects(join(storage, "object-store"));
	const media = new MediaService(
		{
			repository: f.root,
			privateRoot: join(storage, "objects-private"),
			publicRoot,
			publicBase: "https://default.example.invalid/library",
			destinations: {
				wallpaper: {
					purpose: "wallpaper",
					version: 1,
					bucket: "wallpaper-collection",
					prefix: "library",
					publicBase: "https://wallpaper.example.invalid/library",
					tencentRoot: join(publicRoot, "wallpaper"),
				},
			},
		},
		objects,
		"",
		f.adapter,
	);
	f.drafts.managedMedia = media;
	try {
		const baseline = '{"version":1,"albums":[]}\n';
		await writeControlled(
			f.root,
			"src/config/manifests/gallery.json",
			baseline,
		);
		for (const name of configurationDependencies.gallery)
			await writeControlled(f.root, name, await readFile(name, "utf8"));
		const input = await sharp({
			create: { width: 40, height: 30, channels: 3, background: "red" },
		})
			.png()
			.toBuffer();
		const added = await media.upload(
			7,
			randomUUID(),
			"one.png",
			input.length,
			Readable.from([input]),
			"wallpaper",
		);
		await media.idle();
		assert.ok(added.preview);
		const { draft } = await f.drafts.create(7, {
			requestId: randomUUID(),
			kind: "gallery",
			path: "gallery.json",
			fromSource: true,
		});
		const data = parseConfiguration("gallery", baseline);
		const wallpaper = {
			id: "new-wallpaper",
			name: "One",
			kind: "image" as const,
			device: "mobile" as const,
			original: mediaMarker(added.id, "preview"),
			removed: false,
		};
		data.wallpapers = [wallpaper];
		const save = (revision: number) =>
			f.drafts.save(7, draft.id, {
				requestId: randomUUID(),
				revision,
				source: JSON.stringify(data),
			});
		const active = await save(draft.revision);
		const activePlan = await configurationMedia(7, active.draft, media);
		assert.ok(activePlan);
		assert.equal(activePlan.dependencies.length, 1);
		assert.equal(activePlan.dependencies[0].object.mime, "image/avif");
		assert.equal(
			parseConfiguration("gallery", activePlan.source).wallpapers?.[0].sha256,
			added.preview.sha256,
		);
		wallpaper.removed = true;
		const retired = await save(active.draft.revision);
		const retiredPlan = await configurationMedia(7, retired.draft, media);
		assert.ok(retiredPlan);
		assert.deepEqual(
			parseConfiguration("gallery", retiredPlan.source).wallpapers,
			[],
		);
		assert.equal(retiredPlan.dependencies.length, 0);
		assert.equal((await media.get(7, added.id)).publicCopy, "absent");
		const indexed = await media.references(7, added.id);
		assert.ok(indexed.refs.some((ref) => ref.kind === "draft"));
		assert.ok(indexed.refs.some((ref) => ref.kind === "draft_revision"));
		assert.equal(indexed.physicalCleanupAllowed, false);
		wallpaper.removed = false;
		const restored = await save(retired.draft.revision);
		const preview = await configurationMedia(7, restored.draft, media, true);
		assert.ok(preview);
		assert.match(
			parseConfiguration("gallery", preview.source).wallpapers?.[0].original ??
				"",
			/^\/__admin_media\//u,
		);
		assert.equal(preview.dependencies[0].object.sha256, added.preview.sha256);
	} finally {
		await media.close();
		await f.db.close();
		await rm(f.root, { recursive: true, force: true });
		await rm(storage, { recursive: true, force: true });
	}
});
