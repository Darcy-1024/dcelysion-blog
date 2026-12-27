export type Rgb = [number, number, number];
export type Oklab = [number, number, number];
export type OklchTuple = [number, number, number];

function toLinear(value: number): number {
	const s = value / 255;
	return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Convert sRGB channels in the range 0–255 to OKLab. */
export function rgbToOklab(r255: number, g255: number, b255: number): Oklab {
	const r = toLinear(r255);
	const g = toLinear(g255);
	const b = toLinear(b255);

	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

export function oklabToOklch(
	l: number,
	a: number,
	b: number,
): { l: number; c: number; h: number } {
	const c = Math.hypot(a, b);
	let h = (Math.atan2(b, a) * 180) / Math.PI;
	if (h < 0) h += 360;
	return { l, c, h };
}

export function rgbToOklch(
	r: number,
	g: number,
	b: number,
): { l: number; c: number; h: number } {
	return oklabToOklch(...rgbToOklab(r, g, b));
}

const clampUnit = (value: number) => Math.max(0, Math.min(1, value));

function oklchToLinearRgb(l: number, c: number, h: number): Rgb {
	const radians = (h * Math.PI) / 180;
	const a = c * Math.cos(radians);
	const b = c * Math.sin(radians);
	const ls = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const ms = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const ss = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * ls - 3.3077115913 * ms + 0.2309699292 * ss,
		-1.2684380046 * ls + 2.6097574011 * ms - 0.3413193965 * ss,
		-0.0041960863 * ls - 0.7034186147 * ms + 1.707614701 * ss,
	];
}

/** Fit to sRGB by reducing chroma at a fixed lightness and hue. */
export function fitOklchToSrgb(
	lightness: number,
	chroma: number,
	h: number,
): OklchTuple {
	const l = clampUnit(lightness);
	const c = Math.max(0, chroma);
	if (l === 0 || l === 1) return [l, 0, h];
	const inGamut = (chroma: number) =>
		oklchToLinearRgb(l, chroma, h).every(
			(channel) => channel >= 0 && channel <= 1,
		);
	if (inGamut(c)) return [l, c, h];
	let low = 0;
	let high = c;
	for (let i = 0; i < 20; i++) {
		const mid = (low + high) / 2;
		if (inGamut(mid)) low = mid;
		else high = mid;
	}
	return [l, low, h];
}

/** Return sRGB channels in the range 0–255, retaining fractional values. */
export function oklchToRgb(l: number, c: number, h: number): Rgb {
	const [r, g, b] = oklchToLinearRgb(...fitOklchToSrgb(l, c, h));
	const encode = (value: number) => {
		const linear = clampUnit(value);
		return (
			255 *
			(linear <= 0.0031308
				? 12.92 * linear
				: 1.055 * linear ** (1 / 2.4) - 0.055)
		);
	};
	return [encode(r), encode(g), encode(b)];
}

export function formatOklch(
	l: number,
	c: number,
	h: number,
	alpha?: number,
): string {
	return `oklch(${+l.toFixed(6)} ${+c.toFixed(6)} ${+h.toFixed(3)}${alpha === undefined ? "" : ` / ${clampUnit(alpha)}`})`;
}

export function relativeLuminance([r, g, b]: Readonly<Rgb>): number {
	return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(
	rgb1: Readonly<Rgb>,
	rgb2: Readonly<Rgb>,
): number {
	const first = relativeLuminance(rgb1);
	const second = relativeLuminance(rgb2);
	return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Adjust lightness toward the specified endpoint, defaulting to the nearer viable direction. */
export function ensureContrast(
	[l, c, h]: Readonly<OklchTuple>,
	background: Readonly<Rgb>,
	target: number,
	toward?: 0 | 1,
): OklchTuple {
	const ratio = (lightness: number) =>
		contrastRatio(oklchToRgb(lightness, c, h), background);
	if (ratio(l) >= target) return fitOklchToSrgb(l, c, h);

	const search = (endpoint: 0 | 1) => {
		if (ratio(endpoint) < target) return endpoint;
		let passing: number = endpoint;
		let failing = l;
		for (let i = 0; i < 20; i++) {
			const mid = (passing + failing) / 2;
			if (ratio(mid) >= target) passing = mid;
			else failing = mid;
		}
		return passing;
	};
	if (toward !== undefined && ratio(toward) >= target) {
		return fitOklchToSrgb(search(toward), c, h);
	}
	const darker = search(0);
	const lighter = search(1);
	const darkRatio = ratio(darker);
	const lightRatio = ratio(lighter);
	if (darkRatio < target || lightRatio < target) {
		return fitOklchToSrgb(darkRatio > lightRatio ? darker : lighter, c, h);
	}
	return fitOklchToSrgb(l - darker <= lighter - l ? darker : lighter, c, h);
}
