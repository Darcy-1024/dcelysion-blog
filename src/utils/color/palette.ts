import {
	contrastRatio,
	ensureContrast,
	fitOklchToSrgb,
	formatOklch,
	type Oklab,
	type OklchTuple,
	oklabToOklch,
	oklchToRgb,
	rgbToOklab,
} from "./oklch";

export type { OklchTuple } from "./oklch";

export type CoverPaletteColors = {
	dominant: OklchTuple;
	secondary: OklchTuple;
	accent: OklchTuple;
	neutral: OklchTuple;
	monochrome: boolean;
};

export type CoverPaletteRecord = {
	fingerprint?: string;
	algorithmVersion: number;
	blurDataUrl?: string;
	generated: CoverPaletteColors;
	override?: Partial<CoverPaletteColors>;
};

export type ResolvedMusicThemeTokens = Record<
	| "--music-bg"
	| "--music-edge"
	| "--music-surface"
	| "--music-text"
	| "--music-text-muted"
	| "--music-accent"
	| "--music-accent-hover"
	| "--music-accent-soft"
	| "--music-on-accent"
	| "--music-ambient-a"
	| "--music-ambient-b"
	| "--music-glow"
	| "--music-border",
	string
>;

export const PALETTE_ALGORITHM_VERSION = 1;

const clamp = (value: number, min: number, max: number) =>
	Math.min(max, Math.max(min, value));

function rounded(l: number, c: number, h: number): OklchTuple {
	return [+clamp(l, 0, 1).toFixed(4), +c.toFixed(4), +h.toFixed(1) % 360];
}

function distanceSquared(
	[l, a, b]: Oklab,
	[otherL, otherA, otherB]: Oklab,
): number {
	return (l - otherL) ** 2 + (a - otherA) ** 2 + (b - otherB) ** 2;
}

type Cluster = { center: Oklab; count: number };

function clusterColors(samples: Oklab[], mean: Oklab): Cluster[] {
	const centers = [mean];
	while (centers.length < 7) {
		let farthest = mean;
		let maxDistance = 0;
		for (const sample of samples) {
			const distance = Math.min(
				...centers.map((center) => distanceSquared(sample, center)),
			);
			if (distance > maxDistance) {
				maxDistance = distance;
				farthest = sample;
			}
		}
		if (maxDistance < 0.04 ** 2) break;
		centers.push(farthest);
	}

	let clusters: Cluster[] = [];
	for (let iteration = 0; iteration < 12; iteration++) {
		const sums = centers.map(() => ({ center: [0, 0, 0] as Oklab, count: 0 }));
		for (const sample of samples) {
			let nearest = 0;
			let minimum = distanceSquared(sample, centers[0]);
			for (let i = 1; i < centers.length; i++) {
				const distance = distanceSquared(sample, centers[i]);
				if (distance < minimum) {
					minimum = distance;
					nearest = i;
				}
			}
			const sum = sums[nearest];
			sum.center[0] += sample[0];
			sum.center[1] += sample[1];
			sum.center[2] += sample[2];
			sum.count++;
		}
		clusters = sums.filter(({ count }) => count > 0);
		for (const { center, count } of clusters) {
			center[0] /= count;
			center[1] /= count;
			center[2] /= count;
		}
		centers.splice(0, centers.length, ...clusters.map(({ center }) => center));
	}

	// Combine nearby colors in area order so a narrow gradient cannot take several roles.
	const merged: Cluster[] = [];
	for (const cluster of clusters.sort((a, b) => b.count - a.count)) {
		const nearby = merged.find(
			({ center }) => distanceSquared(center, cluster.center) < 0.055 ** 2,
		);
		if (!nearby) {
			merged.push(cluster);
			continue;
		}
		const share = cluster.count / (nearby.count + cluster.count);
		nearby.center[0] += (cluster.center[0] - nearby.center[0]) * share;
		nearby.center[1] += (cluster.center[1] - nearby.center[1]) * share;
		nearby.center[2] += (cluster.center[2] - nearby.center[2]) * share;
		nearby.count += cluster.count;
	}
	return merged;
}

export function extractCoverPaletteFromRgba(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
): CoverPaletteColors | null {
	if (
		!Number.isSafeInteger(width) ||
		!Number.isSafeInteger(height) ||
		width <= 0 ||
		height <= 0 ||
		rgba.length !== width * height * 4
	)
		return null;

	const samples: Oklab[] = [];
	const sum: Oklab = [0, 0, 0];
	let saturated = 0;
	for (let i = 0; i < rgba.length; i += 4) {
		if (rgba[i + 3] < 128) continue;
		const sample = rgbToOklab(rgba[i], rgba[i + 1], rgba[i + 2]);
		samples.push(sample);
		sum[0] += sample[0];
		sum[1] += sample[1];
		sum[2] += sample[2];
		if (Math.hypot(sample[1], sample[2]) >= 0.035) saturated++;
	}
	const count = samples.length;
	if (count === 0) return null;
	const mean: Oklab = [sum[0] / count, sum[1] / count, sum[2] / count];
	if (saturated / count < 0.06) {
		const { l, c, h } = oklabToOklch(...mean);
		const tint = Math.min(0.012, c * 0.6);
		const hue = tint < 0.0001 ? 0 : h;
		const dominant = clamp(l, 0.29, 0.58);
		return {
			dominant: rounded(dominant, tint, hue),
			secondary: rounded(dominant + 0.16, tint * 0.8, hue),
			accent: rounded(dominant + 0.27, tint, hue),
			neutral: rounded(0.49, tint * 0.4, hue),
			monochrome: true,
		};
	}

	const clusters = clusterColors(samples, mean).map(
		({ center, count: area }) => ({
			center,
			share: area / count,
			...oklabToOklch(...center),
		}),
	);
	type Candidate = (typeof clusters)[number];
	const best = (candidates: Candidate[], score: (color: Candidate) => number) =>
		candidates.reduce((winner, candidate) =>
			score(candidate) > score(winner) ? candidate : winner,
		);
	const visibility = ({ l }: Candidate) => 1 - Math.abs(l - 0.57);
	const dominant = best(
		clusters,
		(color) =>
			Math.sqrt(color.share) * (0.45 + 4 * color.c) * visibility(color),
	);
	const distinct = clusters.filter(
		(color) =>
			color.share >= 0.025 &&
			distanceSquared(color.center, dominant.center) >= 0.1 ** 2,
	);
	const secondary = distinct.length
		? best(
				distinct,
				(color) =>
					Math.sqrt(color.share) *
					(0.35 + 5 * color.c) *
					visibility(color) *
					Math.min(
						0.3,
						Math.sqrt(distanceSquared(color.center, dominant.center)),
					),
			)
		: dominant;
	const accent = best(clusters, (color) =>
		color.share >= 0.015
			? color.c * visibility(color) ** 2 * (0.8 + 0.2 * Math.sqrt(color.share))
			: 0,
	);
	const neutral = best(
		clusters,
		(color) => Math.sqrt(color.share) / (0.03 + color.c),
	);
	return {
		dominant: rounded(dominant.l, dominant.c, dominant.h),
		secondary: rounded(secondary.l, secondary.c, secondary.h),
		accent: rounded(accent.l, accent.c, accent.h),
		neutral: rounded(neutral.l, Math.min(0.04, neutral.c), neutral.h),
		monochrome: false,
	};
}

export function mergePaletteRecord(
	record: CoverPaletteRecord,
): CoverPaletteColors {
	return { ...record.generated, ...record.override };
}

export function resolveMusicThemeTokens(
	palette: CoverPaletteColors,
	mode: "light" | "dark",
): ResolvedMusicThemeTokens {
	const dark = mode === "dark";
	const { dominant, secondary, neutral, monochrome } = palette;
	const [accentL, accentC, accentH] = palette.accent;
	const [neutralL, neutralC, neutralH] = neutral;
	const tint = monochrome ? 0.012 : 0.03;
	const neutralTint = Math.min(neutralC, tint);
	const bgLightness = dark ? 0.16 + neutralL * 0.06 : 0.95 + neutralL * 0.035;
	const bg = fitOklchToSrgb(bgLightness, neutralTint * 0.7, neutralH);
	const surface = fitOklchToSrgb(
		bgLightness + (dark ? 0.052 : 0.014),
		neutralTint * 0.5,
		neutralH,
	);
	const bgRgb = oklchToRgb(...bg);
	const surfaceRgb = oklchToRgb(...surface);
	// For dark text, the darker background constrains contrast. For light text, the lighter one does.
	const textBackground = dark ? surfaceRgb : bgRgb;
	const text = ensureContrast(
		[dark ? 0.94 : 0.22, neutralTint, neutralH],
		textBackground,
		4.55,
	);
	const muted = ensureContrast(
		[dark ? 0.71 : 0.5, neutralTint, neutralH],
		textBackground,
		4.55,
	);
	const accentChroma = Math.min(accentC, monochrome ? 0.012 : 0.17);
	const accentLuminance = dark
		? clamp(accentL, 0.63, 0.78)
		: clamp(accentL, 0.43, 0.62);
	const accent = ensureContrast(
		[accentLuminance, accentChroma, accentH],
		bgRgb,
		3.05,
		dark ? 1 : 0,
	);
	const hover = ensureContrast(
		[accent[0] + (dark ? 0.06 : -0.06), accentChroma, accentH],
		bgRgb,
		3.05,
		dark ? 1 : 0,
	);
	const accentRgb = oklchToRgb(...accent);
	const onAccent =
		contrastRatio([0, 0, 0], accentRgb) >=
		contrastRatio([255, 255, 255], accentRgb)
			? 0
			: 1;
	const ambient = ([l, c, h]: OklchTuple, alpha: number) =>
		formatOklch(
			...fitOklchToSrgb(
				clamp(l, 0.38, 0.76),
				Math.min(c, monochrome ? 0.012 : 0.14),
				h,
			),
			alpha,
		);

	// Blend in OKLab so nearby hues mix correctly across the 0° boundary.
	const edgeMix: Oklab = [0, 0, 0];
	const edgeColors = [
		[dominant, 0.55],
		[secondary, 0.25],
		[neutral, 0.2],
	] as const;
	for (const [[l, c, h], weight] of edgeColors) {
		const radians = (h * Math.PI) / 180;
		edgeMix[0] += l * weight;
		edgeMix[1] += c * Math.cos(radians) * weight;
		edgeMix[2] += c * Math.sin(radians) * weight;
	}
	const { l: edgeL, c: edgeC, h: edgeH } = oklabToOklch(...edgeMix);
	const edge = fitOklchToSrgb(
		dark ? 0.26 + edgeL * 0.07 : 0.88 + edgeL * 0.05,
		Math.min(
			edgeC * (dark ? 0.5 : 0.25),
			monochrome ? 0.01 : dark ? 0.07 : 0.035,
		),
		edgeH,
	);

	return {
		"--music-bg": formatOklch(...bg),
		"--music-edge": formatOklch(...edge),
		"--music-surface": formatOklch(...surface),
		"--music-text": formatOklch(...text),
		"--music-text-muted": formatOklch(...muted),
		"--music-accent": formatOklch(...accent),
		"--music-accent-hover": formatOklch(...hover),
		"--music-accent-soft": formatOklch(...accent, dark ? 0.2 : 0.13),
		"--music-on-accent": formatOklch(onAccent, 0, 0),
		"--music-ambient-a": ambient(dominant, dark ? 0.32 : 0.19),
		"--music-ambient-b": ambient(secondary, dark ? 0.27 : 0.15),
		"--music-glow": formatOklch(...accent, dark ? 0.36 : 0.22),
		"--music-border": formatOklch(
			dark ? 0.84 : 0.32,
			neutralTint,
			neutralH,
			0.19,
		),
	};
}

export function normalizeCoverKey(url: string): string {
	return url.trim().split("#", 1)[0].trimEnd();
}
