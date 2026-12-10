import { mediaRouter } from "@/utils/media-client";

export interface RemoteSnapshotSources {
	r2?: string;
	tencent?: string;
}

export interface FetchRemoteSnapshotOptions<T> {
	sources: RemoteSnapshotSources;
	timeoutMs: number;
	signal: AbortSignal;
	forceFresh?: boolean;
	parse: (payload: unknown) => T | null;
}

export function orderedSnapshotUrls(sources: RemoteSnapshotSources): string[] {
	const r2 = sources.r2?.trim() || "";
	const tencent = sources.tencent?.trim() || "";
	let preferred: "r2" | "tencent" = "r2";
	try {
		preferred = mediaRouter().preferred;
	} catch {
		preferred = "r2";
	}
	const list = preferred === "tencent" ? [tencent, r2] : [r2, tencent];
	return [...new Set(list.filter(Boolean))];
}

async function fetchSingleSnapshot<T>(
	targetUrl: string,
	timeoutMs: number,
	forceFresh: boolean,
	signal: AbortSignal,
	parse: (payload: unknown) => T | null,
): Promise<T> {
	const controller = new AbortController();
	const onAbort = () => controller.abort();
	signal.addEventListener("abort", onAbort, { once: true });
	const timer = setTimeout(() => controller.abort(), Math.max(1500, timeoutMs));
	try {
		const response = await fetch(targetUrl, {
			signal: controller.signal,
			credentials: "omit",
			cache: forceFresh ? "no-store" : "default",
		});
		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}
		const parsed = parse(await response.json());
		if (parsed === null) {
			throw new Error("Invalid remote snapshot payload");
		}
		return parsed;
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
	}
}

/**
 * Fetch a remote JSON snapshot from R2 / Tencent with automatic single fallback.
 * Returns null if no source URL is configured or all candidate sources fail validation.
 */
export async function fetchRemoteSnapshot<T>(
	options: FetchRemoteSnapshotOptions<T>,
): Promise<T | null> {
	const urls = orderedSnapshotUrls(options.sources);
	if (urls.length === 0) return null;

	for (const candidateUrl of urls) {
		if (options.signal.aborted) return null;
		try {
			return await fetchSingleSnapshot(
				candidateUrl,
				options.timeoutMs,
				Boolean(options.forceFresh),
				options.signal,
				options.parse,
			);
		} catch {
			// 尝试下一个可用源（R2 <-> 腾讯云单次自动降级）
		}
	}
	return null;
}
