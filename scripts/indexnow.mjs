import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { canonicalOrigin, versionPath } from "./blog-route-contract.mjs";

const origin = canonicalOrigin;
export const indexNowKeyFile = "indexnow.txt";
const keyLocation = `${origin}/${indexNowKeyFile}`;
const endpoint = "https://api.indexnow.org/indexnow";
const statePath = "cache/indexnow/posts.json";

export function validateIndexNowKey(key) {
	if (typeof key !== "string" || !/^[A-Za-z0-9-]{8,128}$/.test(key)) {
		throw new Error(
			"INDEXNOW_KEY must contain 8-128 letters, digits or hyphens",
		);
	}
}

export function publicPostInventory(posts, files) {
	const hashes = new Map(files.map(({ path, sha256 }) => [path, sha256]));
	const inventory = {};
	for (const { id, password } of posts) {
		if (password !== false || typeof id !== "string") continue;
		const parts = id.replace(/\.(?:md|mdx|markdown)$/i, "").split("/");
		if (
			parts.some(
				(part) => !part || part.startsWith(".") || /[\\%?#\p{Cc}]/u.test(part),
			)
		)
			continue;
		const slug = parts.join("/");
		const encoded = parts.map(encodeURIComponent).join("/");
		const hash =
			hashes.get(`posts/${slug}/index.html`) ??
			hashes.get(`posts/${encoded}/index.html`);
		if (hash) inventory[`${origin}/posts/${encoded}/`] = hash;
	}
	return inventory;
}

export function changedPostUrls(current, previous) {
	if (previous === undefined) return [];
	return Object.keys(current)
		.filter((url) => current[url] !== previous[url])
		.sort();
}

export async function notifyPublishedPosts({
	key,
	revision,
	urls,
	fetcher = fetch,
	wait = setTimeout,
	attempts = 40,
}) {
	validateIndexNowKey(key);
	if (urls.length === 0) return [];
	const request = (url, options = {}) =>
		fetcher(url, {
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
			...options,
		});
	let ready = false;
	for (let attempt = 0; attempt < attempts; attempt++) {
		try {
			const response = await request(`${origin}${versionPath}`);
			const version = response.ok ? await response.json() : null;
			if (
				version?.sourceRevision === revision &&
				version.releaseId === `blog-${revision}` &&
				version.deploymentEligible === true &&
				version.buildProvenance === "github-actions"
			) {
				const proof = await request(keyLocation);
				if (proof.ok && (await proof.text()).trim() === key) {
					ready = true;
					break;
				}
			}
		} catch {
			// The production origin may be switching to the new release.
		}
		if (attempt + 1 < attempts) await wait(15_000);
	}
	if (!ready)
		throw new Error(
			"Expected production revision or IndexNow proof not available",
		);

	const statuses = [];
	for (let i = 0; i < urls.length; i += 10_000) {
		const response = await request(endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				host: new URL(origin).host,
				key,
				keyLocation,
				urlList: urls.slice(i, i + 10_000),
			}),
		});
		if (response.status !== 200 && response.status !== 202) {
			throw new Error(`IndexNow submission returned HTTP ${response.status}`);
		}
		statuses.push(response.status);
	}
	return statuses;
}

async function run() {
	const { GITHUB_SHA: revision, INDEXNOW_KEY: key } = process.env;
	if (!/^[a-f0-9]{40}$/.test(revision ?? ""))
		throw new Error("Invalid release revision");
	const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
	const manifest = await readJson(`cache/public-${revision}/manifest.json`);
	if (manifest.sourceRevision !== revision)
		throw new Error("Public manifest revision mismatch");
	const posts = await readJson("dist/api/allPostMeta.json");
	const current = publicPostInventory(posts, manifest.files);
	const previous = await readJson(statePath).catch((error) => {
		if (error.code !== "ENOENT") throw error;
		return undefined;
	});
	const urls = changedPostUrls(current, previous);
	const statuses = await notifyPublishedPosts({ key, revision, urls });
	await mkdir(path.dirname(statePath), { recursive: true });
	await writeFile(statePath, JSON.stringify(current));
	console.log(
		`IndexNow: ${urls.length} public article URL(s) submitted${statuses.length ? ` (HTTP ${statuses.join(", ")})` : ""}.`,
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	await run();
