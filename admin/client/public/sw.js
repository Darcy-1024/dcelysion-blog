// DcElysion Dynamic Studio Service Worker (Plan §2.6)
// Strictly caches static application assets ONLY.
// Private API responses, preview pages, private media, HTML documents, and credentials
// are NEVER stored in Cache Storage.

const CACHE_NAME = "dc-studio-static-v1";
const FORBIDDEN_PREFIXES = ["/api/", "/__managed-media/", "/__admin_media/"];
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
	/^\/(?:assets\/[^?#]+\.(?:js|css|woff2|ttf|svg|png|webp|avif|ico)|studio\.webmanifest|studio-icon\.svg)$/i;

function isCacheableRequest(request) {
	if (request.method !== "GET") return false;
	if (request.headers && request.headers.get("authorization")) return false;
	let url;
	try {
		url = new URL(request.url);
	} catch {
		return false;
	}
	if (url.origin !== self.location.origin) return false;
	if (url.pathname === "/sw.js") return false;
	for (const prefix of FORBIDDEN_PREFIXES) {
		if (url.pathname.startsWith(prefix)) return false;
	}
	for (const key of url.searchParams.keys()) {
		if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) return false;
	}
	return STATIC_ASSET_PATTERN.test(url.pathname);
}

function isCacheableResponse(request, response) {
	if (!response || response.status !== 200 || response.type !== "basic") return false;
	if (response.headers.get("set-cookie")) return false;
	const cc = (response.headers.get("cache-control") || "").toLowerCase();
	if (cc.includes("private")) return false;
	const ct = (response.headers.get("content-type") || "").toLowerCase();
	if (ct.includes("text/html") || ct.includes("application/json")) {
		const url = new URL(request.url);
		if (!(url.pathname === "/studio.webmanifest" && ct.includes("manifest+json"))) {
			return false;
		}
	}
	return true;
}

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(CACHE_NAME)
			.then((cache) => cache.addAll(["/studio.webmanifest", "/studio-icon.svg"]))
			.catch(() => undefined)
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("message", (event) => {
	if (event.data && event.data.type === "STUDIO_CLEAR_SESSION") {
		event.waitUntil(
			caches.keys().then((keys) =>
				Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
			),
		);
	}
});

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (!isCacheableRequest(request)) {
		return;
	}
	event.respondWith(
		caches.match(request).then(async (cached) => {
			if (cached) return cached;
			const response = await fetch(request);
			if (isCacheableResponse(request, response)) {
				const copy = response.clone();
				const cache = await caches.open(CACHE_NAME);
				await cache.put(request, copy);
			}
			return response;
		}),
	);
});
