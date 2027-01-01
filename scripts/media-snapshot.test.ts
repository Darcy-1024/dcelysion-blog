import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { refreshDistribution } from "../src/utils/media-client";
import {
	defaultMediaPolicy,
	parsePublicMediaManifest,
} from "../src/utils/media-contract";
import { MediaRouter } from "../src/utils/media-routing";
import { checkSnapshot, makeSnapshot } from "./media-snapshot";

const r2 = "https://music.dcelysion.cn/tracks/%E9%9B%AA%20a.flac";
const tx = "https://media-tx.dcelysion.cn/media/objects/";
const entry = {
	id: "track",
	key: "tracks/雪 a.flac",
	variant: "original" as const,
	mime: "audio/flac",
	sha256: "a".repeat(64),
	size: 4096,
	sources: { r2, tencent: `${tx}old` },
	defaultUrl: r2,
};
const current = {
	version: 1 as const,
	snapshot: "admin-legacy",
	entries: [entry],
	capacityUrl: "https://media-tx.dcelysion.cn/media/capacity",
};
const upgraded = {
	...current,
	snapshot: `public-${"c".repeat(64)}`,
	entries: [
		{
			...entry,
			sha256: "b".repeat(64),
			size: 4120,
			sources: { r2, tencent: `${tx}new` },
		},
	],
	capacityUrl: "https://evil.invalid/",
};

test("offline import checks reviewed bytes, coverage and drift without replacing policy", () => {
	const bytes = Buffer.from(JSON.stringify(upgraded));
	const hash = createHash("sha256").update(bytes).digest("hex");
	const build = makeSnapshot(bytes, hash, current, [r2]);
	const large = Buffer.from(
		JSON.stringify(upgraded) +
			" ".repeat(4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(upgraded))),
	);
	assert.doesNotThrow(() =>
		makeSnapshot(
			large,
			createHash("sha256").update(large).digest("hex"),
			current,
			[r2],
		),
	);
	const oversized = Buffer.concat([large, Buffer.from(" ")]);
	assert.throws(() =>
		makeSnapshot(
			oversized,
			createHash("sha256").update(oversized).digest("hex"),
			current,
			[r2],
		),
	);
	assert.equal(build.capacityUrl, current.capacityUrl);
	checkSnapshot(build);
	checkSnapshot(current);
	assert.throws(() => makeSnapshot(bytes, "0".repeat(64), current, [r2]));
	assert.throws(() => makeSnapshot(bytes, hash, current, [r2, "missing"]));
	assert.throws(() => checkSnapshot({ ...build, entries: [] }));
	assert.throws(() => checkSnapshot({ ...build, version: 2 }));
	assert.throws(() =>
		checkSnapshot({ ...build, probe: { id: "missing", variant: "preview" } }),
	);
});

test("invalid or incomplete refresh keeps offline routes, valid upgrades preserve active attempts", async (t) => {
	const router = new MediaRouter(structuredClone(current), {
		...defaultMediaPolicy,
		enabled: true,
	});
	const attempt = router.attempt(r2);
	let response = Response.error();
	t.mock.method(globalThis, "fetch", async () => response);
	for (response of [
		Response.error(),
		Response.json({ ...upgraded, version: 2 }),
		Response.json({ ...upgraded, snapshot: "" }),
		Response.json({ ...upgraded, entries: [] }),
		Response.json({ ...upgraded, entries: [{ ...entry, mime: "image/png" }] }),
		Response.json(upgraded, { status: 206 }),
		Response.json(upgraded, { headers: { "content-length": "4194305" } }),
		new Response(new Uint8Array(4194305), {
			headers: { "content-type": "application/json" },
		}),
	]) {
		await refreshDistribution(router);
		assert.equal(router.entry(r2)?.sources.tencent, entry.sources.tencent);
	}
	const text = JSON.stringify(upgraded);
	response = new Response(
		text + " ".repeat(4 * 1024 * 1024 - Buffer.byteLength(text)),
		{
			headers: { "content-type": "application/json" },
		},
	);
	await refreshDistribution(router);
	assert.equal(router.entry(r2)?.sources.tencent, `${tx}new`);
	assert.equal(attempt.entry?.sources.tencent, `${tx}old`);
	assert.equal(router.manifest.capacityUrl, current.capacityUrl);
});

test("URL identity, decoded aliases and immutable metadata are unambiguous", () => {
	const check = (override: object) =>
		parsePublicMediaManifest({
			...current,
			entries: [{ ...entry, ...override }],
		});
	check({ aliases: [{ url: "/a~%20b.webp", revision: "a".repeat(40) }] });
	for (const url of ["/a/%2e%2e/file", "/%5c/foo", "/%2Ffile", "/%ff"])
		assert.throws(() =>
			check({ aliases: [{ url, revision: "a".repeat(40) }] }),
		);
	assert.throws(() => check({ key: "unrelated.flac" }));
	assert.throws(() =>
		check({
			sources: { ...entry.sources, tencent: tx.replace(".cn/", ".cn:8443/") },
		}),
	);
	assert.throws(() =>
		parsePublicMediaManifest({
			...current,
			entries: [entry, { ...entry, id: "another", size: 10 }],
		}),
	);
});
