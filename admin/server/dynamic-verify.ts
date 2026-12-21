import sharp from "sharp";
import type { StudioPendingSnapshot, StudioSourceReceipt } from "../shared/dynamic-studio.js";
import type { SharedPublicVersion } from "../shared/publishing.js";
import type { PublicMedia } from "../../src/utils/media-contract.js";
import { bytesHash } from "./executor.js";
import { DraftError } from "./drafts.js";

export const dynamicOrigins = {
	cloudflare: "https://blog.elysion.moe",
	edgeone: "https://blog.dcelysion.cn",
} as const;
const probePath = "/__route/probe-v1.bin";
const probeDigest = "9ab5674dfb044ce308d393fc756a895a5808b8651dc9b5c6c506886369559d26";
const homeOrigins = ["https://dcelysion.cn", "https://home.dcelysion.cn"];
export function assertSharedVersion(value: unknown, sha: string): SharedPublicVersion {
	const v = value as SharedPublicVersion;
	if (!/^[0-9a-f]{40}$/u.test(sha) || v?.schema !== 1 ||
		v.sourceRevision !== sha || v.releaseId !== "blog-" + sha ||
		v.buildProvenance !== "github-actions" || v.deploymentEligible !== true ||
		!/^[0-9a-f]{64}$/u.test(v.publicTreeSha256) || v.probe?.path !== probePath ||
		v.probe.bytes !== 32768 || v.probe.sha256 !== probeDigest)
		throw new DraftError(409, "SHARED_RELEASE_INVALID");
	return v;
}

type PublicDynamic = {
	id: string;
	published: number;
	html: string;
	images: {src: string; alt?: string; preview?: {src: string; width: number; height: number}}[];
	detailUrl?: string;
};
export type DynamicVerificationInput = {
	sha: string;
	snapshot: StudioPendingSnapshot;
	withdraw: boolean;
	version: SharedPublicVersion;
	// Both documents come from the checksum-verified immutable public artifact.
	index: unknown;
	detail: string | null;
	media: PublicMedia[];
};
export type DynamicVerifier = (input: DynamicVerificationInput) => Promise<StudioSourceReceipt[]>;
const fail = (code: string): never => { throw new DraftError(422, code); };
function entry(index: unknown, slug: string) {
	if (!Array.isArray(index) || index.some((item) => !item || typeof item.id !== "string"))
		return fail("DYNAMIC_INDEX_INVALID");
	const matches = index.filter((item) => item.id === slug);
	if (matches.length > 1) return fail("DYNAMIC_DUPLICATE");
	return matches[0] as PublicDynamic | undefined;
}
const matches = (item: PublicMedia, url: string) =>
	[item.defaultUrl, ...Object.values(item.sources), ...(item.aliases || []).map((a) => a.url)].includes(url);
function assertEntry(input: DynamicVerificationInput, observed: PublicDynamic) {
	const expected = entry(input.index, input.snapshot.slug);
	if (!expected || !Array.isArray(expected.images) || !Array.isArray(observed.images) ||
		typeof expected.html !== "string" || expected.html !== observed.html ||
		observed.published !== Date.parse(input.snapshot.displayTime) ||
		expected.published !== observed.published || observed.detailUrl !== expected.detailUrl ||
		JSON.stringify(observed.images) !== JSON.stringify(expected.images))
		fail("DYNAMIC_CONTENT_MISMATCH");
	const managed = input.snapshot.media.filter((slot) => slot.mediaId);
	const managedImages = observed.images.filter((image) =>
		input.media.some((item) => matches(item, image.src)));
	if (managedImages.length !== managed.length)
		fail("DYNAMIC_IMAGE_COUNT");
	for (const [i, slot] of managed.entries()) {
		const hd = input.media.find((item) => item.id === slot.mediaId && item.variant === "original");
		const thumb = input.media.find((item) => item.id === slot.mediaId && item.variant === "preview");
		const image = managedImages[i];
		if (!hd || !thumb || !matches(hd, image.src) || !image.preview ||
			!matches(thumb, image.preview.src) || image.preview.width !== thumb.width ||
			image.preview.height !== thumb.height)
			fail("DYNAMIC_IMAGE_ORDER_OR_DIMENSIONS");
	}
	if (input.snapshot.mode === "structured" && observed.images.length !== input.snapshot.media.length)
		fail("DYNAMIC_IMAGE_COUNT");
}

async function bounded(response: Response, limit: number) {
	if (!response.body) return fail("EMPTY_BODY");
	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			size += next.value.length;
			if (size > limit) fail("BODY_LIMIT");
			chunks.push(Buffer.from(next.value));
		}
		return Buffer.concat(chunks);
	} finally {
		await reader.cancel().catch(() => {});
	}
}

export async function verifyDynamic(
	input: DynamicVerificationInput,
	options: {fetchImpl?: typeof fetch; origins?: Record<keyof typeof dynamicOrigins, string>} = {},
): Promise<StudioSourceReceipt[]> {
	const version = assertSharedVersion(input.version, input.sha);
	const fetchImpl = options.fetchImpl ?? fetch;
	const get = (url: string, origin?: string) => fetchImpl(url, {
		redirect: "error", cache: "no-store", credentials: "omit",
		headers: { "accept-encoding": "identity", ...(origin ? {Origin: origin} : {}) },
		signal: AbortSignal.timeout(30_000),
	});
	const response = async (url: string, maximum: number, origin?: string) => {
		const result = await get(url, origin);
		if (result.status !== 200) {
			await result.body?.cancel();
			fail("HTTP_" + result.status);
		}
		return {headers: result.headers, bytes: await bounded(result, maximum)};
	};
	return Promise.all(Object.entries(options.origins ?? dynamicOrigins).map(async ([name, origin]) => {
		const source = name as keyof typeof dynamicOrigins;
		const receipt: StudioSourceReceipt = {
			source, label: source === "cloudflare" ? "Cloudflare" : "EdgeOne",
			state: "pending", detail: "VERIFICATION_UNAVAILABLE", checkedAt: new Date().toISOString(),
		};
		try {
			for (const home of homeOrigins) {
				const meta = await response(origin + "/__route/version.json", 8192, home);
				const actual = assertSharedVersion(JSON.parse(meta.bytes.toString()), input.sha);
				if (actual.publicTreeSha256 !== version.publicTreeSha256) fail("PUBLIC_TREE_MISMATCH");
				const probe = await response(origin + probePath, 32768, home);
				for (const item of [meta, probe]) {
					const cors = item.headers.get("access-control-allow-origin");
					const cache = item.headers.get("cache-control") || "";
					if ((cors !== "*" && cors !== home) || !cache.includes("no-store") ||
						!cache.includes("no-transform") || item.headers.get("x-content-type-options") !== "nosniff")
						fail("ROUTE_HEADER_MISMATCH");
				}
				if (!meta.headers.get("content-type")?.startsWith("application/json") ||
					probe.headers.get("content-type") !== "application/octet-stream" ||
					(probe.headers.get("content-encoding") && probe.headers.get("content-encoding") !== "identity") ||
					probe.bytes.length !== 32768 || bytesHash(probe.bytes) !== probeDigest)
					fail("ROUTE_PROBE_MISMATCH");
			}
			receipt.sha = input.sha;
			const index = await response(origin + "/api/dynamic.json", 32 * 1024 * 1024);
			const observed = entry(JSON.parse(index.bytes.toString()), input.snapshot.slug);
			const url = origin + "/dynamic/" + input.snapshot.slug.split("/").map(encodeURIComponent).join("/") + "/";
			const detail = await get(url);
			if (input.withdraw) {
				if (observed || entry(input.index, input.snapshot.slug) || input.detail !== null)
					fail("DYNAMIC_STILL_LISTED");
				if (detail.status === 404) await detail.body?.cancel();
				else if (detail.status === 200) {
					const html = (await bounded(detail, 16 * 1024 * 1024)).toString();
					// A fallback page containing a dynamic entry cannot prove removal.
					if (/data-dynamic-entry\b/u.test(html)) fail("DYNAMIC_DETAIL_STILL_PRESENT");
				} else {
					await detail.body?.cancel();
					fail("DETAIL_HTTP_" + detail.status);
				}
				receipt.state = "removed";
			} else {
				if (!observed || detail.status !== 200 || !input.detail) {
					await detail.body?.cancel();
					return fail("DYNAMIC_DETAIL_MISSING");
				}
				assertEntry(input, observed);
				const html = (await bounded(detail, 16 * 1024 * 1024)).toString();
				if (html !== input.detail || !/data-dynamic-entry\b/u.test(html))
					fail("DYNAMIC_DETAIL_MISMATCH");
				for (const object of input.media) {
					if (object.purpose !== "dynamic" || object.mime !== "image/avif" ||
						!object.width || !object.height || !object.sources.r2 || !object.sources.tencent)
						fail("DYNAMIC_MEDIA_MANIFEST");
					for (const url of new Set(Object.values(object.sources))) {
						const image = await response(url, object.size);
						const metadata = await sharp(image.bytes).metadata();
						if (image.headers.get("content-type") !== "image/avif" ||
							image.bytes.length !== object.size || bytesHash(image.bytes) !== object.sha256 ||
							metadata.format !== "heif" || metadata.compression !== "av1" ||
							metadata.width !== object.width || metadata.height !== object.height)
							fail("DYNAMIC_MEDIA_INTEGRITY");
					}
				}
				receipt.state = "synced";
			}
			receipt.detail = "VERIFIED";
		} catch (cause) {
			receipt.state = cause instanceof DraftError || cause instanceof SyntaxError ? "failed" : "pending";
			receipt.detail = cause instanceof DraftError ? cause.code :
				cause instanceof SyntaxError ? "INVALID_JSON" : "VERIFICATION_UNAVAILABLE";
		}
		return receipt;
	}));
}
