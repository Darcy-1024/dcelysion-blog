import { readFile } from "node:fs/promises";
import {
	type Configuration,
	type ConfigurationKind,
	configurationPaths,
	configurationReferences,
	parseConfiguration,
	serializeConfiguration,
} from "../shared/configuration.js";
import type { Draft } from "../shared/contracts.js";
import { type MediaPlan, mediaPositions } from "../shared/media.js";
import { DraftError, hash } from "./drafts.js";
import { safeFile } from "./executor.js";
import type { MediaService } from "./media.js";

const manifestDependencies = [
	"src/config/contracts/manifests.ts",
	"src/config/contracts/merge.ts",
	"src/config/manifest-adapters.ts",
] as const;
export const configurationDependencies = {
	music: ["src/config/musicConfig.ts", ...manifestDependencies],
	gallery: [
		"src/config/galleryConfig.ts",
		"src/config/backgroundWallpaper.ts",
		...manifestDependencies,
		"src/utils/gallery-utils.ts",
		"src/types/galleryConfig.ts",
		"src/constants/gallery-previews.json",
	],
	settings: [
		...manifestDependencies,
		"src/config/brand.ts",
		"src/config/contracts/desk.ts",
		"src/config/pageRegistry.ts",
		"src/config/profileConfig.ts",
		"src/config/navBarConfig.ts",
		"src/config/friendsConfig.ts",
		"src/config/sidebarConfig.ts",
		"src/config/commentConfig.ts",
		"src/config/announcementConfig.ts",
		"src/config/backgroundWallpaper.ts",
		"src/config/effectsConfig.ts",
		"src/config/siteConfig.ts",
		"src/utils/media-contract.ts",
		"src/utils/media-client.ts",
		"src/config/displaySettingsConfig.ts",
	],
} as const;
export async function dependencyState(root: string, kind: ConfigurationKind) {
	const values: Record<string, string> = {};
	for (const name of configurationDependencies[kind]) {
		try {
			values[name] = hash(await readFile(await safeFile(root, name), "utf8"));
		} catch {
			throw new DraftError(409, "CONFIG_ADAPTER_MISSING");
		}
	}
	return values;
}
export function normalizeConfiguration(
	kind: ConfigurationKind,
	source: string,
	baseline?: string,
) {
	try {
		return serializeConfiguration(parseConfiguration(kind, source, baseline));
	} catch (cause) {
		throw new DraftError(422, "CONFIG_INVALID", {
			message: (cause as Error).message,
		});
	}
}
function publicRetirements<T extends { id: string; removed?: boolean }>(
	rows: T[],
	baseline: T[],
) {
	const publicRows = new Map(baseline.map((row) => [row.id, row]));
	return rows.flatMap((row) => {
		if (!row.removed) return [row];
		const prior = publicRows.get(row.id);
		return prior ? [{ ...prior, removed: true }] : [];
	});
}
export async function configurationMedia(
	owner: number,
	draft: Pick<Draft, "kind" | "source" | "baseSource">,
	media: MediaService | null,
	preview = false,
	previous?: string,
): Promise<MediaPlan | undefined> {
	const kind = draft.kind as ConfigurationKind;
	const data = parseConfiguration(
		kind,
		draft.source,
		draft.baseSource || undefined,
	);
	const baseline: Configuration = draft.baseSource
		? parseConfiguration(kind, draft.baseSource)
		: { version: 1 };
	const removed = configurationReferences(kind, data, true).filter(
		({ record, purpose }) => purpose !== "gallery" && record.removed,
	);
	// Keep draft-only removals in the protected revision. Only already-public rows
	// can survive in the public manifest as restorable tombstones.
	if (kind === "music" && data.tracks)
		data.tracks = publicRetirements(data.tracks, baseline.tracks || []);
	if (kind === "gallery" && data.wallpapers)
		data.wallpapers = publicRetirements(
			data.wallpapers,
			baseline.wallpapers || [],
		);
	const refs = configurationReferences(kind, data);
	const old = configurationReferences(
		kind,
		parseConfiguration(kind, previous || draft.baseSource || draft.source),
		true,
	).map((ref) => ref.value);
	const synthetic = refs.map((ref) => `<img src="${ref.value}">`).join("\n");
	if (!media) {
		if (draft.source.includes("/__managed-media/"))
			throw new DraftError(503, "MEDIA_NOT_CONFIGURED");
		return removed.length
			? {
					source: serializeConfiguration(data),
					dependencies: [],
					fingerprint: "",
				}
			: undefined;
	}
	await media.validateSource(
		owner,
		removed.map(({ value }) => `<img src="${value}">`).join("\n"),
	);
	await media.validateSource(owner, synthetic);
	const plan = await media.plan(owner, synthetic, preview);
	const resolved = mediaPositions(plan.source);
	for (let i = 0; i < refs.length; i++) {
		const ref = refs[i];
		const replacement = resolved[i]?.url;
		if (!replacement) throw new DraftError(422, "MEDIA_REFERENCE");
		const dep = plan.dependencies.find(
			(d) =>
				replacement === d.url ||
				replacement === `/__admin_media/${d.object.key}`,
		);
		if (dep) {
			const record = await media.get(owner, dep.id);
			if (
				record.kind !== ref.role ||
				(record.purpose !== undefined && record.purpose !== ref.purpose) ||
				(ref.purpose === "wallpaper" &&
					ref.role === "image" &&
					ref.field === "original" &&
					dep.object.mime !== "image/avif") ||
				(record.deleted && !old.includes(ref.value))
			)
				throw new DraftError(422, "MEDIA_ROLE");
			if (ref.role === "image" && ref.field === "original") {
				if (ref.purpose === "gallery" && dep.variant !== "original")
					throw new DraftError(422, "MEDIA_ROLE");
				// Populate trusted properties from the same immutable original, never client hashes.
				ref.record.sha256 = dep.object.sha256;
				ref.record.objectKey = dep.object.key;
				ref.record.width = record.width;
				ref.record.height = record.height;
				const associated = String(ref.record.preview || "");
				if (
					associated &&
					associated !== `/__managed-media/${dep.id}/preview` &&
					associated !==
						plan.dependencies.find(
							(d) => d.id === dep.id && d.variant === "preview",
						)?.url
				)
					throw new DraftError(422, "MEDIA_ROLE");
			}
		}
		ref.record[ref.field] = replacement;
	}
	const source = serializeConfiguration(data);
	if (source.includes("/__managed-media/"))
		throw new DraftError(422, "MEDIA_REFERENCE");
	return { ...plan, source };
}
export function configurationPath(kind: ConfigurationKind, path: string) {
	if (path !== `${kind}.json`) throw new DraftError(400, "PATH");
	return configurationPaths[kind];
}
