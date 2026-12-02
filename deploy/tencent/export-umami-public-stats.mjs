import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

const {
	UMAMI_PUBLIC_STATS_API_KEY: apiKey,
	UMAMI_PUBLIC_STATS_WEBSITE_ID: websiteId,
} = process.env;
const output = "/var/lib/umami-public-stats/public-stats.json";
const publicPostsUrl = "https://blog.dcelysion.cn/api/allPostMeta.json";
const pageSize = 500;

if (!apiKey || !websiteId) {
	throw new Error(
		"Set UMAMI_PUBLIC_STATS_API_KEY and UMAMI_PUBLIC_STATS_WEBSITE_ID",
	);
}

async function readJson(url, headers) {
	const response = await fetch(url, {
		headers,
		redirect: "error",
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok)
		throw new Error(`${new URL(url).pathname}: HTTP ${response.status}`);
	return response.json();
}

function normalizePath(path) {
	const parts = path.replace(/\/+$/, "").split("/");
	if (parts[0] !== "" || parts[1] !== "posts" || parts.length < 3) return;
	try {
		const slug = parts.slice(2).map((part) => {
			const decoded = decodeURIComponent(part);
			return !decoded || /^(?:\.|\.\.)$|[/\\\p{Cc}]/u.test(decoded)
				? ""
				: encodeURIComponent(decoded);
		});
		if (slug.every(Boolean)) return `/posts/${slug.join("/")}/`;
	} catch {
		// An invalid tracked path can never match a public article.
	}
}

function isCount(value) {
	return Number.isSafeInteger(value) && value >= 0;
}

const endAt = Date.now();
const base = `http://127.0.0.1:18300/api/websites/${encodeURIComponent(websiteId)}`;
const range = { startAt: 1, endAt, eventType: 1 };
const headers = {
	Authorization: `Bearer ${apiKey}`,
	Accept: "application/json",
};
const [manifest, stats] = await Promise.all([
	readJson(publicPostsUrl, { Accept: "application/json" }),
	readJson(`${base}/stats?${new URLSearchParams(range)}`, headers),
]);
if (!Array.isArray(manifest) || !isCount(stats?.pageviews)) {
	throw new Error("Invalid article manifest or Umami stats response");
}
const allowedPaths = new Set();
for (const entry of manifest) {
	if (typeof entry?.id !== "string" || typeof entry.password !== "boolean") {
		throw new Error("Invalid public article manifest entry");
	}
	if (entry.password) continue;
	const id = entry.id.replace(/\.(?:md|mdx|markdown)$/i, "");
	const path = normalizePath(`/posts/${id}/`);
	if (!path) throw new Error("Invalid article ID in public release");
	allowedPaths.add(path);
}

const seen = new Set();
const postPageviews = {};
for (let offset = 0; ; offset += pageSize) {
	const params = new URLSearchParams({
		...range,
		type: "path",
		search: "/posts/",
		limit: pageSize,
		offset,
	});
	const rows = await readJson(`${base}/metrics/expanded?${params}`, headers);
	if (!Array.isArray(rows) || rows.length > pageSize) {
		throw new Error(`Invalid path metrics page at offset ${offset}`);
	}
	for (const row of rows) {
		if (
			typeof row?.name !== "string" ||
			!isCount(row.pageviews) ||
			seen.has(row.name)
		) {
			throw new Error(
				`Invalid or repeated path metrics row at offset ${offset}`,
			);
		}
		seen.add(row.name);
		const path = normalizePath(row.name);
		if (!allowedPaths.has(path)) continue;
		postPageviews[path] = (postPageviews[path] ?? 0) + row.pageviews;
	}
	if (rows.length < pageSize) break;
}

const snapshot = {
	version: 1,
	generatedAt: new Date(endAt).toISOString(),
	sitePageviews: stats.pageviews,
	postPageviews,
};
const temp = `${output}.${randomUUID()}.tmp`;
try {
	await writeFile(temp, `${JSON.stringify(snapshot)}\n`, {
		flag: "wx",
		mode: 0o644,
	});
	await rename(temp, output);
} finally {
	await rm(temp, { force: true });
}
