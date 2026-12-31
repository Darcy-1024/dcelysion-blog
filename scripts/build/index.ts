import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const stages = {
	prepare: [
		["--import", "tsx", "scripts/media-snapshot.ts"],
		["--import", "tsx", "scripts/generate-github-card-data.ts"],
		["--import", "tsx", "scripts/generate-lqips.ts"],
	],
	compile: [
		[
			fileURLToPath(import.meta.resolve("astro/package.json")).replace(
				/package\.json$/,
				"bin/astro.mjs",
			),
			"build",
			"--force",
		],
	],
	optimize: [
		["--import", "tsx", "scripts/prune-pio-assets.ts"],
		["--import", "tsx", "scripts/subset-fonts.ts"],
		["--import", "tsx", "scripts/minify-inline-scripts.ts"],
	],
	pagefind: [["--import", "tsx", "scripts/run-pagefind.ts"]],
	validate: [
		["--import", "tsx", "scripts/check-fonts.ts"],
		["--import", "tsx", "scripts/check-privacy-dist.ts"],
	],
	"prepare-sites": [["--import", "tsx", "scripts/prepare-sites-dist.ts"]],
	"finalize-release": [["scripts/finalize-blog-release.mjs"]],
};

for (const [stage, commands] of Object.entries(stages)) {
	console.log(`[build] ${stage}`);
	for (const args of commands) {
		const { error, signal, status } = spawnSync(process.execPath, args, {
			stdio: "inherit",
		});
		if (error) throw error;
		if (signal) throw new Error(`[build] ${stage} terminated by ${signal}`);
		if (status !== 0) process.exit(status ?? 1);
	}
}
