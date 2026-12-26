import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
	maximumReleaseArchiveBytes,
	maximumReleaseExpandedBytes,
} from "./blog-route-contract.mjs";
import { directorySizes, measureRelease } from "./release-size.mjs";

test("shared releases allow 1 GiB compressed and 2 GiB expanded", () => {
	assert.equal(maximumReleaseArchiveBytes, 1024 ** 3);
	assert.equal(maximumReleaseExpandedBytes, 2 * 1024 ** 3);
});

test("compressed and expanded limits include equality and stop highly compressible archives", async (t) => {
	const folder = await mkdtemp(join(tmpdir(), "release-budget-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const archive = join(folder, "payload.gz");
	const expanded = 100000;
	const bytes = gzipSync(Buffer.alloc(expanded));
	const compressed = bytes.length;
	await writeFile(archive, bytes);
	assert.deepEqual(
		await measureRelease(archive, {
			compressedLimit: compressed,
			expandedLimit: expanded,
		}),
		{ compressed, expanded },
	);
	await assert.rejects(
		measureRelease(archive, { compressedLimit: compressed - 1 }),
		/RELEASE_SIZE_LIMIT/,
	);
	await assert.rejects(
		measureRelease(archive, { expandedLimit: expanded - 1 }),
		/RELEASE_EXPANDED_SIZE_LIMIT/,
	);
	await writeFile(archive, bytes.subarray(0, -5));
	await assert.rejects(measureRelease(archive));
});
test("directory totals count each reviewed payload file once", () => {
	assert.deepEqual(
		directorySizes([
			{ path: "_astro/a", bytes: 1 },
			{ path: "_astro/b/c", bytes: 2 },
			{ path: "index.html", bytes: 9 },
		]),
		{ _astro: 3, "(root)": 9 },
	);
});
