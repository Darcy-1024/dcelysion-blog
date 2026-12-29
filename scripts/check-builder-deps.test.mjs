import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	BUILDER_DEP_DIR,
	BUILDER_DEP_FILES,
	checkBuilderDeps,
} from "./check-builder-deps.mjs";

test("checkBuilderDeps passes for the current repository", async () => {
	const mismatches = await checkBuilderDeps(process.cwd());
	assert.deepEqual(mismatches, []);
});

test("checkBuilderDeps detects drifted lockfile bytes", async () => {
	const dir = await mkdtemp(path.join(os.tmpdir(), "builder-deps-"));
	try {
		await mkdir(path.join(dir, BUILDER_DEP_DIR), { recursive: true });
		for (const file of BUILDER_DEP_FILES) {
			await writeFile(path.join(dir, file), `root:${file}\n`);
			await writeFile(
				path.join(dir, BUILDER_DEP_DIR, file),
				file === "pnpm-lock.yaml" ? "drifted\n" : `root:${file}\n`,
			);
		}
		const mismatches = await checkBuilderDeps(dir);
		assert.deepEqual(
			mismatches.map((item) => item.file),
			["pnpm-lock.yaml"],
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
