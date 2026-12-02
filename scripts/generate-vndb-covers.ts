import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { siteConfig } from "../src/config";
import type { VndbUlistEntry } from "../src/types/vndb";
import { externalSources } from "../src/config/externalSources";
import { fetchVndbItems } from "./external/sync";

const OUTPUT_DIR = "public/vndb-covers";
const COVER_WIDTH = 400;
const CONCURRENCY = 4;

async function exists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function downloadCover(item: VndbUlistEntry): Promise<boolean> {
	const remoteUrl = item.vn?.image?.thumbnail || item.vn?.image?.url;
	if (!remoteUrl) return false;

	const localPath = path.join(OUTPUT_DIR, `${item.id}.webp`);
	if (await exists(localPath)) return false;

	try {
		const response = await fetch(remoteUrl, {
			signal: AbortSignal.timeout(20000),
		});
		if (!response.ok) {
			console.warn(
				`[VNDB] Cover download failed ${item.id}: HTTP ${response.status}`,
			);
			return false;
		}
		const buffer = Buffer.from(await response.arrayBuffer());
		await sharp(buffer)
			.rotate()
			.resize({ width: COVER_WIDTH, withoutEnlargement: true })
			.webp({ quality: 82, effort: 4 })
			.toFile(localPath);
		return true;
	} catch (error) {
		console.warn(`[VNDB] Cover processing failed ${item.id}:`, error);
		return false;
	}
}

async function mapLimit<T>(
	items: T[],
	limit: number,
	worker: (item: T, index: number) => Promise<boolean>,
): Promise<boolean[]> {
	const results: boolean[] = new Array(items.length);
	let index = 0;
	const workers = Array.from(
		{ length: Math.min(limit, items.length) },
		async () => {
			while (index < items.length) {
				const current = index;
				index += 1;
				results[current] = await worker(items[current], current);
			}
		},
	);
	await Promise.all(workers);
	return results;
}

async function main() {
	if (!siteConfig.pages.vndb) {
		console.log("[VNDB] Page not enabled, skipping cover download");
		return;
	}

	const config = externalSources.vndb;
	const userId = config?.userId?.trim();
	if (!userId || userId === "you-user-id") {
		console.log("[VNDB] User ID not configured, skipping cover download");
		return;
	}
	if (!config?.downloadCovers) {
		console.log("[VNDB] downloadCovers is off, skipping cover download");
		return;
	}

	await fs.mkdir(OUTPUT_DIR, { recursive: true });
	const items = await fetchVndbItems(userId);
	const results = await mapLimit(items, CONCURRENCY, async (item, index) => {
		const result = await downloadCover(item);
		if (index % 5 === 0 || index === items.length - 1) {
			console.log(
				`[VNDB] Cover progress ${index + 1}/${items.length} (${item.id})`,
			);
		}
		return result;
	});
	const downloaded = results.filter(Boolean).length;
	const skipped = results.length - downloaded;
	console.log(
		`[VNDB] Cover processing done: ${results.length} items total, ${downloaded} downloaded, ${skipped} cached`,
	);
}

main();
