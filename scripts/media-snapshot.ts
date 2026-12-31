import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mediaDistributionSchema } from "../src/config/contracts/manifests";
import {
	type MediaDistribution,
	parsePublicMediaManifest,
} from "../src/utils/media-contract";

const digest = (value: string | Buffer) =>
	createHash("sha256").update(value).digest("hex");
const path = "src/config/manifests/media-distribution.json";
const limit = 2 * 1024 * 1024;

function checked(value: unknown): MediaDistribution {
	const manifest = mediaDistributionSchema.parse(value);
	parsePublicMediaManifest(manifest);
	const { probe } = manifest;
	if (
		probe &&
		!manifest.entries.some(
			(e) => e.id === probe.id && e.variant === probe.variant,
		)
	)
		throw new Error("Missing build probe");
	if (Buffer.byteLength(JSON.stringify(manifest)) > limit)
		throw new Error("Oversized media snapshot");
	return manifest;
}
function fingerprint(manifest: MediaDistribution) {
	return `build-${digest(JSON.stringify({ ...manifest, snapshot: "" }))}`;
}

export function makeSnapshot(
	input: Buffer,
	expected: string,
	previous: unknown,
	required: string[],
): MediaDistribution {
	if (input.length > limit || digest(input) !== expected)
		throw new Error("Unverified registration payload");
	const next = parsePublicMediaManifest(
		JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input)),
	);
	if (!/^public-[a-f0-9]{64}$/.test(next.snapshot) || !next.entries.length)
		throw new Error("Invalid public registration");
	const old = checked(previous);
	const urls = new Map(next.entries.map((e) => [e.sources.r2, e]));
	for (const url of required) {
		const entry = urls.get(url);
		if (entry?.variant !== "original" || !entry.mime.startsWith("audio/"))
			throw new Error(`Missing published playlist source ${url}`);
	}
	// The operator controls the probe and capacity endpoint even during import.
	const result = checked({ ...old, entries: next.entries });
	result.snapshot = fingerprint(result);
	return result;
}

export function checkSnapshot(input: unknown): void {
	const manifest = checked(input);
	// Admin candidates use their own revision-bound snapshot scheme.
	if (
		manifest.snapshot.startsWith("build-") &&
		manifest.snapshot !== fingerprint(manifest)
	)
		throw new Error("Media snapshot content has changed");
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const [source, expected] = process.argv.slice(2);
	const before = readFileSync(path);
	const current = JSON.parse(before.toString("utf8"));
	if (source) {
		const music = JSON.parse(
			readFileSync("src/config/manifests/music.json", "utf8"),
		);
		const required = music.tracks
			.filter((t: { removed?: boolean }) => !t.removed)
			.flatMap((t: { url: string; alacUrl?: string }) => [t.url, t.alacUrl])
			.filter((url?: string) => url?.startsWith("https://music.dcelysion.cn/"));
		const next = makeSnapshot(
			readFileSync(source),
			expected,
			current,
			required,
		);
		checkSnapshot(next);
		const temporary = `${path}.next`;
		writeFileSync(temporary, `${JSON.stringify(next, null, "\t")}\n`, {
			flag: "wx",
		});
		if (!readFileSync(path).equals(before))
			throw new Error("Concurrent media snapshot edit");
		renameSync(temporary, path);
		console.log(next.snapshot, next.entries.length, required.length);
	} else checkSnapshot(current);
}
