import { onBeforeSwap, onPageLoad } from "./page-lifecycle";

type Snapshot = {
	version: 1;
	generatedAt: string;
	sitePageviews: number;
	postPageviews: Record<string, number>;
};
type CachedSnapshot = { expiresAt: number; snapshot: Snapshot };
const TTL = 5 * 60_000;
const cache = new Map<string, CachedSnapshot>();
const pending = new Map<string, Promise<Snapshot>>();

export function normalizePostPath(path: string): string | undefined {
	const segments = path.replace(/\/+$/, "").split("/");
	if (segments[0] !== "" || segments[1] !== "posts" || segments.length < 3)
		return;
	try {
		const slug = segments.slice(2).map((part) => {
			const decoded = decodeURIComponent(part);
			return !decoded || /^(?:\.|\.\.)$|[/\\\p{Cc}]/u.test(decoded)
				? ""
				: encodeURIComponent(decoded);
		});
		if (slug.every(Boolean)) return `/posts/${slug.join("/")}/`;
	} catch {
		// Malformed percent encoding is not a post path.
	}
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseSnapshot(value: unknown): Snapshot {
	const snapshot = value as Partial<Snapshot> | null;
	if (
		snapshot?.version !== 1 ||
		typeof snapshot.generatedAt !== "string" ||
		!Number.isFinite(Date.parse(snapshot.generatedAt)) ||
		!isCount(snapshot.sitePageviews) ||
		!snapshot.postPageviews ||
		typeof snapshot.postPageviews !== "object" ||
		Array.isArray(snapshot.postPageviews)
	)
		throw new Error("Invalid Umami public statistics snapshot");

	const postPageviews: Record<string, number> = {};
	for (const [rawPath, count] of Object.entries(snapshot.postPageviews)) {
		const path = normalizePostPath(rawPath);
		if (!path || !isCount(count) || Object.hasOwn(postPageviews, path)) {
			throw new Error("Invalid Umami public statistics path or count");
		}
		postPageviews[path] = count;
	}
	return {
		version: 1,
		generatedAt: snapshot.generatedAt,
		sitePageviews: snapshot.sitePageviews,
		postPageviews,
	};
}

export function getUmamiPublicStats(url: string): Promise<Snapshot> {
	const key = `dcelysion:umami-public-stats:v1:${url}`;
	const now = Date.now();
	const memory = cache.get(key);
	if (memory && memory.expiresAt > now) return Promise.resolve(memory.snapshot);
	const inFlight = pending.get(key);
	if (inFlight) return inFlight;
	try {
		const stored = localStorage.getItem(key);
		if (stored) {
			const { expiresAt, snapshot } = JSON.parse(stored);
			if (
				typeof expiresAt === "number" &&
				expiresAt > now &&
				expiresAt <= now + TTL
			) {
				const entry = { expiresAt, snapshot: parseSnapshot(snapshot) };
				cache.set(key, entry);
				return Promise.resolve(entry.snapshot);
			}
		}
	} catch {
		// Storage can be disabled or contain data from an older response.
	}

	const request = fetch(url, { credentials: "omit", cache: "no-store" })
		.then(async (response) => {
			if (!response.ok)
				throw new Error(`Umami public statistics HTTP ${response.status}`);
			const snapshot = parseSnapshot(await response.json());
			const entry = { expiresAt: Date.now() + TTL, snapshot };
			cache.set(key, entry);
			try {
				localStorage.setItem(key, JSON.stringify(entry));
			} catch {
				// Memory remains available when storage is disabled or full.
			}
			return snapshot;
		})
		.finally(() => pending.delete(key));
	pending.set(key, request);
	return request;
}

export function bindUmamiPublicStats(metric: "site" | "post"): void {
	const key = `umami-public-stats:${metric}`;
	let generation = 0;
	onBeforeSwap(key, () => {
		generation++;
	});
	onPageLoad(
		key,
		() => {
			const current = ++generation;
			for (const element of document.querySelectorAll<HTMLElement>(
				`[data-umami-metric="${metric}"]`,
			)) {
				const { umamiUrl, umamiError, umamiPath } = element.dataset as {
					umamiUrl: string;
					umamiError: string;
					umamiPath?: string;
				};
				const canUpdate = () => current === generation && element.isConnected;
				getUmamiPublicStats(umamiUrl).then(
					(snapshot) => {
						if (!canUpdate()) return;
						const canonical = umamiPath && normalizePostPath(umamiPath);
						const count =
							metric === "site"
								? snapshot.sitePageviews
								: canonical
									? snapshot.postPageviews[canonical]
									: undefined;
						element.textContent =
							count === undefined ? "-" : count.toLocaleString();
					},
					() => {
						if (canUpdate()) element.textContent = umamiError;
					},
				);
			}
		},
		{ runImmediately: true },
	);
}
