import {
	type CoverPaletteColors,
	type CoverPaletteRecord,
	extractCoverPaletteFromRgba,
	mergePaletteRecord,
	normalizeCoverKey,
	PALETTE_ALGORITHM_VERSION,
	type ResolvedMusicThemeTokens,
	resolveMusicThemeTokens,
} from "./color/palette";

type PaletteMap = Record<string, CoverPaletteRecord>;
type Mode = "light" | "dark";

export interface MusicThemeState {
	key: string;
	mode: Mode;
	palette: CoverPaletteColors | null;
	blurDataUrl?: string;
	tokens: ResolvedMusicThemeTokens | null;
	pending: boolean;
}

const storageKey = `firefly:music-palettes:${PALETTE_ALGORITHM_VERSION}`;
const cacheLimit = 24;
const cache = new Map<string, CoverPaletteColors | null>();
const inFlight = new Map<string, Promise<CoverPaletteColors | null>>();
const subscribers = new Set<(state: MusicThemeState) => void>();
const currentMode = (): Mode =>
	document.documentElement.classList.contains("dark") ? "dark" : "light";

let observer: MutationObserver | undefined;
let requestVersion = 0;
let state: MusicThemeState = {
	key: "",
	mode: "light",
	palette: null,
	tokens: null,
	pending: false,
};

function publish(next: Omit<MusicThemeState, "mode" | "tokens">) {
	const mode = currentMode();
	state = {
		...next,
		mode,
		tokens: next.palette ? resolveMusicThemeTokens(next.palette, mode) : null,
	};
	for (const subscriber of subscribers) subscriber(state);
}

function initialize() {
	if (observer) return;
	try {
		const entries: [string, CoverPaletteColors][] = JSON.parse(
			sessionStorage.getItem(storageKey) ?? "[]",
		);
		for (const [key, palette] of entries.slice(-cacheLimit)) {
			if (
				typeof key === "string" &&
				typeof palette?.monochrome === "boolean" &&
				[
					palette.dominant,
					palette.secondary,
					palette.accent,
					palette.neutral,
				].every(
					(color) =>
						Array.isArray(color) &&
						color.length === 3 &&
						color.every(Number.isFinite),
				)
			)
				cache.set(key, palette);
		}
	} catch {
		// Storage is optional.
	}
	observer = new MutationObserver(() => {
		if (state.mode !== currentMode()) publish(state);
	});
	observer.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class"],
	});
}

function extractCover(key: string): Promise<CoverPaletteColors | null> {
	return new Promise((resolve) => {
		const image = new Image();
		const finish = (palette: CoverPaletteColors | null) => {
			window.clearTimeout(timeout);
			image.onload = null;
			image.onerror = null;
			resolve(palette);
		};
		const timeout = window.setTimeout(() => finish(null), 3500);
		image.crossOrigin = "anonymous";
		image.onerror = () => finish(null);
		image.onload = () => {
			try {
				const size = 64;
				const canvas = document.createElement("canvas");
				canvas.width = size;
				canvas.height = size;
				const context = canvas.getContext("2d");
				if (!context) return finish(null);
				context.drawImage(image, 0, 0, size, size);
				finish(
					extractCoverPaletteFromRgba(
						context.getImageData(0, 0, size, size).data,
						size,
						size,
					),
				);
			} catch {
				finish(null);
			}
		};
		image.src = key;
	});
}

export function setMusicThemeCover(
	cover: string,
	coverPalettes?: PaletteMap,
): void {
	initialize();
	const key = normalizeCoverKey(cover);
	if (key === state.key) return;
	const version = ++requestVersion;
	const record = coverPalettes?.[key];
	if (record) {
		publish({
			key,
			palette: mergePaletteRecord(record),
			blurDataUrl: record.blurDataUrl,
			pending: false,
		});
		return;
	}

	const cached = cache.get(key);
	if (!key || cached !== undefined) {
		publish({ key, palette: cached ?? null, pending: false });
		return;
	}

	publish({ key, palette: null, pending: true });
	let task = inFlight.get(key);
	if (!task) {
		task = extractCover(key).then((palette) => {
			inFlight.delete(key);
			if (cache.size >= cacheLimit) {
				const oldest = cache.keys().next();
				if (!oldest.done) cache.delete(oldest.value);
			}
			cache.set(key, palette);
			if (palette) {
				try {
					sessionStorage.setItem(
						storageKey,
						JSON.stringify([...cache].filter(([, value]) => value)),
					);
				} catch {
					// The in-memory cache remains available.
				}
			}
			return palette;
		});
		inFlight.set(key, task);
	}

	void task.then((palette) => {
		if (requestVersion === version && state.key === key) {
			publish({ key, palette, pending: false });
		}
	});
}

export function getMusicThemeState(): MusicThemeState {
	return state;
}

export function subscribeMusicTheme(
	callback: (state: MusicThemeState) => void,
): () => void {
	subscribers.add(callback);
	return () => {
		subscribers.delete(callback);
	};
}

export function musicCoverTexture(source: string): string {
	const escaped = source.replace(/["\\\s]/g, encodeURIComponent);
	return escaped ? `url("${escaped}")` : "none";
}

export function clearMusicThemeVars(element: HTMLElement): void {
	for (const name of Array.from(element.style)) {
		if (name.startsWith("--music-")) element.style.removeProperty(name);
	}
}

export function applyMusicThemeVars(
	element: HTMLElement,
	tokens: ResolvedMusicThemeTokens | null,
): void {
	if (!tokens) {
		clearMusicThemeVars(element);
		return;
	}
	for (const [name, value] of Object.entries(tokens)) {
		element.style.setProperty(name, value);
	}
}
