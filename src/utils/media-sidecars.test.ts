import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePublicMediaManifest } from "./media-contract";

test("music sidecars require matching MIME, public bucket, path and extension", () => {
	const parse = (key: string, mime: string, origin = "music", path = key) => {
		const r2 = `https://${origin}.dcelysion.cn/${path}`;
		return parsePublicMediaManifest({
			version: 1,
			snapshot: "fixture",
			entries: [
				{
					id: "sidecar",
					key,
					mime,
					variant: "original",
					size: 64,
					sha256: "a".repeat(64),
					defaultUrl: r2,
					sources: {
						r2,
						tencent: "https://media-tx.dcelysion.cn/media/objects/fixture",
					},
				},
			],
		});
	};
	for (const [key, mime] of [
		["motion/song.v2.bin", "application/octet-stream"],
		["lyrics/song.ttml", "application/ttml+xml"],
	]) {
		assert.equal(parse(key, mime).entries.length, 1);
		assert.throws(() => parse(key, mime, "gallery"));
		assert.throws(() => parse(key, mime, "music", "other/" + key));
		assert.throws(() => parse("other/" + key, mime));
		assert.throws(() => parse(key + ".txt", mime));
		assert.throws(() => parse(key, "application/json"));
	}
});
