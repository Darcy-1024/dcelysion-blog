import assert from "node:assert/strict";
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

test("auto sends lossless and large audio to R2 despite a Tencent preference", () => {
	const { router, requests } = fixture({
		tencentExpiresAt: Date.now() + 20_000,
	});
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "r2");
	assert.equal(router.attempt(largeMp3.defaultUrl).activeSource, "r2");
	assert.equal(router.attempt(smallAudio.defaultUrl).activeSource, "tencent");
	assert.deepEqual(requests, []);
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
		assert.equal(
			router.attempt(flac.defaultUrl).activeSource,
			cached.manual ? "tencent" : "r2",
		);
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
	const attempt = router.attempt(flac.defaultUrl);
	assert.equal(attempt.activeSource, "r2");
	assert.equal(attempt.backup(), flac.sources.tencent);
	assert.equal(attempt.activeSource, "tencent");
	assert.equal(attempt.backup(), undefined);
	const played = router.attempt(flac.defaultUrl);
	played.played = true;
	assert.equal(played.backup(), undefined);
	const expired = router.attempt(flac.defaultUrl);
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
	assert.equal(router.attempt(flac.defaultUrl).activeSource, "r2");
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
