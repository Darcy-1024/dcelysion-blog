import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Media } from "../shared/media.js";
import { DraftError, type Queryable } from "./drafts.js";
import { safeFile } from "./executor.js";
import { verifyFile } from "./media-storage.js";

async function readUploadManifest(privateRoot: string, media: Media) {
	let manifest: Media;
	try {
		manifest = JSON.parse(
			await readFile(
				await safeFile(
					join(privateRoot, "originals"),
					`${media.id}/manifest.json`,
				),
				"utf8",
			),
		);
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException).code === "ENOENT") return media;
		throw cause;
	}
	if (manifest.id !== media.id || manifest.name !== media.name)
		throw new DraftError(422, "MEDIA_INTEGRITY");
	for (const object of [
		manifest.original,
		...(manifest.preview ? [manifest.preview] : []),
		...(manifest.dynamicVariants
			? [manifest.dynamicVariants.hd, manifest.dynamicVariants.thumb]
			: []),
	])
		await verifyFile(
			await safeFile(join(privateRoot, "originals"), object.key),
			object,
		);
	manifest.deleted = media.deleted;
	manifest.publicCopy = media.publicCopy;
	manifest.publicKeys = media.publicKeys;
	manifest.tencentKeys = media.tencentKeys;
	manifest.deliveryReceipts = media.deliveryReceipts;
	manifest.duplicateMatches =
		media.duplicateMatches ?? manifest.duplicateMatches;
	return manifest;
}

async function saveRecoveredUpload(db: Queryable, media: Media) {
	await db.query(
		"UPDATE dc_admin.media SET document=$1::jsonb,upload_hash=$2,updated_at=now() WHERE id=$3",
		[JSON.stringify(media), media.original.sha256, media.id],
	);
}

export async function recoverUpload(
	db: Queryable,
	privateRoot: string,
	media: Media,
) {
	if (media.local === "ready") return media;
	const manifest = await readUploadManifest(privateRoot, media);
	if (manifest.local === "ready") await saveRecoveredUpload(db, manifest);
	return manifest;
}

export async function recoverInterruptedMedia(
	db: Queryable,
	privateRoot: string,
	patch: (id: string, change: Partial<Media>) => Promise<void>,
) {
	const rows = (
		await db.query(
			"SELECT id,owner_id,document FROM dc_admin.media WHERE document->>'local'='uploading' OR document->>'privateCopy'='running' OR document->>'transcodeState'='running'",
		)
	).rows;
	for (const row of rows) {
		const media = row.document as Media;
		if (media.local === "uploading") {
			let recovered: Media;
			try {
				recovered = await readUploadManifest(privateRoot, media);
				if (recovered.local !== "ready") throw new Error("manifest");
			} catch {
				await patch(media.id, {
					local: "failed",
					privateCopy: "failed",
					stage: "interrupted",
					error: "UPLOAD_INTERRUPTED",
				});
				continue;
			}
			await saveRecoveredUpload(db, recovered);
		} else
			await patch(media.id, {
				...(media.privateCopy === "running"
					? { privateCopy: "queued" as const }
					: {}),
				...(media.transcodeState === "running"
					? { transcodeState: "queued" as const }
					: {}),
				stage: "queued",
			});
	}
}
