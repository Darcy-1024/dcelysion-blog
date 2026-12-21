import { createReadStream } from "node:fs";
import { lstat, rename, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type {
	Media,
	MediaDestination,
	MediaPlan,
	MediaVariant,
} from "../shared/media.js";
import { DraftError, type Queryable } from "./drafts.js";
import { safeFile } from "./executor.js";
import type { MediaConfiguration } from "./media.js";
import {
	dynamicPublicVariants,
	publicDistribution,
	verifyTencentDelivery,
} from "./media-distribution.js";
import {
	atomicCopy,
	type ObjectStore,
	privateDirectory,
	verifyFile,
} from "./media-storage.js";
import { verifyDynamicVariant } from "./media-validation.js";

export const objectIdentity = (object: MediaVariant) =>
	JSON.stringify([
		object.key,
		object.sha256,
		object.size,
		object.mime,
		object.ext,
		object.width,
		object.height,
	]);
const destinationIdentity = (destination?: MediaDestination) =>
	JSON.stringify(
		destination
			? [
					destination.purpose,
					destination.version,
					destination.bucket,
					destination.prefix,
					destination.publicBase,
					destination.tencentRoot,
					destination.tencentBase,
				]
			: null,
	);
export async function deliverMedia(
	{
		config,
		store,
		db,
		get,
		patch,
		localFile,
	}: {
		config: MediaConfiguration;
		store: ObjectStore | null;
		db: Queryable;
		get: (id: string) => Promise<Media>;
		patch: (id: string, change: Partial<Media>) => Promise<void>;
		localFile: (object: MediaVariant) => Promise<string>;
	},
	owner: number,
	plan: MediaPlan,
	publish: boolean,
	previewRoot?: string,
) {
	const checked = new Map<string, ReturnType<typeof dynamicPublicVariants>>();
	for (const dependency of plan.dependencies) {
		const media = await get(dependency.id);
		if (media.purpose !== "dynamic") continue;
		if (
			dependency.object.key === media.original.key ||
			dependency.object.key === media.preview?.key
		)
			throw new DraftError(422, "MEDIA_PRIVATE_ORIGINAL", { id: media.id });
		const variants = checked.get(media.id) ?? dynamicPublicVariants(media);
		if (
			!Object.values(variants).some(
				(object) => object.key === dependency.object.key,
			)
		)
			throw new DraftError(422, "MEDIA_PRIVATE_ORIGINAL", { id: media.id });
		if (!checked.has(media.id)) {
			for (const variant of ["original", "preview"] as const) {
				const object = variants[variant];
				if (
					!plan.dependencies.some(
						(item) =>
							item.id === media.id &&
							item.variant === variant &&
							objectIdentity(item.object) === objectIdentity(object),
					)
				)
					throw new DraftError(422, "MEDIA_DYNAMIC_INCOMPLETE", {
						id: media.id,
					});
				await verifyDynamicVariant(await localFile(object), object);
			}
			checked.set(media.id, variants);
		}
	}
	const delivered: {
		id: string;
		object: MediaVariant;
		publicBase: string;
		tencentBase?: string;
	}[] = [];
	for (const dependency of plan.dependencies) {
		const media = await get(dependency.id);
		const object = (checked.get(media.id) ?? media)[dependency.variant];
		const destination = dependency.destination;
		if (
			destinationIdentity(destination) !==
				destinationIdentity(media.destination) ||
			(destination && dependency.version !== media.version)
		)
			throw new DraftError(422, "MEDIA_INTEGRITY");
		const publicRoot = destination?.tencentRoot || config.publicRoot;
		const publicBase = destination?.publicBase || config.publicBase;
		const tencentBase = destination
			? destination.tencentBase
			: config.tencentBase;
		if (
			!object ||
			objectIdentity(object) !== objectIdentity(dependency.object) ||
			media.local !== "ready"
		)
			throw new DraftError(422, "MEDIA_INTEGRITY");
		const file = await localFile(object);
		await verifyFile(file, object);
		if (!publish) {
			if (previewRoot) {
				await privateDirectory(previewRoot);
				await atomicCopy(
					previewRoot,
					`__admin_media/${object.key}`,
					file,
					object,
				);
			}
			continue;
		}
		if (!store || media.privateCopy !== "ready")
			throw new DraftError(422, "MEDIA_NOT_READY");
		try {
			await store.verify("private", object);
		} catch (cause) {
			await patch(media.id, {
				privateCopy: "failed",
				stage: "integrity_failed",
				error: "MEDIA_INTEGRITY",
			});
			throw cause;
		}
		await patch(media.id, { publicCopy: "partial" });
		await privateDirectory(publicRoot);
		await atomicCopy(publicRoot, object.key, file, object);
		await store.put("public", object, file, destination);
		await store.verify("public", object, destination);
		await store.verifyPublicDelivery(object, destination);
		await verifyFile(await safeFile(publicRoot, object.key), object);
		const beforeTencent = await get(media.id);
		await patch(media.id, {
			publicKeys: [
				...new Set([...(beforeTencent.publicKeys || []), object.key]),
			],
		});
		delivered.push({ id: media.id, object, publicBase, tencentBase });
	}
	// Both dynamic variants must be copied before the edge index is generated.
	// The subsequent HTTP verification can therefore use the complete pair.
	if (delivered.some((item) => item.tencentBase)) {
		const rows = await db.query(
			"SELECT document FROM dc_admin.media WHERE owner_id=$1 AND document ? 'publicKeys'",
			[owner],
		);
		const index = publicDistribution(
			rows.rows.map((r) => r.document as Media),
			"edge-public",
			config.publicBase,
			config.tencentBase,
			undefined,
			undefined,
			false,
			config.publicRoot,
		);
		const temporaryIndex = join(
			config.publicRoot,
			".distribution.json.partial",
		);
		await writeFile(temporaryIndex, JSON.stringify(index), {
			mode: 0o600,
		});
		await rename(temporaryIndex, join(config.publicRoot, ".distribution.json"));
	}
	for (const { id, object, publicBase, tencentBase } of delivered) {
		if (tencentBase) {
			await verifyTencentDelivery(publicBase, object);
			await verifyTencentDelivery(tencentBase, object);
			const verified = await get(id);
			await patch(id, {
				tencentKeys: [
					...new Set([...(verified.tencentKeys || []), object.key]),
				],
				deliveryReceipts: {
					...verified.deliveryReceipts,
					[object.key]: {
						sha256: object.sha256,
						size: object.size,
						mime: object.mime,
					},
				},
			});
		}
		const current = await get(id);
		const publicKeys = [
			...new Set([...(current.publicKeys || []), object.key]),
		];
		const pair = checked.get(id);
		await patch(id, {
			publicKeys,
			publicCopy: [
				...(pair
					? Object.values(pair)
					: [current.original, ...(current.preview ? [current.preview] : [])]),
			].every(
				(o) =>
					publicKeys.includes(o.key) &&
					(!pair || !tencentBase || current.tencentKeys?.includes(o.key)),
			)
				? "ready"
				: "partial",
		});
	}
}

export async function serveMedia(
	privateRoot: string,
	media: Media,
	variant: string,
	req: IncomingMessage,
	res: ServerResponse,
) {
	const object =
		media.purpose === "dynamic" &&
		(variant === "original" || variant === "preview")
			? media.transcodeState === "ready"
				? dynamicPublicVariants(media)[variant]
				: media.original
			: variant === "original"
				? media.original
				: variant === "preview"
					? media.preview
					: undefined;
	if (!object || media.local !== "ready")
		throw new DraftError(404, "MEDIA_NOT_FOUND");
	const file = await safeFile(join(privateRoot, "originals"), object.key);
	if ((await lstat(file)).size !== object.size)
		throw new DraftError(422, "MEDIA_INTEGRITY");
	let start = 0;
	let end = object.size - 1;
	let status = 200;
	if (req.headers.range) {
		const range = /^bytes=(\d+)-(\d*)$/u.exec(req.headers.range);
		if (!range) throw new DraftError(416, "MEDIA_RANGE");
		start = Number(range[1]);
		end = range[2] ? Number(range[2]) : end;
		if (
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(end) ||
			start > end ||
			end >= object.size
		)
			throw new DraftError(416, "MEDIA_RANGE");
		status = 206;
	}
	res.writeHead(status, {
		"content-type": object.mime,
		"cache-control": "private, no-store",
		"x-content-type-options": "nosniff",
		"accept-ranges": "bytes",
		"content-length": end - start + 1,
		...(status === 206
			? { "content-range": `bytes ${start}-${end}/${object.size}` }
			: {}),
		...(media.kind === "text" ? { "content-disposition": "attachment" } : {}),
	});
	const stream = createReadStream(file, { start, end });
	res.on("close", () => stream.destroy());
	stream.on("error", () => res.destroy());
	stream.pipe(res);
}
