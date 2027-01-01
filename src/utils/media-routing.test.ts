import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { defaultMediaPolicy, type PublicMedia } from "./media-contract";
import { MediaRouter } from "./media-routing";

const capacityUrl = "https://tencent.example/media/capacity";
const storageKey = "dcelysion.media.route.v1";
const flac: PublicMedia = {
	id: "track",
	variant: "original",
	key: "track.flac",
	mime: "audio/flac",
	size: 1024,
	sha256: "a".repeat(64),
	defaultUrl: "https://r2.example/track.flac",
	sources: {
		r2: "https://r2.example/track.flac",
		tencent: "https://tencent.example/track.flac",
	},
};
const largeMp3: PublicMedia = {
	...flac,
	id: "large-mp3",
	key: "large.mp3",
	mime: "audio/mpeg",
	size: 4 * 1024 * 1024,
	defaultUrl: "https://r2.example/large.mp3",
	sources: {
		r2: "https://r2.example/large.mp3",
		tencent: "https://tencent.example/large.mp3",
	},
};
const smallAudio: PublicMedia = {
	...largeMp3,
	id: "small-mp3",
	key: "small.mp3",
	size: 4 * 1024 * 1024 - 1,
	defaultUrl: "https://r2.example/small.mp3",
	sources: {
		r2: "https://r2.example/small.mp3",
		tencent: "https://tencent.example/small.mp3",
	},
};
const allowed = () =>
	Response.json({ allowed: true, expiresAt: Date.now() + 20_000 });

function fixture(
	cached: {
		manual?: boolean;
		tencentExpiresAt?: number;
		tencentAllowed?: boolean;
	},
	respond: () => Response | Promise<Response> = allowed,
) {
	const storage = new Map([
		[
			storageKey,
			JSON.stringify({
				version: 1,
				phase: "ready",
				preferred: "tencent",
				...cached,
			}),
		],
	]);
	const requests: string[] = [];
	const router = new MediaRouter(
		{
			version: 1,
			snapshot: "test",
			capacityUrl,
			entries: [flac, largeMp3, smallAudio],
		},
		{ ...defaultMediaPolicy, enabled: true },
		{
			getItem: (key) => storage.get(key) ?? null,
			setItem: (key, value) => void storage.set(key, value),
		},
		async (url) => {
			requests.push(String(url));
			return respond();
		},
	);
	return { router, requests, storage };
}

test("auto routes lossless and large audio to Tencent when Tencent is preferred", () => {
	const { router, requests } = fixture({
		tencentExpiresAt: Date.now() + 20_000,
	});
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "tencent");
	assert.equal(router.attempt(largeMp3.defaultUrl).activeSource, "tencent");
	assert.equal(router.attempt(smallAudio.defaultUrl).activeSource, "tencent");
	assert.deepEqual(requests, []);
});

test("omitting capacityUrl treats Tencent CDN as available without capacity requests", async () => {
	const requests: string[] = [];
	const router = new MediaRouter(
		{
			version: 1,
			snapshot: "test",
			entries: [flac, largeMp3],
		},
		{ ...defaultMediaPolicy, enabled: true, mode: "tencent" },
		undefined,
		async (url) => {
			requests.push(String(url));
			throw new Error("unexpected capacity request");
		},
	);
	assert.equal(router.hasTencentCapacity, true);
	assert.equal(router.capacityUnavailable, false);
	assert.equal(await router.start(), "tencent");
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "tencent");
	assert.equal(router.attempt(largeMp3.defaultUrl).activeSource, "tencent");
	assert.deepEqual(requests, []);
});

test("a verified healthy backup bypasses a failed probe host, not other buckets or manual choices", async () => {
	const bytes = new Uint8Array([1, 2, 3]);
	const probe = {
		...flac,
		id: "probe",
		mime: "image/webp",
		size: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		defaultUrl: "https://r2.example/probe.webp",
		sources: {
			r2: "https://r2.example/probe.webp",
			tencent: "https://tencent.example/probe.webp",
		},
	};
	const other = {
		...largeMp3,
		defaultUrl: "https://other.example/song.mp3",
		sources: { ...largeMp3.sources, r2: "https://other.example/song.mp3" },
	};
	let brokenBackup = false;
	let cached = "";
	const storage = {
		getItem: () => cached,
		setItem: (_key: string, value: string) => {
			cached = value;
		},
	};
	const router = new MediaRouter(
		{
			version: 1,
			snapshot: "test",
			capacityUrl,
			entries: [probe, flac, other],
			probe: { id: probe.id, variant: probe.variant },
		},
		{ ...defaultMediaPolicy, enabled: true },
		storage,
		async (url) => {
			if (url === capacityUrl) return allowed();
			if (url === probe.sources.r2) throw new Error("offline");
			assert.equal(url, probe.sources.tencent);
			return new Response(brokenBackup ? new Uint8Array(3) : bytes, {
				headers: {
					"content-type": probe.mime,
				},
			});
		},
	);
	await router.start();
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "tencent");
	assert.equal(router.attempt(other.defaultUrl).activeSource, "r2");
	const restored = new MediaRouter(router.manifest, router.policy, storage);
	assert.equal(restored.attempt(flac.defaultUrl).activeSource, "tencent");
	assert.equal(restored.attempt(other.defaultUrl).activeSource, "r2");
	router.updateEntries([flac, other]);
	await router.start(true);
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "tencent");
	await router.selectSource("r2");
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "r2");
	brokenBackup = true;
	await router.start(true);
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "r2");
});

test("distinct CDN failures cool automatic loads without changing active or forced routes", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { router } = fixture({});
	delete router.manifest.capacityUrl;
	const active = router.attempt(smallAudio.defaultUrl);
	for (let i = 0; i < 2; i++)
		assert.equal(router.attempt(flac.defaultUrl).backup(), flac.sources.r2);
	assert.equal(
		router.attempt(largeMp3.defaultUrl).backup(),
		largeMp3.sources.r2,
	);
	assert.equal(router.preferred, "tencent");
	assert.equal(active.url, smallAudio.sources.tencent);
	assert.equal(router.attempt(smallAudio.defaultUrl).activeSource, "r2");
	assert.equal(
		router.attempt(flac.defaultUrl, { forceSource: "tencent" }).activeSource,
		"tencent",
	);
	now += 30_000;
	assert.equal(router.attempt(smallAudio.defaultUrl).activeSource, "tencent");
	await router.selectSource("tencent");
	router.attempt(largeMp3.defaultUrl).backup();
	router.attempt(flac.defaultUrl).backup();
	assert.equal(router.attempt(smallAudio.defaultUrl).activeSource, "tencent");
});

test("manual Tencent preference uses the valid permit for FLAC and persists separately", async () => {
	const { router, requests, storage } = fixture({});
	assert.equal(await router.selectSource("tencent"), "tencent");
	assert.equal(router.manual, true);
	assert.equal(router.attempt(flac.defaultUrl).url, flac.sources.tencent);
	const saved = JSON.parse(storage.get(storageKey) ?? "{}");
	assert.equal(saved.manual, true);
	assert.ok(saved.tencentExpiresAt > Date.now());
	assert.deepEqual(requests, [capacityUrl]);
});

test("expired and legacy permits fall back synchronously and refresh without probes", async () => {
	for (const cached of [
		{ manual: true, tencentExpiresAt: Date.now() - 1 },
		{ tencentAllowed: true },
	]) {
		const { router, requests } = fixture(cached);
		assert.equal(router.preferred, "tencent");
		assert.equal(router.attempt(flac.defaultUrl).activeSource, "r2");
		const pending = router.refreshCapacity();
		assert.equal(pending, router.refreshCapacity(true));
		assert.equal(await pending, true);
		assert.equal(router.attempt(flac.defaultUrl).activeSource, "tencent");
		assert.deepEqual(requests, [capacityUrl]);
	}
});

test("denials and failures cool down for 30 seconds without changing preference", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	for (const respond of [
		() => Response.json({ allowed: false }),
		() => Promise.reject(new Error("connection failed")),
	]) {
		const { router, requests } = fixture({ manual: true }, respond);
		assert.equal(await router.refreshCapacity(), false);
		for (let i = 0; i < 3; i++) router.attempt(flac.defaultUrl);
		now += 29_999;
		assert.equal(await router.refreshCapacity(), false);
		assert.equal(router.preferred, "tencent");
		assert.deepEqual(requests, [capacityUrl]);
		now += 1;
		assert.equal(await router.refreshCapacity(), false);
		assert.deepEqual(requests, [capacityUrl, capacityUrl]);
	}
});

test("backup updates the active source once and only before playback", (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { router } = fixture({ tencentExpiresAt: now + 20_000 });
	const attempt = router.attempt(flac.defaultUrl, { forceSource: "r2" });
	assert.equal(attempt.activeSource, "r2");
	assert.equal(attempt.backup(), flac.sources.tencent);
	assert.equal(attempt.activeSource, "tencent");
	assert.equal(attempt.backup(), undefined);
	const played = router.attempt(flac.defaultUrl, { forceSource: "r2" });
	played.played = true;
	assert.equal(played.backup(), undefined);
	const expired = router.attempt(flac.defaultUrl, { forceSource: "r2" });
	now += 20_000;
	assert.equal(expired.backup(), undefined);
});

test("forceSource overrides routing without changing preference or bypassing capacity", async () => {
	const { router, requests } = fixture({
		tencentExpiresAt: Date.now() + 20_000,
	});
	assert.equal(
		router.attempt(flac.defaultUrl, { forceSource: "tencent" }).activeSource,
		"tencent",
	);
	assert.equal(
		router.attempt(smallAudio.defaultUrl, { forceSource: "r2" }).activeSource,
		"r2",
	);
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "tencent");
	assert.equal(router.manual, false);
	assert.deepEqual(requests, []);

	const denied = fixture({}, () => Response.json({ allowed: false }));
	assert.equal(
		denied.router.attempt(flac.defaultUrl, { forceSource: "tencent" })
			.activeSource,
		"r2",
	);
	assert.equal(await denied.router.refreshCapacity(), false);
});

test("capacityUnavailable only flags active denial cooldowns and manual Tencent selection bypasses cooldown", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	let allow = false;
	const { router, requests } = fixture(
		{ manual: true, tencentExpiresAt: now + 10_000 },
		() =>
			allow
				? Response.json({ allowed: true, expiresAt: now + 10_000 })
				: Response.json({ allowed: false }),
	);
	assert.equal(router.capacityUnavailable, false);
	assert.equal(router.wantsTencent(flac.defaultUrl), true);

	// Natural permit expiry is not a capacity outage.
	now += 10_001;
	assert.equal(router.hasTencentCapacity, false);
	assert.equal(router.capacityUnavailable, false);

	// Explicit denial enters cooldown and marks capacity unavailable.
	assert.equal(await router.refreshCapacity(), false);
	assert.equal(router.capacityUnavailable, true);
	assert.deepEqual(requests, [capacityUrl]);

	// Explicit manual Tencent selection forces a fresh check even during cooldown.
	allow = true;
	assert.equal(await router.selectSource("tencent"), "tencent");
	assert.equal(router.hasTencentCapacity, true);
	assert.equal(router.capacityUnavailable, false);
	assert.deepEqual(requests, [capacityUrl, capacityUrl]);
});

test("indexed FLAC keeps old lookups, active requests and COS fallback intact", () => {
	const digest = "b".repeat(64);
	const key = "tracks/fixture.flac";
	const stable = `https://music.dcelysion.cn/${key}`;
	const suffix = `${digest}/fixture.flac`;
	const cos = `https://media-tx.dcelysion.cn/media/objects/verified/${suffix}`;
	const replacement = {
		key: `tracks/seektable-v1/${suffix}`,
		sha256: digest,
		size: 1234,
	};
	const indexed = `https://music.dcelysion.cn/${replacement.key}`;
	const entry: PublicMedia = {
		...flac,
		key,
		defaultUrl: stable,
		sources: { r2: stable, tencent: cos },
	};
	const router = new MediaRouter(
		{ version: 1, snapshot: "fixture", entries: [entry] },
		{ ...defaultMediaPolicy, enabled: true },
	);
	const active = router.attempt(stable);
	router.updateEntries([entry], { track: replacement });
	assert.equal(active.url, stable);
	assert.equal(router.attempt(stable).url, indexed);
	assert.equal(router.startedAttempt(stable).activeSource, "r2");
	assert.equal(router.startedAttempt(indexed).activeSource, "r2");
	assert.equal(router.attempt(stable).backup(), cos);
	assert.equal(
		router.attempt(cos, { forceSource: "tencent" }).backup(),
		indexed,
	);
	assert.equal(entry.sources.r2, stable);
	for (const invalid of [
		{ size: 0 },
		{ key: "tracks/../bad.flac" },
		{ sha256: "a".repeat(64) },
	]) {
		router.updateEntries([entry], { track: { ...replacement, ...invalid } });
		assert.equal(router.attempt(stable).url, stable);
	}
	router.updateEntries([entry]);
	assert.equal(router.attempt(stable).url, stable);
	assert.equal(router.entry(indexed), undefined);
});
