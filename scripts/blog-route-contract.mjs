import { createHash } from "node:crypto";

export const canonicalOrigin = "https://blog.dcelysion.cn";
export const origins = Object.freeze({
	cloudflare: "https://blog.elysion.moe",
	edgeone: canonicalOrigin,
});
export const probePath = "/__route/probe-v1.bin";
export const versionPath = "/__route/version.json";
export const probeBytes = 32 * 1024;
export const maximumReleaseArchiveBytes = 1024 ** 3;
export const maximumReleaseExpandedBytes = 2 * 1024 ** 3;
export const sha256 = (bytes) =>
	createHash("sha256").update(bytes).digest("hex");

// Public, deterministic high-entropy sample. Never use private media as a probe.
export function makeProbe() {
	const blocks = [];
	for (let counter = 0; counter < probeBytes / 32; counter++) {
		blocks.push(
			createHash("sha256")
				.update(`dcelysion.blog-route.probe-v1:${counter}`)
				.digest(),
		);
	}
	return Buffer.concat(blocks);
}

export function routeHeaders() {
	return [
		{
			path: probePath,
			headers: {
				"Content-Type": "application/octet-stream",
				"Cache-Control": "no-store, no-transform",
				"Access-Control-Allow-Origin": "*",
				"Access-Control-Expose-Headers":
					"Content-Length, Content-Encoding, ETag",
				"X-Content-Type-Options": "nosniff",
			},
		},
		{
			path: versionPath,
			headers: {
				"Content-Type": "application/json; charset=utf-8",
				"Cache-Control": "no-store, no-transform",
				"Access-Control-Allow-Origin": "*",
				"X-Content-Type-Options": "nosniff",
			},
		},
	];
}

const immutableAssetPaths = [
	// These splats also cover fingerprinted files under /_astro/fonts/.
	"/_astro/*.js",
	"/_astro/*.css",
	"/_astro/*.webp",
	"/_astro/*.avif",
	"/_astro/*.png",
	"/_astro/*.jpg",
	"/_astro/*.woff2",
	"/_astro/*.woff",
	"/_astro/*.ttf",
	"/pagefind/fragment/*.pf_fragment",
	"/pagefind/index/*.pf_index",
	"/pagefind/pagefind.*.pf_meta",
];

function publicHeaders() {
	return [
		...routeHeaders(),
		...immutableAssetPaths.map((path) => ({
			path,
			headers: { "Cache-Control": "public, max-age=31536000, immutable" },
		})),
	];
}

export function cloudflareHeaders() {
	return `${publicHeaders()
		.map(
			({ path, headers }) =>
				`${path}\n${Object.entries(headers)
					.map(([key, value]) => `  ${key}: ${value}`)
					.join("\n")}`,
		)
		.join(
			"\n\n",
		)}\n\nhttps://blog.elysion.moe/*\n  X-Robots-Tag: noindex, follow\n`;
}

export function edgeoneConfig() {
	return {
		outputDirectory: "./assets",
		headers: publicHeaders().map(({ path, headers }) => ({
			source: path,
			headers: Object.entries(headers).map(([key, value]) => ({ key, value })),
		})),
	};
}
