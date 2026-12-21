import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { glob } from "glob";
import {
	extractStudioTopics,
	isLegacyMixedDynamic,
	mergeStudioTopics,
	type StudioMediaSlot,
	type StudioRecordSnapshot,
} from "../shared/dynamic-studio.js";
import { frontmatter, inspect } from "../shared/editor.js";
import { contentIdentity, safeIdentity } from "../shared/identity.js";
import { dynamicMediaDirectory, dynamicMediaType } from "./content.js";
import { controlledPath, type DraftService, hash, type Queryable } from "./drafts.js";
import { inside } from "./paths.js";

const imagePattern = /!\[([^\]]*)\]\((?:<([^>\r\n]+)>|([^\s)]+))(?:\s+["']([^"']*)["'])?\)/gu;

function sha256(value: Buffer): string {
	return createHash("sha256").update(value).digest("hex");
}

function parseDisplayTime(value: unknown, fallback: Date): string {
	if (typeof value === "string" && value.trim()) {
		const raw = value.trim();
		// Match Astro/YAML and memos-migration: unzoned wall-clock timestamps are stored as UTC.
		const normalized = /^\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(raw)
			? `${raw.replace(" ", "T")}Z`
			: raw;
		const parsed = Date.parse(normalized);
		if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
	}
	if (value instanceof Date && Number.isFinite(value.getTime())) {
		return value.toISOString();
	}
	return fallback.toISOString();
}

function normalizeStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter((item): item is string => typeof item === "string" && !/[\r\n]/u.test(item))
		.slice(0, 500);
}

async function resolveHistoricalMedia(
	folder: string,
	body: string,
): Promise<StudioMediaSlot[]> {
	const imagesRoot = resolve(folder, "images");
	let realImagesRoot: string | null = null;
	try {
		realImagesRoot = await realpath(imagesRoot);
	} catch {
		realImagesRoot = null;
	}
	const slots: StudioMediaSlot[] = [];
	for (const match of body.matchAll(imagePattern)) {
		const alt = match[1] ?? "";
		const rawHref = (match[2] ?? match[3] ?? "").trim();
		if (!rawHref) continue;
		const slot: StudioMediaSlot = {
			slotId: `historical-${slots.length + 1}`,
			mediaId: null,
			alt,
			url: rawHref,
			fullUrl: rawHref,
			isHistoricalLocal: true,
			uploadState: "uploaded",
		};
		if (rawHref.startsWith("./images/") && realImagesRoot) {
			try {
				const relPath = decodeURIComponent(rawHref.slice("./images/".length));
				if (relPath && !relPath.includes("..") && !relPath.includes("\\") && dynamicMediaType(relPath)) {
					const file = resolve(realImagesRoot, relPath);
					if (inside(realImagesRoot, file)) {
						const info = await lstat(file);
						if (info.isFile() && inside(realImagesRoot, await realpath(file))) {
							const bytes = await readFile(file);
							slot.fileName = basename(relPath);
							slot.size = bytes.byteLength;
							slot.digest = sha256(bytes);
							slot.mime = dynamicMediaType(relPath);
							slot.previewUrl = `/api/content/dynamic-media?${new URLSearchParams({ path: relPath })}`;
						}
					}
				}
			} catch {
				// Keep the historical slot even if metadata inspection fails.
			}
		} else if (/^https?:\/\//iu.test(rawHref)) {
			slot.previewUrl = rawHref;
			slot.fullUrl = rawHref;
		}
		slots.push(slot);
	}
	return slots;
}

export interface LocalDynamicSyncResult {
	imported: number;
	skipped: number;
	failed: Array<{ path: string; reason: string }>;
}

/**
 * Idempotently imports repository dynamics under `src/content/dynamic/` into
 * `dc_admin.drafts`, `dc_admin.dynamic_records`, and `dc_admin.dynamic_revision_meta`.
 * Existing rows matched by `path`, `source_id`, or `slug` are never overwritten.
 */
export async function syncLocalDynamics(
	db: Queryable,
	drafts: DraftService,
	ownerId: number,
): Promise<LocalDynamicSyncResult> {
	const result: LocalDynamicSyncResult = { imported: 0, skipped: 0, failed: [] };
	let folder: string;
	try {
		folder = await drafts.folder("dynamic");
	} catch {
		return result;
	}
	const files = (
		await glob("**/*.md", { cwd: folder, nodir: true, follow: false })
	).sort();
	if (!files.length) return result;

	const existingDrafts = await db.query(
		"SELECT path, source_id, content_id FROM dc_admin.drafts WHERE kind='dynamic'",
	);
	const existingRecords = await db.query(
		"SELECT slug FROM dc_admin.dynamic_records",
	);
	const knownPaths = new Set<string>();
	const knownSlugs = new Set<string>();
	for (const row of existingDrafts.rows) {
		if (row.path != null) knownPaths.add(String(row.path));
		if (row.source_id != null) knownPaths.add(String(row.source_id));
		if (row.content_id != null) knownSlugs.add(String(row.content_id));
	}
	for (const row of existingRecords.rows) {
		if (row.slug != null) knownSlugs.add(String(row.slug));
	}

	for (const name of files) {
		const relativePath = name.replace(/\\/gu, "/");
		try {
			controlledPath(relativePath, "dynamic");
			if (knownPaths.has(relativePath)) {
				result.skipped += 1;
				continue;
			}
			const filePath = resolve(folder, relativePath);
			if (!inside(folder, filePath)) continue;
			const info = await lstat(filePath);
			if (!info.isFile() || !inside(folder, await realpath(filePath))) continue;
			const markdown = await readFile(filePath, "utf8");
			const identity = contentIdentity(relativePath, markdown);
			const slug = identity.id;
			if (!safeIdentity(slug) || knownSlugs.has(slug)) {
				result.skipped += 1;
				continue;
			}
			const fm = frontmatter(markdown);
			const values = inspect(markdown, "dynamic").values;
			const body = markdown.slice(fm?.bodyStart ?? 0);
			const fileStat = await stat(filePath);
			const displayTime = parseDisplayTime(values.published, fileStat.mtime);
			const isDraft = values.draft === true;
			const visibility = isDraft ? "private" : "public";
			const publishState = isDraft ? "unpublished" : "live";
			const pinned = values.pinned === true;
			const location = typeof values.location === "string" ? values.location : "";
			const topics = mergeStudioTopics([
				...normalizeStringArray(values.topics),
				...extractStudioTopics(body),
			]);
			const refs = normalizeStringArray(values.refs);
			const media = await resolveHistoricalMedia(folder, body);
			const isLegacyMixed = isLegacyMixedDynamic(markdown);
			const snapshot: StudioRecordSnapshot = {
				rev: 1,
				slug,
				content: body.trim(),
				markdown,
				mode: "markdown",
				isLegacyMixed,
				visibility,
				displayTime,
				displayTimeMode: "custom",
				location,
				pinned,
				topics,
				refs,
				media,
				bilibili: null,
			};
			const verifiedSnapshot = isDraft
				? null
				: {
						...snapshot,
						publicUrl: `/dynamic/${slug}/`,
						publishedAt: displayTime,
					};
			const id = randomUUID();
			const sourceHash = hash(markdown);
			const payloadHash = hash(JSON.stringify({ import: dynamicMediaDirectory, path: relativePath, sourceHash }));
			const recordJson = {
				display_time: displayTime,
				display_time_mode: "custom",
				editor_mode: "markdown",
				is_legacy_mixed: isLegacyMixed,
				location,
				pinned,
				topics,
				refs,
				media_items: media,
				bilibili: null,
				publish_state: publishState,
				verified_rev: isDraft ? null : 1,
				verified_snapshot: verifiedSnapshot,
				source_receipts: [],
			};
			await db.query(
				`WITH created AS (
				 INSERT INTO dc_admin.drafts(
				  id,owner_id,kind,path,content_id,source_id,base_hash,base_source,source,
				  last_request,last_payload,creation_payload,created_at,updated_at
				 )
				 VALUES($1,$2,'dynamic',$3,$4,$3,$5,$6,$6,$1,$7,$7,$8,$8)
				 ON CONFLICT(id) DO NOTHING RETURNING *
				), record AS (
				 INSERT INTO dc_admin.dynamic_records(
				  draft_id,owner_id,slug,visibility,display_time,display_time_mode,
				  editor_mode,is_legacy_mixed,location,pinned,topics,refs,media_items,bilibili,
				  publish_state,verified_rev,verified_snapshot,source_receipts,created_at,updated_at
				 )
				 SELECT c.id,c.owner_id,c.content_id,$9,f.display_time,f.display_time_mode,
				  f.editor_mode,f.is_legacy_mixed,f.location,f.pinned,f.topics,f.refs,f.media_items,f.bilibili,
				  f.publish_state,f.verified_rev,f.verified_snapshot,f.source_receipts,$8,$8
				 FROM created c CROSS JOIN jsonb_populate_record(NULL::dc_admin.dynamic_records,$10::jsonb) f RETURNING *
				)
				INSERT INTO dc_admin.dynamic_revision_meta(
				 draft_id,revision,owner_id,summary,snapshot_tag,visibility,editor_mode,media_count,record_snapshot,saved_at
				)
				SELECT r.draft_id,1,r.owner_id,$11,$12,r.visibility,r.editor_mode,jsonb_array_length(r.media_items),$13::jsonb,$8
				FROM record r`,
				[
					id,
					ownerId,
					relativePath,
					slug,
					sourceHash,
					markdown,
					payloadHash,
					displayTime,
					visibility,
					JSON.stringify(recordJson),
					"从仓库历史动态自动导入",
					isDraft ? "manual" : "live_verified",
					JSON.stringify(snapshot),
				],
			);
			knownPaths.add(relativePath);
			knownSlugs.add(slug);
			result.imported += 1;
		} catch (cause) {
			result.failed.push({
				path: relativePath,
				reason: cause instanceof Error ? cause.message : String(cause),
			});
		}
	}
	return result;
}
