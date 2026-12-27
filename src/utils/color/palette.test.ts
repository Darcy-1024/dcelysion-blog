import assert from "node:assert/strict";
import test from "node:test";
import {
	contrastRatio,
	type OklchTuple,
	oklchToRgb,
	rgbToOklch,
} from "./oklch.js";
import {
	type CoverPaletteColors,
	extractCoverPaletteFromRgba,
	mergePaletteRecord,
	normalizeCoverKey,
	resolveMusicThemeTokens,
} from "./palette.js";

type Rgba = [number, number, number, number?];

function createImage(
	width: number,
	height: number,
	pixel: (x: number, y: number) => Rgba,
) {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [r, g, b, a = 255] = pixel(x, y);
			const index = (y * width + x) * 4;
			data[index] = r;
			data[index + 1] = g;
			data[index + 2] = b;
			data[index + 3] = a;
		}
	}
	return { data, width, height };
}

function parseOklchToken(token: string) {
	const match =
		/^oklch\(\s*([-\d.e+]+)\s+([-\d.e+]+)\s+([-\d.e+]+)(?:\s*\/\s*([-\d.e+]+))?\s*\)$/.exec(
			token,
		);
	if (!match) throw new Error(`invalid oklch token: ${token}`);
	const [, l, c, h, alpha] = match;
	return {
		l: Number(l),
		c: Number(c),
		h: Number(h),
		alpha: alpha === undefined ? undefined : Number(alpha),
	};
}

function tokenRgb(token: string) {
	const { l, c, h } = parseOklchToken(token);
	return oklchToRgb(l, c, h);
}

function assertReadableTokens(
	palette: CoverPaletteColors,
	mode: "light" | "dark",
) {
	const tokens = resolveMusicThemeTokens(palette, mode);
	const bg = tokenRgb(tokens["--music-bg"]);
	const accent = tokenRgb(tokens["--music-accent"]);
	const onAccent = tokenRgb(tokens["--music-on-accent"]);
	const text = tokenRgb(tokens["--music-text"]);
	const muted = tokenRgb(tokens["--music-text-muted"]);

	const textContrast = contrastRatio(text, bg);
	const mutedContrast = contrastRatio(muted, bg);
	const onAccentContrast = contrastRatio(onAccent, accent);
	const accentContrast = contrastRatio(accent, bg);
	assert.ok(
		textContrast >= 4.5,
		`${mode} text/bg contrast ${textContrast} < 4.5`,
	);
	assert.ok(
		mutedContrast >= 4.5,
		`${mode} muted/bg contrast ${mutedContrast} < 4.5`,
	);
	assert.ok(
		onAccentContrast >= 4.5,
		`${mode} onAccent/accent contrast ${onAccentContrast} < 4.5`,
	);
	assert.ok(
		accentContrast >= 3,
		`${mode} accent/bg contrast ${accentContrast} < 3`,
	);
	return tokens;
}

function assertValidTuple([l, c, h]: OklchTuple) {
	assert.ok(Number.isFinite(l) && l >= 0 && l <= 1, `lightness ${l}`);
	assert.ok(Number.isFinite(c) && c >= 0, `chroma ${c}`);
	assert.ok(Number.isFinite(h) && h >= 0 && h <= 360, `hue ${h}`);
}

function circularHueDistance(a: number, b: number) {
	const delta = Math.abs(a - b) % 360;
	return Math.min(delta, 360 - delta);
}

test("rgbToOklch and oklchToRgb round-trip in-gamut colors and contrast ratios", () => {
	const samples: Rgba[] = [
		[200, 80, 40],
		[30, 120, 220],
		[12, 140, 90],
		[240, 235, 220],
		[255, 0, 0],
		[0, 0, 255],
		[255, 255, 0],
		[0, 255, 255],
	];
	for (const [r, g, b] of samples) {
		const { l, c, h } = rgbToOklch(r, g, b);
		const roundTripped = oklchToRgb(l, c, h);
		assert.ok(
			Math.abs(roundTripped[0] - r) < 0.01,
			`r ${roundTripped[0]} vs ${r}`,
		);
		assert.ok(
			Math.abs(roundTripped[1] - g) < 0.01,
			`g ${roundTripped[1]} vs ${g}`,
		);
		assert.ok(
			Math.abs(roundTripped[2] - b) < 0.01,
			`b ${roundTripped[2]} vs ${b}`,
		);
	}

	assert.ok(Math.abs(contrastRatio([0, 0, 0], [255, 255, 255]) - 21) < 0.01);
	assert.ok(Math.abs(contrastRatio([12, 34, 56], [12, 34, 56]) - 1) < 1e-9);
});

test("red and blue split cover keeps both hues instead of averaging into purple or gray", () => {
	const image = createImage(32, 32, (x) =>
		x < 16 ? [255, 0, 0] : [0, 0, 255],
	);
	const palette = extractCoverPaletteFromRgba(
		image.data,
		image.width,
		image.height,
	);
	assert.ok(palette);
	assert.equal(palette.monochrome, false);
	assertValidTuple(palette.dominant);
	assertValidTuple(palette.secondary);

	const isRed = (hue: number) => hue <= 60 || hue >= 340;
	const isBlue = (hue: number) => hue >= 220 && hue <= 300;
	const dominantHue = palette.dominant[2];
	const secondaryHue = palette.secondary[2];
	assert.ok(
		(isRed(dominantHue) && isBlue(secondaryHue)) ||
			(isBlue(dominantHue) && isRed(secondaryHue)),
		`expected one red and one blue hue, got ${dominantHue} and ${secondaryHue}`,
	);
	assert.ok(circularHueDistance(dominantHue, secondaryHue) > 120);
	assert.ok(
		palette.dominant[1] > 0.15,
		`dominant chroma ${palette.dominant[1]}`,
	);
	assert.ok(
		palette.secondary[1] > 0.15,
		`secondary chroma ${palette.secondary[1]}`,
	);
	assert.ok(palette.accent[1] > 0.15, `accent chroma ${palette.accent[1]}`);

	assertReadableTokens(palette, "light");
	assertReadableTokens(palette, "dark");
});

test("grayscale gradient cover is monochrome with near-zero chroma and readable tokens", () => {
	const image = createImage(64, 64, (x) => {
		const value = Math.round((x / 63) * 255);
		return [value, value, value];
	});
	const palette = extractCoverPaletteFromRgba(
		image.data,
		image.width,
		image.height,
	);
	assert.ok(palette);
	assert.equal(palette.monochrome, true);
	for (const tuple of [
		palette.dominant,
		palette.secondary,
		palette.accent,
		palette.neutral,
	]) {
		assertValidTuple(tuple);
		assert.ok(tuple[1] <= 0.02, `palette chroma ${tuple[1]}`);
	}

	for (const mode of ["light", "dark"] as const) {
		const tokens = assertReadableTokens(palette, mode);
		for (const [name, token] of Object.entries(tokens)) {
			const parsed = parseOklchToken(token);
			assert.ok(
				parsed.c <= 0.02,
				`${mode} ${name} chroma ${parsed.c} should stay near grayscale`,
			);
		}
	}
});

test("pure black and pure white covers resolve to valid readable palettes", () => {
	for (const value of [0, 255]) {
		const image = createImage(8, 8, () => [value, value, value]);
		const palette = extractCoverPaletteFromRgba(
			image.data,
			image.width,
			image.height,
		);
		assert.ok(palette, `value ${value}`);
		assertValidTuple(palette.dominant);
		assertValidTuple(palette.secondary);
		assertValidTuple(palette.accent);
		assertValidTuple(palette.neutral);
		for (const tuple of [
			palette.dominant,
			palette.secondary,
			palette.accent,
			palette.neutral,
		]) {
			assert.ok(tuple[1] <= 0.02, `value ${value} chroma ${tuple[1]}`);
		}
		assertReadableTokens(palette, "light");
		assertReadableTokens(palette, "dark");
	}
});

test("bright yellow and fluorescent magenta/cyan covers keep contrast floors in both modes", () => {
	const cases: Array<[string, Rgba]> = [
		["bright yellow", [255, 255, 0]],
		["fluorescent magenta", [255, 0, 255]],
		["fluorescent cyan", [0, 255, 255]],
	];
	for (const [name, rgb] of cases) {
		const image = createImage(8, 8, () => rgb);
		const palette = extractCoverPaletteFromRgba(
			image.data,
			image.width,
			image.height,
		);
		assert.ok(palette, name);
		assert.equal(palette.monochrome, false, name);
		assertValidTuple(palette.accent);
		assert.ok(palette.accent[1] > 0.1, `${name} accent chroma`);
		for (const mode of ["light", "dark"] as const) {
			assertReadableTokens(palette, mode);
		}
	}
});

test("palette extraction is deterministic and ignores transparent pixels", () => {
	const image = createImage(16, 16, (x, y) => {
		if (x < 8) return [255, 0, 0];
		if (y < 8) return [0, 255, 0];
		return [0, 0, 255];
	});
	const first = extractCoverPaletteFromRgba(
		image.data,
		image.width,
		image.height,
	);
	const second = extractCoverPaletteFromRgba(
		image.data,
		image.width,
		image.height,
	);
	assert.ok(first);
	assert.deepEqual(first, second);

	const transparent = createImage(8, 8, () => [255, 0, 0, 0]);
	assert.equal(
		extractCoverPaletteFromRgba(
			transparent.data,
			transparent.width,
			transparent.height,
		),
		null,
	);
	const lowAlpha = createImage(8, 8, () => [255, 0, 0, 127]);
	assert.equal(
		extractCoverPaletteFromRgba(lowAlpha.data, lowAlpha.width, lowAlpha.height),
		null,
	);
	const boundaryAlpha = createImage(4, 4, () => [255, 0, 0, 128]);
	const boundaryPalette = extractCoverPaletteFromRgba(
		boundaryAlpha.data,
		boundaryAlpha.width,
		boundaryAlpha.height,
	);
	assert.ok(boundaryPalette);
	assert.ok(boundaryPalette.dominant[1] > 0.15);

	const mixed = createImage(8, 8, (x) =>
		x < 4 ? [255, 0, 0, 255] : [0, 0, 255, 0],
	);
	const mixedPalette = extractCoverPaletteFromRgba(
		mixed.data,
		mixed.width,
		mixed.height,
	);
	assert.ok(mixedPalette);
	assert.equal(mixedPalette.monochrome, false);
	assert.ok(circularHueDistance(mixedPalette.dominant[2], 29.2) < 10);
	assert.ok(circularHueDistance(mixedPalette.secondary[2], 29.2) < 10);
	assert.ok(circularHueDistance(mixedPalette.accent[2], 29.2) < 10);
});

test("mergePaletteRecord applies override and normalizeCoverKey trims hash fragments", () => {
	const generated: CoverPaletteColors = {
		dominant: [0.5, 0.1, 20],
		secondary: [0.6, 0.08, 40],
		accent: [0.62, 0.12, 20],
		neutral: [0.49, 0.01, 20],
		monochrome: false,
	};
	const override: Partial<CoverPaletteColors> = {
		dominant: [0.4, 0.2, 200],
		accent: [0.55, 0.17, 210],
		monochrome: true,
	};
	const merged = mergePaletteRecord({
		algorithmVersion: 1,
		generated,
		override,
	});
	assert.deepEqual(merged.dominant, [0.4, 0.2, 200]);
	assert.deepEqual(merged.accent, [0.55, 0.17, 210]);
	assert.equal(merged.monochrome, true);
	assert.deepEqual(merged.secondary, generated.secondary);
	assert.deepEqual(merged.neutral, generated.neutral);
	assert.deepEqual(generated.dominant, [0.5, 0.1, 20]);

	const unchanged = mergePaletteRecord({
		algorithmVersion: 1,
		generated,
	});
	assert.deepEqual(unchanged, generated);

	assert.equal(
		normalizeCoverKey("  https://cdn.example.com/covers/a.jpg#palette  "),
		"https://cdn.example.com/covers/a.jpg",
	);
	assert.equal(
		normalizeCoverKey("/covers/a.jpg#first#second"),
		"/covers/a.jpg",
	);
	assert.equal(normalizeCoverKey("  /covers/b.webp  "), "/covers/b.webp");
	assert.equal(normalizeCoverKey("  #only-fragment  "), "");
});
