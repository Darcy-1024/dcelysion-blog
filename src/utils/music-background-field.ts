import {
	type Oklab,
	oklabToOklch,
	oklchToRgb,
	rgbToOklab,
} from "./color/oklch";
import type { MusicThemeState } from "./music-theme";

export const FIELD_SIZE = 64;
const FIELD_LENGTH = FIELD_SIZE * FIELD_SIZE * 4;
const GRID = 5;
const IMAGE_SIZE = 48;
const clamp = (n: number, min: number, max: number) =>
	Math.max(min, Math.min(max, n));
const toLinear = (byte: number) => {
	const s = byte / 255;
	return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const linearBytes = Array.from({ length: 256 }, (_, byte) => toLinear(byte));
const sampleWeights = Array.from({ length: GRID }, (_, point) =>
	Array.from({ length: IMAGE_SIZE }, (_, pixel) => {
		const distance = (pixel + 0.5) / IMAGE_SIZE - point / (GRID - 1);
		return Math.exp(-(distance * distance) / (2 * 0.16 ** 2));
	}),
);

export type BackgroundField = Float32Array;

export function easeBackgroundMix(t: number): number {
	const progress = clamp(t, 0, 1);
	return progress * progress * (3 - 2 * progress);
}

export function blendBackgroundFields(
	a: BackgroundField,
	b: BackgroundField,
	t: number,
	out: BackgroundField = new Float32Array(FIELD_LENGTH),
	stagger = 0,
): BackgroundField {
	const progress = clamp(t, 0, 1);
	const mix = easeBackgroundMix(progress);
	const amplitude = stagger * 4 * progress * (1 - progress);
	for (let y = 0; y < FIELD_SIZE; y++) {
		for (let x = 0; x < FIELD_SIZE; x++) {
			let localMix = mix;
			if (amplitude > 0) {
				// Match the shader at each texture texel center.
				const u = (x + 0.5) / FIELD_SIZE;
				const v = (y + 0.5) / FIELD_SIZE;
				const staggerField =
					0.5 * (Math.sin(2.4 * u + 1.7 * v) + Math.cos(1.9 * u - 2.6 * v));
				localMix = easeBackgroundMix(progress + amplitude * staggerField);
			}
			const i = (y * FIELD_SIZE + x) * 4;
			for (let channel = i; channel < i + 4; channel++) {
				out[channel] = a[channel] + (b[channel] - a[channel]) * localMix;
			}
		}
	}
	return out;
}

function readInlineImage(url: string, signal: AbortSignal) {
	return new Promise<Uint8ClampedArray | undefined>((resolve) => {
		if (
			signal.aborted ||
			!/^data:image\/(?:webp|png|jpeg|avif);base64,/i.test(url)
		) {
			resolve(undefined);
			return;
		}
		const image = new Image();
		const finish = (pixels?: Uint8ClampedArray) => {
			signal.removeEventListener("abort", cancel);
			image.onload = null;
			image.onerror = null;
			resolve(pixels);
		};
		const cancel = () => {
			finish();
			image.removeAttribute("src");
		};
		signal.addEventListener("abort", cancel, { once: true });
		image.onerror = () => finish();
		image.onload = () => {
			try {
				const canvas = document.createElement("canvas");
				canvas.width = canvas.height = IMAGE_SIZE;
				const ctx = canvas.getContext("2d");
				ctx?.drawImage(image, 0, 0, IMAGE_SIZE, IMAGE_SIZE);
				finish(ctx?.getImageData(0, 0, IMAGE_SIZE, IMAGE_SIZE).data);
			} catch {
				finish();
			}
		};
		image.src = url;
	});
}

function toSrgb(linear: number): number {
	return (
		255 *
		(linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055)
	);
}

function sampleImage(
	pixels: Uint8ClampedArray,
	x: number,
	y: number,
): Oklab | undefined {
	let r = 0;
	let g = 0;
	let b = 0;
	let total = 0;
	const rows = sampleWeights[GRID - 1 - y];
	const columns = sampleWeights[x];
	for (let row = 0; row < IMAGE_SIZE; row++) {
		for (let col = 0; col < IMAGE_SIZE; col++) {
			const i = (row * IMAGE_SIZE + col) * 4;
			const weight = rows[row] * columns[col] * pixels[i + 3];
			r += linearBytes[pixels[i]] * weight;
			g += linearBytes[pixels[i + 1]] * weight;
			b += linearBytes[pixels[i + 2]] * weight;
			total += weight;
		}
	}
	if (total === 0) return;
	return rgbToOklab(toSrgb(r / total), toSrgb(g / total), toSrgb(b / total));
}

function readNeutralColor(color?: string): Oklab {
	if (color) {
		try {
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const ctx = canvas.getContext("2d");
			if (ctx) {
				ctx.fillStyle = color;
				ctx.fillRect(0, 0, 1, 1);
				const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
				return rgbToOklab(r, g, b);
			}
		} catch {
			// Use a neutral color if 2D canvas is unavailable.
		}
	}
	return [0.5, 0, 0];
}

function controlPoints(
	mode: MusicThemeState["mode"],
	palette: MusicThemeState["palette"],
	pixels: Uint8ClampedArray | undefined,
	neutralColor?: string,
): number[][] {
	const dark = mode === "dark";
	const neutral = readNeutralColor(neutralColor);
	const colors = palette
		? [
				palette.dominant,
				palette.secondary,
				palette.accent,
				palette.neutral,
			].map(([l, c, h]): Oklab => {
				const angle = (h * Math.PI) / 180;
				return [l, c * Math.cos(angle), c * Math.sin(angle)];
			})
		: [];
	const anchors = [
		[0.23, 0.64],
		[0.84, 0.81],
		[0.8, 0.19],
		[0.08, 0.05],
	];
	return Array.from({ length: GRID * GRID }, (_, index) => {
		const x = (index % GRID) / (GRID - 1);
		const y = Math.floor(index / GRID) / (GRID - 1);
		const lab: Oklab = [0, 0, 0];
		let total = 0;
		colors.forEach(([l, a, b], i) => {
			const [ax, ay] = anchors[i];
			const weight = Math.exp(-((x - ax) ** 2 + (y - ay) ** 2) / 0.1);
			lab[0] += l * weight;
			lab[1] += a * weight;
			lab[2] += b * weight;
			total += weight;
		});

		const image =
			pixels && sampleImage(pixels, index % GRID, Math.floor(index / GRID));
		if (total > 0) {
			for (const channel of [0, 1, 2] as const) {
				lab[channel] /= total;
				if (image) lab[channel] = 0.68 * image[channel] + 0.32 * lab[channel];
			}
		} else if (image) {
			lab[0] = image[0];
			lab[1] = image[1];
			lab[2] = image[2];
		} else {
			lab[0] = (dark ? 0.23 : 0.69) + 0.24 * neutral[0];
			lab[1] = neutral[1] * 0.45;
			lab[2] = neutral[2] * 0.45;
		}

		const { l, c, h } = oklabToOklch(...lab);
		const variation =
			0.017 * Math.cos(4.4 * x - 3.2 * y) + 0.013 * Math.sin(5.1 * y + x);
		const lightness = dark
			? clamp(0.242 + 0.176 * l + variation, 0.225, 0.435)
			: clamp(0.835 + 0.084 * l + variation * 0.65, 0.815, 0.935);
		const chroma = palette?.monochrome
			? Math.min(c * 0.18, 0.005)
			: Math.min(c * (dark ? 0.78 : 0.3), dark ? 0.106 : 0.046);
		return oklchToRgb(lightness, chroma, h).map(toLinear);
	});
}

// A cubic B-spline uses only nonnegative weights, so interpolation cannot
// overshoot the gamut-mapped points or reintroduce edges from the source.
function splineSamples(index: number) {
	const pos = (index / (FIELD_SIZE - 1)) * (GRID - 1);
	const base = Math.floor(pos);
	const t = pos - base;
	const weights = [
		(1 - t) ** 3 / 6,
		(4 - 6 * t * t + 3 * t ** 3) / 6,
		(1 + 3 * t + 3 * t * t - 3 * t ** 3) / 6,
		t ** 3 / 6,
	];
	return weights.map((weight, i) => ({
		weight,
		point: clamp(base + i - 1, 0, GRID - 1),
	}));
}

const samples = Array.from({ length: FIELD_SIZE }, (_, index) =>
	splineSamples(index),
);

export async function buildBackgroundField(
	theme: MusicThemeState,
	themeEnabled: boolean,
	signal: AbortSignal,
	neutralColor?: string,
): Promise<BackgroundField | undefined> {
	if (signal.aborted) return;
	const pixels =
		themeEnabled && theme.blurDataUrl
			? await readInlineImage(theme.blurDataUrl, signal)
			: undefined;
	if (signal.aborted) return;
	const points = controlPoints(
		theme.mode,
		themeEnabled ? theme.palette : null,
		pixels,
		neutralColor,
	);
	const field = new Float32Array(FIELD_LENGTH);
	for (let y = 0; y < FIELD_SIZE; y++) {
		for (let x = 0; x < FIELD_SIZE; x++) {
			const i = (y * FIELD_SIZE + x) * 4;
			for (const row of samples[y]) {
				for (const col of samples[x]) {
					const color = points[row.point * GRID + col.point];
					const weight = row.weight * col.weight;
					field[i] += color[0] * weight;
					field[i + 1] += color[1] * weight;
					field[i + 2] += color[2] * weight;
				}
			}
			field[i + 3] = 1;
		}
	}
	return field;
}
