import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { glob } from "glob";
import { resolveSiteRoot } from "./site-root";

const MIB = 1024 ** 2;
const BUDGET_MIB = {
	MISANS: 14.5,
	WENKAI: 0.94,
	TOTAL: 16,
} as const;

export async function checkFontsBudget(
	siteRoot: string = resolveSiteRoot(),
): Promise<void> {
	const options = { cwd: siteRoot, nodir: true, posix: true } as const;
	const publishedFonts = await glob("**/*.woff2", options);
	if (publishedFonts.length === 0)
		throw new Error(`No WOFF2 files found in ${siteRoot}`);

	const assets = new Set(publishedFonts);
	const ownership = new Map<string, Set<string>>();
	const origin = "https://font-assets.invalid";
	// Astro and the subsetter hash asset names; the emitted font-face rules define their ownership.
	for (const file of await glob("**/*.{css,html}", options)) {
		const content = await readFile(join(siteRoot, file), "utf8");
		for (const [face] of content.matchAll(/@font-face\s*\{[^{}]*\}/gi)) {
			const family = /font-family\s*:\s*([^;}]+)/i
				.exec(face)?.[1]
				.trim()
				.replace(/["']/g, "")
				.toLowerCase()
				.replace(/-[a-f\d]{16}$/, "");
			if (!family) continue;
			for (const [, src] of face.matchAll(
				/url\(\s*["']?([^"'\s)]+\.woff2)["']?\s*\)/gi,
			)) {
				const url = new URL(src, `${origin}/${file}`);
				const asset = url.pathname.slice(1);
				if (url.origin !== origin || !assets.has(asset)) continue;
				const families = ownership.get(asset) ?? new Set<string>();
				families.add(family);
				ownership.set(asset, families);
			}
		}
	}

	const bytes = { MISANS: 0, WENKAI: 0, TOTAL: 0 };
	const unknown: string[] = [];
	for (const file of publishedFonts) {
		const families = ownership.get(file);
		const size = (await stat(join(siteRoot, file))).size;
		const kinds = new Set(
			[...(families ?? [])].map((family) =>
				family === "misans vf" || family === "misans"
					? "MISANS"
					: family === "lxgw wenkai"
						? "WENKAI"
						: /^(?:katex_[a-z0-9]+|jetbrains mono|zen maru gothic|inter)$/.test(
									family,
								)
							? "OTHER"
							: undefined,
			),
		);
		if (kinds.size !== 1 || kinds.has(undefined)) {
			unknown.push(file);
			continue;
		}
		if (kinds.has("MISANS")) bytes.MISANS += size;
		if (kinds.has("WENKAI")) bytes.WENKAI += size;
		bytes.TOTAL += size;
	}
	if (unknown.length)
		throw new Error(`Unassigned WOFF2 assets: ${unknown.join(", ")}`);

	const failures: string[] = [];
	const labels = {
		MISANS: "MiSans",
		WENKAI: "LXGW WenKai",
		TOTAL: "Total WOFF2",
	} as const;
	for (const key of ["MISANS", "WENKAI", "TOTAL"] as const) {
		const env = `FONT_BUDGET_${key}_MIB`;
		const mib = Number(process.env[env] ?? BUDGET_MIB[key]);
		if (!Number.isFinite(mib) || mib <= 0)
			throw new Error(`${env} must be a positive MiB value`);
		const limit = Math.floor(mib * MIB);
		const actual = bytes[key];
		console.log(
			`[check-fonts] ${labels[key]}: ${actual} bytes / ${limit} bytes`,
		);
		if (!actual) failures.push(`${labels[key]} is missing or empty`);
		if (actual > limit)
			failures.push(
				`${labels[key]}: ${actual} bytes exceeds ${limit} bytes by ${actual - limit} bytes`,
			);
	}
	if (failures.length) throw new Error(failures.join("\n"));
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	checkFontsBudget().catch((error: Error) => {
		console.error(`[check-fonts] ${error.message}`);
		process.exit(1);
	});
}
