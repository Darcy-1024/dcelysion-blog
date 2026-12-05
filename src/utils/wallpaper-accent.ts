import { onPageLoad } from "@/utils/page-lifecycle";
import { getHue } from "@/utils/setting-utils";

const AUTO_HUE_STORAGE_KEY = "autoWallpaperHue";

/**
 * sRGB (0-255) -> OKLCH (L, C, H in degrees 0..360)
 * 使用标准 Oklab 矩阵，确保提取的色相与 tokens.css 的 oklch(... var(--hue)) 精确对齐。
 */
export function rgbToOklch(
	r255: number,
	g255: number,
	b255: number,
): { l: number; c: number; h: number } {
	const toLinear = (v: number) => {
		const s = v / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	const r = toLinear(r255);
	const g = toLinear(g255);
	const b = toLinear(b255);

	const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

	const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
	const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
	const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

	const C = Math.hypot(a, bVal);
	let H = (Math.atan2(bVal, a) * 180) / Math.PI;
	if (H < 0) H += 360;
	return { l: L, c: C, h: H };
}

function parseHexColor(hex: string): [number, number, number] | null {
	const clean = hex.trim().replace(/^#/, "");
	if (clean.length !== 6) return null;
	const r = Number.parseInt(clean.slice(0, 2), 16);
	const g = Number.parseInt(clean.slice(2, 4), 16);
	const b = Number.parseInt(clean.slice(4, 6), 16);
	if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
	return [r, g, b];
}

function weightedCircularMeanHue(
	samples: Array<{ l: number; c: number; h: number }>,
): number | null {
	let sinSum = 0;
	let cosSum = 0;
	let totalWeight = 0;

	for (const { l, c, h } of samples) {
		// 排除接近纯黑、纯白与低饱和灰阶像素
		if (l < 0.14 || l > 0.92 || c < 0.025) continue;
		const weight = c * c * (1 - Math.abs(l - 0.55));
		const rad = (h * Math.PI) / 180;
		sinSum += Math.sin(rad) * weight;
		cosSum += Math.cos(rad) * weight;
		totalWeight += weight;
	}

	if (totalWeight <= 0) return null;
	let deg = (Math.atan2(sinSum, cosSum) * 180) / Math.PI;
	if (deg < 0) deg += 360;
	return Math.round(deg) % 360;
}

export function extractHueFromHexList(hexColors: string[]): number | null {
	const samples: Array<{ l: number; c: number; h: number }> = [];
	for (const hex of hexColors) {
		const rgb = parseHexColor(hex);
		if (rgb) samples.push(rgbToOklch(rgb[0], rgb[1], rgb[2]));
	}
	return weightedCircularMeanHue(samples);
}

export function extractHueFromImage(img: HTMLImageElement): number | null {
	if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
		return null;
	}
	try {
		const size = 24;
		const canvas = document.createElement("canvas");
		canvas.width = size;
		canvas.height = size;
		const ctx = canvas.getContext("2d", { willReadFrequently: true });
		if (!ctx) return null;
		ctx.drawImage(img, 0, 0, size, size);
		const { data } = ctx.getImageData(0, 0, size, size);
		const samples: Array<{ l: number; c: number; h: number }> = [];
		for (let i = 0; i < data.length; i += 4) {
			if (data[i + 3] < 128) continue;
			samples.push(rgbToOklch(data[i], data[i + 1], data[i + 2]));
		}
		return weightedCircularMeanHue(samples);
	} catch {
		// 跨域图片受 CORS 保护时静默回退到 LQIP 三色采样
		return null;
	}
}

function getActiveWallpaperContainer(): HTMLElement | null {
	const container = document.getElementById("banner-images-container");
	if (!container) return null;

	const isLg = window.innerWidth >= 1024;
	const slides = Array.from(
		container.querySelectorAll<HTMLElement>(".slide-item.active"),
	);
	for (const slide of slides) {
		if (isLg && slide.classList.contains("lg:hidden")) continue;
		if (
			!isLg &&
			slide.classList.contains("hidden") &&
			!slide.classList.contains("lg:hidden")
		) {
			continue;
		}
		return slide;
	}

	const slots = Array.from(
		container.querySelectorAll<HTMLElement>(".banner-image-slot"),
	);
	for (const slot of slots) {
		if (isLg && slot.classList.contains("lg:hidden")) continue;
		if (
			!isLg &&
			slot.classList.contains("hidden") &&
			!slot.classList.contains("lg:hidden")
		) {
			continue;
		}
		return slot;
	}

	return container;
}

export function extractActiveWallpaperHue(): number | null {
	if (typeof document === "undefined") return null;
	const mode = document.documentElement.getAttribute("data-wallpaper-mode");
	if (mode === "none") return null;

	const active = getActiveWallpaperContainer();
	if (!active) return null;

	const img = active.querySelector<HTMLImageElement>("img");
	if (img) {
		const fromCanvas = extractHueFromImage(img);
		if (fromCanvas !== null) return fromCanvas;
	}

	const ph = active.querySelector<HTMLElement>(
		".lqip-placeholder[data-lqip-colors]",
	);
	const rawColors = ph?.dataset.lqipColors;
	if (rawColors) {
		return extractHueFromHexList(rawColors.split(","));
	}
	return null;
}

export function getAutoWallpaperHueEnabled(): boolean {
	if (typeof window === "undefined" || !window.localStorage) return false;
	return localStorage.getItem(AUTO_HUE_STORAGE_KEY) === "true";
}

export function applyHueTemporarily(hue: number): void {
	if (typeof document === "undefined") return;
	document.documentElement.style.setProperty("--hue", String(hue));
}

export function applyAutoWallpaperHue(): number | null {
	if (typeof document === "undefined") return null;
	const mode = document.documentElement.getAttribute("data-wallpaper-mode");
	if (mode === "none") {
		const manualHue = getHue();
		applyHueTemporarily(manualHue);
		window.dispatchEvent(
			new CustomEvent("wallpaper-hue-change", {
				detail: { hue: manualHue, auto: false },
			}),
		);
		return null;
	}

	const extracted = extractActiveWallpaperHue();
	if (extracted === null) return null;
	applyHueTemporarily(extracted);
	window.dispatchEvent(
		new CustomEvent("wallpaper-hue-change", {
			detail: { hue: extracted, auto: true },
		}),
	);
	return extracted;
}

export function setAutoWallpaperHueEnabled(enabled: boolean): number | null {
	if (typeof window !== "undefined" && window.localStorage) {
		localStorage.setItem(AUTO_HUE_STORAGE_KEY, String(enabled));
	}
	if (enabled) {
		return applyAutoWallpaperHue();
	}
	const manualHue = getHue();
	applyHueTemporarily(manualHue);
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent("wallpaper-hue-change", {
				detail: { hue: manualHue, auto: false },
			}),
		);
	}
	return manualHue;
}

export function initWallpaperAutoAccent(): void {
	if (typeof window === "undefined") return;
	const win = window as Window & { __wallpaperAutoAccentInit?: boolean };
	if (win.__wallpaperAutoAccentInit) return;
	win.__wallpaperAutoAccentInit = true;

	const boundImages = new WeakSet<HTMLImageElement>();

	const syncIfEnabled = () => {
		if (!getAutoWallpaperHueEnabled()) return;
		applyAutoWallpaperHue();
		const active = getActiveWallpaperContainer();
		const img = active?.querySelector<HTMLImageElement>("img");
		if (
			img &&
			!(img.complete && img.naturalWidth > 0) &&
			!boundImages.has(img)
		) {
			boundImages.add(img);
			img.addEventListener(
				"load",
				() => {
					if (getAutoWallpaperHueEnabled()) applyAutoWallpaperHue();
				},
				{ once: true },
			);
		}
	};

	window.addEventListener("wallpaper:slide-change", syncIfEnabled);
	window.addEventListener("wallpaperModeChange", syncIfEnabled);
	document.addEventListener("media:images-added", syncIfEnabled);
	onPageLoad("wallpaper-auto-accent", syncIfEnabled);

	if (window.matchMedia) {
		const lgQuery = window.matchMedia("(min-width: 1024px)");
		if (lgQuery.addEventListener) {
			lgQuery.addEventListener("change", syncIfEnabled);
		} else if (lgQuery.addListener) {
			lgQuery.addListener(syncIfEnabled);
		}
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", syncIfEnabled, {
			once: true,
		});
	} else {
		requestAnimationFrame(syncIfEnabled);
	}
}
