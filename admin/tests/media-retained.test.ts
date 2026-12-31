import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MediaBudget } from "../server/media-budget.js";
import { createMediaEdge, readEdgeIndex } from "../server/media-edge.js";
import { listenLocal } from "./local-listener.js";

test("current and retained FLAC paths serve distinct immutable ranges", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "dc-retained-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const r2 = "https://music.dcelysion.cn/tracks/fixture.flac";
	const make = async (bytes: string) => {
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const localKey = `verified/${sha256}/测试 1.flac`;
		await mkdir(join(root, "verified", sha256), { recursive: true });
		await writeFile(join(root, localKey), bytes);
		return {
			id: "track",
			key: "tracks/fixture.flac",
			variant: "original" as const,
			sha256,
			localKey,
			mime: "audio/flac",
			size: bytes.length,
			defaultUrl: r2,
			sources: {
				r2,
				tencent: `https://media-tx.dcelysion.cn/media/objects/${encodeURI(localKey)}`,
			},
		};
	};
	const before = await make("old-bytes");
	const after = await make("new-bytes");
	const index = {
		version: 1 as const,
		snapshot: "test",
		entries: [after],
		retained: [before],
	};
	assert.throws(() => readEdgeIndex({ ...index, retained: [after] }));
	assert.throws(() =>
		readEdgeIndex({
			...index,
			retained: [{ ...before, localKey: after.localKey }],
		}),
	);
	const server = createServer(
		createMediaEdge({
			root,
			manifest: readEdgeIndex(index),
			enabled: true,
			concurrent: 2,
			bytesPerSecond: 0,
			budget: new MediaBudget(join(root, "journal"), 10000),
		}),
	);
	const { port } = await listenLocal(server);
	try {
		for (const [entry, expected] of [
			[before, "old"],
			[after, "new"],
		] as const) {
			const url = new URL(entry.sources.tencent);
			const result = await fetch(`http://127.0.0.1:${port}${url.pathname}`, {
				headers: { Range: "bytes=0-2" },
			});
			assert.equal(result.status, 206);
			assert.equal(await result.text(), expected);
		}
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
