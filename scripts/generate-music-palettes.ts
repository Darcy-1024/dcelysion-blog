import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { musicManifestSchema } from "../src/config/contracts/manifests";
import {
	type CoverPaletteRecord,
	extractCoverPaletteFromRgba,
	normalizeCoverKey,
	PALETTE_ALGORITHM_VERSION,
} from "../src/utils/color/palette";

const manifestPath = new URL(
	"../src/config/manifests/music.json",
	import.meta.url,
);
const publicPath = fileURLToPath(new URL("../public/", import.meta.url));

function isInside(root: string, path: string): boolean {
	const fromRoot = relative(root, path);
	return (
		!!fromRoot &&
		!isAbsolute(fromRoot) &&
		fromRoot !== ".." &&
		!fromRoot.startsWith(`..${sep}`)
	);
}

async function readCover(key: string): Promise<Buffer> {
	if (key.startsWith("/")) {
		const root = await realpath(publicPath);
		const path = resolve(
			root,
			decodeURIComponent(key.split("?", 1)[0].slice(1)),
		);
		if (!isInside(root, path)) throw new Error("Cover path is outside public/");
		const actual = await realpath(path);
		if (!isInside(root, actual))
			throw new Error("Cover path resolves outside public/");
		return readFile(actual);
	}
	const response = await fetch(key, { signal: AbortSignal.timeout(30000) });
	if (!response.ok)
		throw new Error(`Cover download failed: HTTP ${response.status}`);
	return Buffer.from(await response.arrayBuffer());
}

async function main() {
	const force = process.argv.includes("--force");
	const original = await readFile(manifestPath, "utf8");
	const manifest = musicManifestSchema.parse(JSON.parse(original));
	const covers = new Set<string>();
	for (const { cover, removed } of manifest.tracks) {
		const key = normalizeCoverKey(cover ?? "");
		if (!removed && key) covers.add(key);
	}

	const coverPalettes = { ...manifest.coverPalettes };
	for (const key of covers) {
		try {
			const bytes = await readCover(key);
			const fingerprint = createHash("sha256").update(bytes).digest("hex");
			const previous = coverPalettes[key];
			const cached =
				!force &&
				previous?.fingerprint === fingerprint &&
				previous.algorithmVersion === PALETTE_ALGORITHM_VERSION &&
				previous.blurDataUrl;
			if (!cached) {
				const source = sharp(bytes).autoOrient().toColourspace("srgb");
				const [pixels, blur] = await Promise.all([
					source
						.clone()
						.resize(64, 64, { fit: "fill" })
						.ensureAlpha()
						.raw()
						.toBuffer(),
					source
						.clone()
						.resize(48, 48, { fit: "cover" })
						.blur(3)
						.webp({ quality: 45 })
						.toBuffer(),
				]);
				const generated = extractCoverPaletteFromRgba(pixels, 64, 64);
				if (!generated) throw new Error("Cover contains no visible pixels");
				const record: CoverPaletteRecord = {
					fingerprint,
					algorithmVersion: PALETTE_ALGORITHM_VERSION,
					blurDataUrl: `data:image/webp;base64,${blur.toString("base64")}`,
					generated,
					...(previous?.override ? { override: previous.override } : {}),
				};
				coverPalettes[key] = record;
			}
			const { generated, blurDataUrl } = coverPalettes[key];
			console.log(
				`${key} (${cached ? "cached" : "generated"}, blurDataUrl ${Buffer.byteLength(blurDataUrl ?? "")} B) ${JSON.stringify(generated)}`,
			);
		} catch (error) {
			throw new Error(`Unable to process cover ${key}`, { cause: error });
		}
	}
	if (
		JSON.stringify(coverPalettes) !==
		JSON.stringify(manifest.coverPalettes ?? {})
	) {
		const next = { ...manifest, coverPalettes };
		musicManifestSchema.parse(next);
		if ((await readFile(manifestPath, "utf8")) !== original) {
			throw new Error("Music manifest changed during generation");
		}
		const json = JSON.stringify(next, null, "\t").replace(
			/("(?:dominant|secondary|accent|neutral)": )\[\n\t+([\d.]+),\n\t+([\d.]+),\n\t+([\d.]+)\n\t+\]/gu,
			"$1[$2, $3, $4]",
		);
		await writeFile(manifestPath, `${json}\n`, "utf8");
	}
	console.log(`Processed ${covers.size} unique covers`);
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
