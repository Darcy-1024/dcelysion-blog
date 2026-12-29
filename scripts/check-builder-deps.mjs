import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUILDER_DEP_FILES = [
	"package.json",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
];

export const BUILDER_DEP_DIR = path.join(
	"deploy",
	"github-actions-builder",
	"dependencies",
);

export async function checkBuilderDeps(rootDir = process.cwd()) {
	const mismatches = [];
	for (const file of BUILDER_DEP_FILES) {
		const rootPath = path.join(rootDir, file);
		const builderPath = path.join(rootDir, BUILDER_DEP_DIR, file);
		const [rootBuf, builderBuf] = await Promise.all([
			readFile(rootPath),
			readFile(builderPath),
		]);
		if (!rootBuf.equals(builderBuf)) {
			mismatches.push({ file, rootPath, builderPath });
		}
	}
	return mismatches;
}

const isMain =
	process.argv[1] &&
	path.resolve(process.argv[1]) ===
		path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
	const mismatches = await checkBuilderDeps();
	if (mismatches.length > 0) {
		console.error(
			`Isolated builder dependency files are out of sync with repo root: ${mismatches
				.map((item) => item.file)
				.join(", ")}`,
		);
		console.error(
			`Sync them into ${BUILDER_DEP_DIR} before committing dependency changes.`,
		);
		process.exitCode = 1;
	} else {
		console.log(
			`Isolated builder dependencies match repo root (${BUILDER_DEP_FILES.join(", ")}).`,
		);
	}
}
