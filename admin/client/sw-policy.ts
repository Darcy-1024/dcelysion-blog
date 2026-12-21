/**
 * Strict static-only Service Worker cache allowlist policy (Plan §2.6).
 *
 * Security invariants:
 * - Only GET requests to same-origin static application assets are cacheable.
 * - Private API responses (/api/*), preview pages (/api/previews/*),
 *   private managed media (/__managed-media/*, /__admin_media/*),
 *   HTML documents, credentialed requests, or responses with Set-Cookie /
 *   private Cache-Control are NEVER written to any SW cache.
 */
export const STUDIO_STATIC_CACHE = "dc-studio-static-v1";

const FORBIDDEN_PREFIXES = [
	"/api/",
	"/__managed-media/",
	"/__admin_media/",
];

const SENSITIVE_QUERY_KEYS = new Set([
	"token",
	"code",
	"session",
	"ticket",
	"auth",
	"password",
	"secret",
]);

const STATIC_ASSET_PATTERN =
	/^\/(?:assets\/[^?#]+\.(?:js|css|woff2|ttf|svg|png|webp|avif|ico)|studio\.webmanifest|studio-icon\.svg)$/iu;

export interface SwRequestLike {
	url: string;
	method?: string;
	headers?: { get(name: string): string | null } | Record<string, string | undefined>;
}

export interface SwResponseLike {
	ok?: boolean;
	status: number;
	type?: string;
	headers?: { get(name: string): string | null } | Record<string, string | undefined>;
}

function readHeader(
	headers: SwRequestLike["headers"] | SwResponseLike["headers"],
	name: string,
): string | null {
	if (!headers) return null;
	if (typeof (headers as { get?: unknown }).get === "function") {
		return (headers as { get(k: string): string | null }).get(name);
	}
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers as Record<string, string | undefined>)) {
		if (key.toLowerCase() === lower && value !== undefined) return value;
	}
	return null;
}

export function isCacheableStaticRequest(
	req: SwRequestLike,
	siteOrigin: string,
): boolean {
	if ((req.method || "GET").toUpperCase() !== "GET") return false;
	if (readHeader(req.headers, "authorization")) return false;
	let parsed: URL;
	try {
		parsed = new URL(req.url, siteOrigin);
	} catch {
		return false;
	}
	if (parsed.origin !== siteOrigin) return false;
	if (parsed.pathname === "/sw.js") return false;
	for (const prefix of FORBIDDEN_PREFIXES) {
		if (parsed.pathname.startsWith(prefix)) return false;
	}
	for (const key of parsed.searchParams.keys()) {
		if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) return false;
	}
	return STATIC_ASSET_PATTERN.test(parsed.pathname);
}

export function isCacheableStaticResponse(
	req: SwRequestLike,
	res: SwResponseLike,
	siteOrigin: string,
): boolean {
	if (!isCacheableStaticRequest(req, siteOrigin)) return false;
	if (res.status !== 200) return false;
	if (res.type && res.type !== "basic" && res.type !== "default") return false;
	if (readHeader(res.headers, "set-cookie")) return false;
	const cc = (readHeader(res.headers, "cache-control") || "").toLowerCase();
	if (cc.includes("private")) return false;
	const ct = (readHeader(res.headers, "content-type") || "").toLowerCase();
	if (ct.includes("text/html") || ct.includes("application/json")) {
		// Only allow application/manifest+json for studio.webmanifest, never API JSON or HTML.
		const parsed = new URL(req.url, siteOrigin);
		if (!(parsed.pathname === "/studio.webmanifest" && ct.includes("manifest+json"))) {
			return false;
		}
	}
	return true;
}
