import { isAbsolute, relative } from "node:path";
import { Readable } from "node:stream";
import { publicMediaEntrySchema } from "../../src/config/contracts/manifests.js";
import type {
	MediaDistribution,
	PublicMedia,
} from "../../src/utils/media-contract.js";
import type { Media, MediaVariant } from "../shared/media.js";
import { DraftError } from "./drafts.js";
import { digest } from "./media-storage.js";

export const distributionPath = "src/config/manifests/media-distribution.json";

export function dynamicPublicVariants(media: Media) {
	const pair = media.dynamicVariants;
	if (
		media.transcodeState !== "ready" ||
		!pair ||
		!pair.hd ||
		!pair.thumb ||
		[pair.hd, pair.thumb].some(
			(object, index) =>
				object.mime !== "image/avif" ||
				object.ext !== "avif" ||
				!Number.isSafeInteger(object.width) ||
				(object.width ?? 0) <= 0 ||
				!Number.isSafeInteger(object.height) ||
				(object.height ?? 0) <= 0 ||
				!Number.isSafeInteger(object.size) ||
				object.size <= 0 ||
				!/^[a-f0-9]{64}$/u.test(object.sha256) ||
				object.key !==
					`${media.id}/${index === 0 ? "hd" : "thumb"}-${object.sha256}.avif` ||
				object.key === media.original.key,
		) ||
		(pair.thumb.width ?? 0) > (pair.hd.width ?? 0) ||
		(pair.thumb.height ?? 0) > (pair.hd.height ?? 0) ||
		(pair.hd.sha256 === pair.thumb.sha256 &&
			(pair.hd.width !== pair.thumb.width ||
				pair.hd.height !== pair.thumb.height ||
				pair.hd.size !== pair.thumb.size))
	)
		throw new DraftError(422, "MEDIA_DYNAMIC_INCOMPLETE", { id: media.id });
	return { original: pair.hd, preview: pair.thumb };
}
export function publicDistribution(
	records: Media[],
	snapshot: string,
	r2Base: string,
	tencentBase?: string,
	capacityUrl?: string,
	probeId?: string,
	requireTencent = true,
	edgeRoot?: string,
): MediaDistribution {
	const entries: PublicMedia[] = [];
	for (const media of records) {
		const dynamic = media.purpose === "dynamic";
		const variants = dynamic ? dynamicPublicVariants(media) : media;
		// New records carry their immutable destination; old records retain legacy URLs.
		const r2 = media.destination?.publicBase || r2Base;
		const tencent = media.destination
			? media.destination.tencentBase
			: tencentBase;
		const localDirectory =
			edgeRoot && media.destination
				? relative(edgeRoot, media.destination.tencentRoot).replaceAll(
						"\\",
						"/",
					)
				: "";
		if (
			edgeRoot &&
			(localDirectory === ".." ||
				localDirectory.startsWith("../") ||
				isAbsolute(localDirectory))
		)
			throw new DraftError(422, "MEDIA_DESTINATION");
		for (const variant of ["original", "preview"] as const) {
			const object = variants[variant];
			if (
				!object ||
				!media.publicKeys?.includes(object.key) ||
				(requireTencent && !media.tencentKeys?.includes(object.key)) ||
				!tencent ||
				!/^[a-f0-9]{64}$/.test(object.sha256)
			) {
				if (dynamic)
					throw new DraftError(422, "MEDIA_DYNAMIC_INCOMPLETE", {
						id: media.id,
					});
				continue;
			}
			const receipt = media.deliveryReceipts?.[object.key];
			if (
				(requireTencent && !receipt) ||
				((requireTencent || dynamic) &&
					receipt &&
					(receipt.sha256 !== object.sha256 ||
						receipt.size !== object.size ||
						receipt.mime !== object.mime))
			) {
				if (dynamic)
					throw new DraftError(422, "MEDIA_DYNAMIC_INCOMPLETE", {
						id: media.id,
					});
				continue;
			}
			const entry = publicMediaEntrySchema.parse({
				id: media.id,
				variant,
				key: object.key,
				sha256: object.sha256,
				size: object.size,
				mime: object.mime,
				...(dynamic
					? { purpose: "dynamic", width: object.width, height: object.height }
					: {}),
				defaultUrl: `${r2.replace(/\/$/, "")}/${object.key}`,
				sources: {
					r2: `${r2.replace(/\/$/, "")}/${object.key}`,
					tencent: `${tencent.replace(/\/$/, "")}/${object.key}`,
				},
			});
			entries.push(
				edgeRoot
					? {
							...entry,
							localKey: localDirectory
								? `${localDirectory}/${object.key}`
								: object.key,
						}
					: entry,
			);
		}
	}
	if (entries.length > 5000)
		throw new DraftError(422, "MEDIA_MANIFEST_LIMIT", {
			count: entries.length,
			limit: 5000,
		});
	entries.sort((a, b) =>
		`${a.id}/${a.variant}`.localeCompare(`${b.id}/${b.variant}`),
	);
	return {
		version: 1,
		snapshot,
		entries,
		...(capacityUrl ? { capacityUrl } : {}),
		...(probeId &&
		entries.some((e) => e.id === probeId && e.variant === "original")
			? { probe: { id: probeId, variant: "original" } }
			: {}),
	};
}
export async function verifyTencentDelivery(
	base: string,
	object: MediaVariant,
) {
	const url = `${base.replace(/\/$/, "")}/${object.key}`;
	const signal = AbortSignal.timeout(
		30000 + Math.ceil(object.size / 65536) * 1500,
	);
	const response = await fetch(url, {
		signal,
		redirect: "error",
		headers: { "accept-encoding": "identity" },
	});
	try {
		if (
			response.status !== 200 ||
			!response.body ||
			Number(response.headers.get("content-length")) !== object.size ||
			response.headers.get("content-type") !== object.mime ||
			!response.headers.get("cache-control")?.includes("immutable") ||
			response.headers.get("access-control-allow-origin") !== "*" ||
			response.headers.get("timing-allow-origin") !== "*"
		)
			throw new DraftError(422, "MEDIA_DISTRIBUTION");
		const actual = await digest(
			Readable.fromWeb(
				response.body as import("node:stream/web").ReadableStream,
			),
			object.size,
		);
		if (actual.sha256 !== object.sha256 || actual.size !== object.size)
			throw new DraftError(422, "MEDIA_INTEGRITY");
	} finally {
		await response.body?.cancel().catch(() => {});
	}
	const head = await fetch(url, { signal, redirect: "error", method: "HEAD" });
	if (
		head.status !== 200 ||
		Number(head.headers.get("content-length")) !== object.size ||
		head.headers.get("content-type") !== object.mime
	)
		throw new DraftError(422, "MEDIA_DISTRIBUTION");
	if (object.mime.startsWith("audio/") || object.mime.startsWith("video/")) {
		const range = await fetch(url, {
			signal,
			redirect: "error",
			headers: { Range: "bytes=0-0" },
		});
		try {
			if (
				range.status !== 206 ||
				range.headers.get("content-range") !== `bytes 0-0/${object.size}` ||
				(await range.arrayBuffer()).byteLength !== 1
			)
				throw new DraftError(422, "MEDIA_DISTRIBUTION");
		} finally {
			await range.body?.cancel().catch(() => {});
		}
	}
}
