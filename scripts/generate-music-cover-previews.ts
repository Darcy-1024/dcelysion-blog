import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { musicManifestSchema } from "../src/config/contracts/manifests";
import music from "../src/config/manifests/music.json";
import { musicCoverPreviewPath } from "../src/utils/music-cover-preview";

// Offline only. Read just the published cover images, never the audio URLs.
const { tracks, coverPalettes } = musicManifestSchema.parse(music);
const covers = new Set(
	tracks.flatMap((t) => (!t.removed && t.cover ? [t.cover] : [])),
);
const pending = Array.from(covers).filter((url) =>
	/^https:\/\/music\.dcelysion\.cn\/covers\/[\w-]+\.(avif|jpe?g|webp)$/i.test(
		url,
	),
);
await mkdir("public/images/external/music", { recursive: true });
let generated = 0;
async function worker() {
	for (let url = pending.pop(); url; url = pending.pop()) {
		const hash = coverPalettes?.[url]?.fingerprint;
		const path = musicCoverPreviewPath(hash);
		if (!path || existsSync(`public${path}`)) continue;
		try {
			const response = await fetch(url, {
				redirect: "error",
				signal: AbortSignal.timeout(25_000),
			});
			if (
				!response.ok ||
				!response.headers.get("content-type")?.startsWith("image/")
			)
				throw new Error(`Unexpected cover response: ${response.status}`);
			const bytes = Buffer.from(await response.arrayBuffer());
			if (createHash("sha256").update(bytes).digest("hex") !== hash)
				throw new Error("Cover differs from its verified palette");
			const preview = await sharp(bytes)
				.autoOrient()
				.resize(480, 480, { fit: "inside", withoutEnlargement: true })
				.webp({ quality: 78 })
				.toBuffer();
			await writeFile(`public${path}`, preview, { flag: "wx" });
			generated++;
		} catch (error) {
			console.error(url, error);
			process.exitCode = 1;
		}
	}
}
await Promise.all(Array.from({ length: 5 }, worker));
console.log(
	`Generated ${generated} previews for ${covers.size} distinct covers.`,
);
