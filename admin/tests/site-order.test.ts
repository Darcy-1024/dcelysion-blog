import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import sharp from "sharp";
import {
	announcementActive,
	type DeskFriend,
	defaults,
	deskSchema,
	friendSchema,
	resolveDesk,
} from "../../src/config/contracts/desk.js";
import { nowPhotos } from "../../src/utils/now-photos.js";
import { siteKey } from "../../src/utils/site-key.js";
import { command } from "../server/executor.js";
import {
	configurationPaths,
	parseConfiguration,
	serializeConfiguration,
} from "../shared/configuration.js";
import { mediaMarker } from "../shared/media.js";
import {
	automatic,
	compareSettings,
	effective,
	pin,
	reorder,
} from "../shared/site-settings.js";
import { configurationFixture } from "./configuration-fixture.js";
import { listenLocal } from "./local-listener.js";

function friend(title: string, weight: number): DeskFriend {
	return {
		title,
		siteurl: "https://" + title.toLowerCase() + ".fixture.invalid",
		imgurl: "",
		desc: "",
		enabled: true,
		weight,
	};
}

test("pin masks remote scores and restores the original fallback without discarding remote updates", () => {
	const item = friend("Atlas", 8);
	const host = siteKey(item.siteurl);
	assert.equal(effective(item, { [host]: 12 }), 12);
	assert.equal(effective(item, { [host]: 0 }), 0);
	pin(item, 5);
	pin(item, 7);
	assert.equal(effective(item, { [host]: 24 }), 7);
	assert.equal(item.automaticWeight, 8);
	automatic(item);
	assert.deepEqual(item, friend("Atlas", 8));
	assert.equal(effective(item, { [host]: 24 }), 24);
	assert.equal(effective(item, {}), 8);
});

test("reorder keeps the input for undo and preserves untouched remote scores", () => {
	const rows = [
		friend("Atlas", 90),
		friend("Boreas", 30),
		friend("Calypso", 12),
	];
	const weights = { [siteKey(rows[1].siteurl)]: 40 };
	const previous = structuredClone(rows);
	const next = reorder(rows, 2, 1, weights);
	assert.deepEqual(
		next.map(({ title }) => title),
		["Atlas", "Calypso", "Boreas"],
	);
	assert.deepEqual(
		next.map((row) => effective(row, weights)),
		[90, 65, 40],
	);
	assert.deepEqual(
		next.map(({ fixedWeight }) => fixedWeight),
		[undefined, true, undefined],
	);
	assert.deepEqual(rows, previous);
	assert.deepEqual(reorder(rows, 0, 0, weights), previous);
	assert.deepEqual(reorder(rows, -1, 0, weights), previous);

	const tiedRows = [4141, 117, 63, 33, 10, 9, 9, 8, 2].map((score, i) =>
		friend("Site" + i, score),
	);
	const promoted = reorder(tiedRows, 1, 0, {});
	assert.equal(promoted[0].title, tiedRows[1].title);
	assert.ok(effective(promoted[0], {}) > effective(promoted[1], {}));
	assert.deepEqual(
		promoted.filter(({ fixedWeight }) => fixedWeight),
		[promoted[0]],
	);
	assert.deepEqual(promoted.slice(1), [tiedRows[0], ...tiedRows.slice(2)]);
});

test("reorder yields legal strictly descending weights at zero and the integer ceiling", () => {
	const floor = [friend("Atlas", 0), friend("Boreas", 0), friend("Calypso", 0)];
	const ceiling = [
		friend("Atlas", 1_000_000_000),
		friend("Boreas", 10),
		friend("Calypso", 0),
	];
	for (const rows of [floor, ceiling]) {
		const next = reorder(rows, 2, 0, {});
		assert.deepEqual(
			next.map(({ title }) => title),
			["Calypso", "Atlas", "Boreas"],
		);
		assert.ok(next.every((row) => friendSchema.safeParse(row).success));
		assert.ok(
			next.every(
				(row, i) => i === 0 || effective(row, {}) < effective(next[i - 1], {}),
			),
		);
	}
});

test("now settings fall back for old sites and replace notes and photos explicitly", () => {
	const original = resolveDesk({}).now;
	assert.deepEqual(deskSchema.parse({ now: original }).now, defaults.now);
	const now = {
		date: "2026-12-31",
		intro: "第一行\n第二行。",
		photo: null,
		notes: [{ title: "在读", text: "一篇随笔。" }],
	};
	const next = deskSchema.parse({ now });
	assert.deepEqual(resolveDesk(next).now, now);
	assert.ok(resolveDesk().now.photo);
	assert.equal(
		compareSettings(
			'{"version":1}',
			JSON.stringify({ version: 1, desk: next }),
		),
		"此刻",
	);
	for (const change of [
		{ date: "2026-02-29" },
		{ notes: [] },
		{ intro: "   " },
		{ intro: "<script>" },
		{ photo: { ...original.photo, file: "../private.png" } },
		{ photo: { ...original.photo, entry: "../draft" } },
		...[
			"javascript:alert(1)",
			"//example.org",
			"/__admin_media/secret",
			"/api/private",
		].map((path) => ({
			notes: [{ ...now.notes[0], link: { label: "链接", path } }],
		})),
	])
		assert.equal(
			deskSchema.safeParse({ now: { ...now, ...change } }).success,
			false,
		);
	assert.deepEqual(
		nowPhotos(
			[
				"![图 1](./images/one.png)",
				"![重复](./images/one.png)",
				"![图 2](./images/two%20b.avif)",
				"![越界](./images/..%2Fprivate.png)",
				"![外链](https://example.org/three.jpg)",
				"`![代码](./images/fake.png)`",
			].join("\n\n"),
		),
		[
			{ file: "one.png", alt: "图 1" },
			{ file: "two b.avif", alt: "图 2" },
		],
	);
});

test("scheduled announcements use Beijing time with inclusive start and exclusive end", () => {
	const start = "2026-12-14T00:30";
	const end = "2026-12-14T01:00";
	const from = Date.parse("2026-12-13T16:30:00Z");
	const to = Date.parse("2026-12-13T17:00:00Z");
	assert.equal(announcementActive(start, end, from - 1), false);
	assert.equal(announcementActive(start, end, from), true);
	assert.equal(announcementActive(start, end, to - 1), true);
	assert.equal(announcementActive(start, end, to), false);
	assert.equal(announcementActive("", end, from - 1), true);
	assert.equal(announcementActive(start, "", to + 1), true);
	assert.equal(announcementActive("", "", from), true);
	const candidate = { ...defaults.announcement, enabled: true, start, end };
	assert.ok(deskSchema.safeParse({ announcement: candidate }).success);
	for (const invalid of [start, "2026-12-14T00:29", "2026-12-14T01:00Z"]) {
		assert.equal(
			deskSchema.safeParse({ announcement: { ...candidate, end: invalid } })
				.success,
			false,
		);
	}
});

test("settings icon stays owner-only in preview and the local publication uses the public media URL", async () => {
	const f = await configurationFixture();
	const api = createServer((req, res) => {
		void f.api(req, res, new URL(req.url || "/", f.config.origin));
	});
	const address = await listenLocal(api);
	f.config.origin = "http://127.0.0.1:" + address.port;
	const owner = 7;
	try {
		const png = await sharp({
			create: { width: 32, height: 32, channels: 3, background: "#659ad4" },
		})
			.png()
			.toBuffer();
		const image = await f.media.upload(
			owner,
			randomUUID(),
			"site-icon.png",
			png.length,
			Readable.from(png),
			"article",
		);
		await f.media.idle();
		const initial = (
			await f.drafts.create(owner, {
				kind: "settings",
				path: "settings.json",
				fromSource: true,
				requestId: randomUUID(),
			})
		).draft;
		const settings = parseConfiguration("settings", initial.source);
		const marker = mediaMarker(image.id);
		settings.desk = { ...settings.desk, icon: marker };
		const saved = (
			await f.drafts.save(owner, initial.id, {
				requestId: randomUUID(),
				revision: initial.revision,
				source: serializeConfiguration(settings),
			})
		).draft;
		assert.equal(
			parseConfiguration("settings", saved.source).desk?.icon,
			marker,
		);
		await assert.rejects(f.drafts.get(saved.id, owner + 1), { status: 404 });
		await assert.rejects(f.media.get(owner + 1, image.id), { status: 404 });
		const baseline = await f.releases.current();

		const input = {
			draftId: saved.id,
			revision: saved.revision,
			targetId: f.target.id,
		};
		const diff = await f.jobs.diff(owner, input);
		const preview = await f.jobs.create(owner, {
			...input,
			requestId: randomUUID(),
			kind: "preview",
			base: diff.base,
			mediaConfirm: diff.mediaConfirm,
		});
		await f.jobs.idle();
		const previewJob = await f.jobs.get(owner, preview.id);
		assert.equal(
			previewJob.status,
			"succeeded",
			previewJob.error ?? "Preview job failed",
		);
		await assert.rejects(f.jobs.get(owner + 1, preview.id), { status: 404 });
		assert.equal(await f.releases.current(), baseline);

		const manifest = configurationPaths.settings;
		const previewSource = await readFile(
			join(f.jobs.directory(preview.id), "input", manifest),
			"utf8",
		);
		const previewIcon = parseConfiguration("settings", previewSource).desk
			?.icon;
		assert.ok(previewIcon?.startsWith("/__admin_media/"));
		assert.doesNotMatch(previewSource, /\/__managed-media\//u);
		const previewPath = "/api/previews/" + preview.id + previewIcon;
		assert.equal((await fetch(f.config.origin + previewPath)).status, 401);
		const session = await f.auth.login("preview", "preview", "");
		assert.ok(session);
		const previewReply = await fetch(f.config.origin + previewPath, {
			headers: { cookie: "dc_admin_local=" + session.token },
		});
		assert.equal(previewReply.status, 200);
		assert.equal(
			previewReply.headers.get("cache-control"),
			"no-store, private",
		);
		assert.match(previewReply.headers.get("content-type") ?? "", /^image\//u);
		assert.ok((await previewReply.arrayBuffer()).byteLength > 0);

		const ready = await f.jobs.diff(owner, input);
		const publish = await f.jobs.create(owner, {
			...input,
			requestId: randomUUID(),
			kind: "publish",
			base: ready.base,
			confirm: f.target.fingerprint,
			mediaConfirm: ready.mediaConfirm,
		});
		await f.jobs.idle();
		const completed = await f.jobs.get(owner, publish.id);
		assert.equal(
			completed.status,
			"succeeded",
			completed.error ?? "Publication job failed",
		);
		const candidate = await command(
			"git",
			["--git-dir", f.target.remote, "show", "master:" + manifest],
			f.root,
		);
		assert.match(
			parseConfiguration("settings", candidate).desk?.icon ?? "",
			/^https:\/\/article\.example\.invalid\//u,
		);
		assert.doesNotMatch(
			candidate,
			/\/__(?:managed-media|admin_media)\/|\/api\/library\//u,
		);
		assert.equal((await f.drafts.get(saved.id, owner)).source, saved.source);
	} finally {
		await new Promise<void>((resolve) => api.close(() => resolve()));
		await f.jobs.close();
		await f.media.close();
		await f.db.close();
	}
});
