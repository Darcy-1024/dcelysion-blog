import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

test("the release size CLI ignores an invalid comparison cache but still validates the current archive", async (t) => {
	const cwd = await mkdtemp(join(tmpdir(), "release-cache-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const sha = "a".repeat(40);
	const folder = join(cwd, "cache", `public-${sha}`);
	const history = join(cwd, "cache", "release-size");
	const baseline = join(history, "directories.json");
	const archive = join(cwd, "blog-public.tar.gz");
	await mkdir(folder, { recursive: true });
	await mkdir(history);
	await writeFile(baseline, "{}");
	await writeFile(archive, gzipSync("fixture"));
	await writeFile(
		join(folder, "manifest.json"),
		JSON.stringify({
			files: [{ path: "posts/index.html", bytes: 123 }],
		}),
	);
	const run = () =>
		promisify(execFile)(
			process.execPath,
			[fileURLToPath(new URL("./check-release-size.mjs", import.meta.url))],
			{
				cwd,
				env: { ...process.env, GITHUB_SHA: sha, GITHUB_STEP_SUMMARY: "" },
			},
		);
	const result = await run();
	assert.match(result.stderr, /忽略格式无效/);
	assert.match(result.stdout, /首次记录/);
	assert.deepEqual(JSON.parse(await readFile(baseline, "utf8")), {
		sha,
		totals: { posts: 123 },
	});
	assert.match((await run()).stdout, /与缓存构建/);
	await writeFile(archive, "invalid");
	await assert.rejects(run());
});
