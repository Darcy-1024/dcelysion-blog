import type { APIContext } from "astro";
import { siteConfig } from "@/config";
import { url } from "@/utils/url-utils";

export const prerender = true;

function hslToHex(h: number, s: number, l: number): string {
	const hue = ((h % 360) + 360) % 360;
	const sat = Math.max(0, Math.min(100, s)) / 100;
	const light = Math.max(0, Math.min(100, l)) / 100;
	const c = (1 - Math.abs(2 * light - 1)) * sat;
	const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
	const m = light - c / 2;
	let r = 0;
	let g = 0;
	let b = 0;
	if (hue < 60) [r, g, b] = [c, x, 0];
	else if (hue < 120) [r, g, b] = [x, c, 0];
	else if (hue < 180) [r, g, b] = [0, c, x];
	else if (hue < 240) [r, g, b] = [0, x, c];
	else if (hue < 300) [r, g, b] = [x, 0, c];
	else [r, g, b] = [c, 0, x];
	const toHex = (v: number) =>
		Math.round((v + m) * 255)
			.toString(16)
			.padStart(2, "0");
	return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export async function GET(_context: APIContext): Promise<Response> {
	const hue = siteConfig.themeColor.hue;
	const isDarkDefault = siteConfig.themeColor.defaultMode === "dark";
	const themeColor = hslToHex(hue, 14, isDarkDefault ? 12 : 96);
	const backgroundColor = hslToHex(hue, 16, isDarkDefault ? 10 : 98);
	const name = siteConfig.subtitle
		? `${siteConfig.title} - ${siteConfig.subtitle}`
		: siteConfig.title;

	const manifest = {
		name,
		short_name: siteConfig.title,
		description: siteConfig.description || siteConfig.subtitle || name,
		lang: siteConfig.lang.replace("_", "-"),
		start_url: url("/"),
		scope: url("/"),
		display: "standalone",
		theme_color: themeColor,
		background_color: backgroundColor,
		icons: [
			{
				src: url("/favicon/dc-favicon-badge-64.png"),
				sizes: "64x64",
				type: "image/png",
			},
			{
				src: url("/favicon/apple-touch-icon.png"),
				sizes: "180x180",
				type: "image/png",
			},
			{
				src: url("/favicon/favicon-dark-192.png"),
				sizes: "192x192",
				type: "image/png",
				purpose: "any",
			},
		],
	};

	return new Response(`${JSON.stringify(manifest, null, 2)}\n`, {
		headers: {
			"Content-Type": "application/manifest+json; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
		},
	});
}
