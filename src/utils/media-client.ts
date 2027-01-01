import { mediaDistributionSchema } from "../config/contracts/manifests";
import { manifestMediaPolicy } from "../config/manifest-adapters";
import distribution from "../config/manifests/media-distribution.json";
import {
	defaultMediaPolicy,
	type MediaSource,
	parsePublicMediaManifest,
	publicMediaManifestUrl,
} from "./media-contract";
import { type MediaAttempt, MediaRouter } from "./media-routing";

let singleton: MediaRouter | undefined;
let initialized: Promise<void> | undefined;
// Same decoded byte ceiling as register-public-media.py; includes lyrics and motion.
const manifestByteLimit = 4 * 1024 * 1024;
export function initializeMedia(): Promise<void> {
	if (!initialized) {
		const router = mediaRouter();
		if (router.policy.enabled) void refreshDistribution(router);
		initialized = router.start().then(() => undefined);
	}
	return initialized;
}

export async function refreshDistribution(router: MediaRouter): Promise<void> {
	const controller = new AbortController();
	// The full catalog is much larger than a capacity probe. It never blocks play.
	const timer = setTimeout(() => controller.abort(), 10_000);
	try {
		const response = await fetch(publicMediaManifestUrl, {
			signal: controller.signal,
			credentials: "omit",
			redirect: "error",
			cache: "default",
		});
		if (
			response.status !== 200 ||
			!response.body ||
			response.headers.get("content-type")?.split(";")[0] !==
				"application/json" ||
			Number(response.headers.get("content-length")) > manifestByteLimit
		) {
			void response.body?.cancel().catch(() => {});
			throw new Error("media manifest response");
		}
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			for (;;) {
				const part = await reader.read();
				if (part.done) break;
				size += part.value.byteLength;
				if (size > manifestByteLimit) throw new Error("media manifest limit");
				chunks.push(part.value);
			}
		} finally {
			void reader.cancel().catch(() => {});
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}
		const payload = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(bytes),
		);
		const next = parsePublicMediaManifest(payload);
		if (!/^public-[a-f0-9]{64}$/.test(next.snapshot) || !next.entries.length)
			throw new Error("Invalid public registration");
		const urls = new Map(
			next.entries.map((entry) => [entry.sources.r2, entry]),
		);
		for (const entry of router.manifest.entries) {
			if (
				entry.mime.startsWith("audio/") &&
				entry.sources.r2?.startsWith("https://music.dcelysion.cn/") &&
				urls.get(entry.sources.r2)?.mime !== entry.mime
			)
				throw new Error("Incomplete audio registration");
		}
		router.updateEntries(next.entries, payload.r2Indexed);
		router.manifest.snapshot = next.snapshot;
	} catch {
		/* Build snapshot remains valid. Unknown media retains its URL. */
	} finally {
		clearTimeout(timer);
	}
}

export function mediaRouter(): MediaRouter {
	if (!singleton) {
		let storage: Storage | undefined;
		try {
			storage = sessionStorage;
		} catch {
			/* Memory only. */
		}
		singleton = new MediaRouter(
			mediaDistributionSchema.parse(distribution),
			manifestMediaPolicy ?? defaultMediaPolicy,
			storage,
			fetch.bind(globalThis),
			import.meta.env?.PUBLIC_BUILD_REVISION || "",
		);
		queueMicrotask(() => void initializeMedia());
	}
	return singleton;
}
export const resolveMedia = (url: string): string =>
	mediaRouter().attempt(url).url;
const imageListeners = new WeakSet<HTMLImageElement>();
const deferred = new Map<HTMLImageElement, IntersectionObserver>();
export function clearDeferredImages(): void {
	for (const [element, observer] of deferred) {
		if (element.isConnected) continue;
		observer.disconnect();
		deferred.delete(element);
	}
}
const attempts = new WeakMap<
	HTMLMediaElement | HTMLImageElement,
	MediaAttempt
>();
export function getMediaSource(
	element: HTMLMediaElement | HTMLImageElement,
): MediaAttempt["activeSource"] {
	return attempts.get(element)?.activeSource;
}

export function canSwitchMediaSource(
	element: HTMLMediaElement | HTMLImageElement,
): boolean {
	return Boolean(attempts.get(element)?.alternateSource);
}

export function getMediaRetrySource(
	element: HTMLMediaElement,
): MediaSource | undefined {
	return attempts.get(element)?.retrySource;
}

export function assignMedia(
	element: HTMLMediaElement | HTMLImageElement,
	url: string,
	srcset?: string,
	options?: { forceSource?: MediaSource },
): void {
	const attempt = mediaRouter().attempt(url, options);
	attempts.set(element, attempt);
	if (element instanceof HTMLImageElement) {
		if (!imageListeners.has(element)) {
			imageListeners.add(element);
			element.addEventListener(
				"error",
				(event) => {
					if (backupMedia(element)) event.stopImmediatePropagation();
				},
				{ capture: true },
			);
		}
		const pictureSources = [
			...(element
				.closest("picture")
				?.querySelectorAll<HTMLSourceElement>("source[data-media-srcset]") ||
				[]),
		];
		const candidates = [
			url,
			...(srcset ? srcset.split(",").map((v) => v.trim().split(/\s+/)[0]) : []),
			...pictureSources.flatMap((source) =>
				(source.dataset.mediaSrcset || "")
					.split(",")
					.map((v) => v.trim().split(/\s+/)[0]),
			),
		];
		if (
			pictureSources.length &&
			!candidates.every((candidate) => mediaRouter().entry(candidate))
		) {
			for (const source of pictureSources)
				source.srcset = source.dataset.mediaSrcset || "";
			if (srcset) element.srcset = srcset;
			attempts.set(element, mediaRouter().attempt(""));
			element.src = url;
			return;
		}
		for (const source of pictureSources)
			source.srcset = (source.dataset.mediaSrcset || "")
				.split(",")
				.map((candidate) => {
					const [url, ...descriptor] = candidate.trim().split(/\s+/);
					return [resolveMedia(url), ...descriptor].join(" ");
				})
				.join(", ");
		// Only switch a complete candidate set; transformed/unmapped candidates keep their defaults.
		if (srcset) {
			const candidates = srcset.split(",").map((v) => v.trim().split(/\s+/));
			const allReady = candidates.every(([candidate]) =>
				mediaRouter().entry(candidate),
			);
			element.srcset = allReady
				? candidates
						.map(([candidate, ...descriptor]) =>
							[resolveMedia(candidate), ...descriptor].join(" "),
						)
						.join(", ")
				: srcset;
			if (!allReady) {
				attempts.set(element, mediaRouter().attempt(""));
				element.src = url;
				return;
			}
		}
	}
	element.src = attempt.url;
}
export function backupMedia(
	element: HTMLMediaElement | HTMLImageElement,
): boolean {
	const url = attempts.get(element)?.backup();
	if (!url) return false;
	if (element instanceof HTMLImageElement) {
		element.removeAttribute("srcset");
		for (const source of element
			.closest("picture")
			?.querySelectorAll("source") || [])
			source.removeAttribute("srcset");
	}
	element.src = url;
	return true;
}
export function markMediaPlayed(element: HTMLMediaElement): void {
	const attempt = attempts.get(element);
	if (attempt) attempt.played = true;
}
export function managedMedia(
	element: HTMLMediaElement | HTMLImageElement,
): boolean {
	return Boolean(attempts.get(element)?.entry);
}
export async function fetchMedia(
	url: string,
	signal?: AbortSignal,
): Promise<Response> {
	const attempt = mediaRouter().attempt(url);
	try {
		const response = await fetch(attempt.url, { signal });
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			throw new Error("media response");
		}
		return response;
	} catch (cause) {
		if (signal?.aborted) throw cause;
		const backup = attempt.backup();
		if (!backup) throw cause;
		const response = await fetch(backup, { signal });
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			throw new Error("media backup");
		}
		return response;
	}
}
export function activateDeferredImages(root: ParentNode = document): void {
	// The existing content replacement handler scans again after Swup swaps the DOM.
	clearDeferredImages();
	// SSR/eager/src-bearing images are already started. Only attach their own error
	// budget; never rewrite their src or responsive candidates when selection ends.
	for (const element of root.querySelectorAll<HTMLImageElement>(
		"img[src]:not([data-media-src])",
	)) {
		const current = element.currentSrc || element.getAttribute("src") || "";
		if (imageListeners.has(element) || !mediaRouter().entry(current)) continue;
		attempts.set(element, mediaRouter().startedAttempt(current));
		imageListeners.add(element);
		element.addEventListener(
			"error",
			(event) => {
				if (backupMedia(element)) event.stopImmediatePropagation();
			},
			{ capture: true },
		);
	}
	for (const element of root.querySelectorAll<HTMLImageElement>(
		"img[data-media-src]",
	)) {
		if (
			!element.isConnected ||
			element.dataset.mediaActive ||
			deferred.has(element)
		)
			continue;
		const activate = () => {
			if (!element.isConnected || element.dataset.mediaActive) return;
			element.dataset.mediaActive = "true";
			assignMedia(
				element,
				element.dataset.mediaSrc || "",
				element.dataset.mediaSrcset,
			);
		};
		if (element.loading !== "lazy") activate();
		else {
			const observer = new IntersectionObserver(
				(entries) => {
					if (
						deferred.get(element) === observer &&
						entries.some((e) => e.isIntersecting)
					) {
						observer.disconnect();
						deferred.delete(element);
						activate();
					}
				},
				{ rootMargin: "300px" },
			);
			deferred.set(element, observer);
			observer.observe(element);
		}
	}
}
