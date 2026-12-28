import { createMusicBackground } from "@/scripts/music-background";
import { bindMusicMotion } from "@/scripts/music-motion";
import { normalizeCoverKey } from "@/utils/color/palette";
import { assignMedia } from "@/utils/media-client";
import { formatTime, lyricIndexAt, wordProgressAt } from "@/utils/media-text";
import {
	applyMusicThemeVars,
	clearMusicThemeVars,
	getMusicThemeState,
	type MusicThemeState,
	musicCoverTexture,
	subscribeMusicTheme,
} from "@/utils/music-theme";
import { registerPageFeature } from "@/utils/page-lifecycle";

type MusicManagerApi = NonNullable<Window["__fireflyMusic"]>;
type MusicManagerState = ReturnType<MusicManagerApi["getState"]>;
type MusicTrack = MusicManagerState["playlist"][number];
type LyricLine = MusicManagerState["lyrics"][number];

const lyricWordBudget = 200;

function createLyricWordInk(
	text: string,
	words: NonNullable<LyricLine["words"]>,
) {
	if (words.length > lyricWordBudget) return;
	const fragment = document.createDocumentFragment();
	const parts = words.map(() => [] as HTMLSpanElement[]);
	const ends: number[] = [];
	let length = 0;
	for (const word of words) {
		length += word.text.length;
		ends.push(length);
	}
	let count = 0;
	let offset = 0;
	let index = 0;
	const appendUntil = (
		end: number,
		parent: DocumentFragment | HTMLSpanElement,
	) => {
		while (offset < end && count <= lyricWordBudget) {
			const stop = Math.min(end, ends[index]);
			const part = document.createElement("span");
			part.className = "am-lyric-word";
			part.dataset.wordState = "idle";
			const word = words[index];
			if (word.endMs !== undefined) {
				part.dataset.wordTimed = "";
				const size = stop - offset;
				if (size > 0 && size < word.text.length) {
					// A group boundary can divide a timed segment into inline spans.
					const start = ends[index] - word.text.length;
					part.style.setProperty(
						"--am-word-scale",
						String(word.text.length / size),
					);
					part.style.setProperty(
						"--am-word-offset",
						`${((offset - start) / size) * 100}%`,
					);
				}
			}
			part.textContent = text.slice(offset, stop);
			parent.append(part);
			parts[index].push(part);
			count++;
			offset = stop;
			if (stop === ends[index]) index++;
		}
	};

	// Group only Latin words that cross a timing boundary. The spaces and
	// punctuation outside the group keep their normal line-breaking behavior.
	let boundary = 0;
	for (const token of text.matchAll(
		/\p{Script=Latin}[\p{Script=Latin}\p{M}]*(?:['’][\p{Script=Latin}\p{M}]+)*/gu,
	)) {
		const start = token.index;
		const end = start + token[0].length;
		while (ends[boundary] <= start) boundary++;
		if (ends[boundary] >= end) continue;
		appendUntil(start, fragment);
		const group = document.createElement("span");
		group.className = "am-lyric-word-group";
		fragment.append(group);
		count++;
		appendUntil(end, group);
		if (count > lyricWordBudget) return;
	}
	appendUntil(text.length, fragment);
	if (count > lyricWordBudget) return;
	return { fragment, parts, count, completed: 0, active: -1, progress: -1 };
}

type LyricWordInk = NonNullable<ReturnType<typeof createLyricWordInk>>;

interface VinylI18n {
	nowPlaying: string;
	paused: string;
	ready: string;
	buffering: string;
	modeList: string;
	modeOne: string;
	modeRandom: string;
	play: string;
	pause: string;
	noCover: string;
	noSongs: string;
	instrumental: string;
	instrumentalHint: string;
	noLyrics: string;
	loadingLyrics: string;
	failedLyrics: string;
	invalidLyrics: string;
	error: string;
}

function bindSlider(
	slider: HTMLElement,
	wrap: HTMLElement | null,
	read: () => number,
	write: (ratio: number) => void,
	cleanups: Array<() => void>,
	preview?: (ratio: number) => void,
): void {
	let pointerId: number | null = null;
	const setScrubbing = (active: boolean) => {
		slider.dataset.dragging = active ? "true" : "false";
		if (wrap) wrap.dataset.scrubbing = active ? "true" : "false";
	};
	const update = (event: PointerEvent) => {
		const { left, width } = slider.getBoundingClientRect();
		if (width > 0) {
			const ratio = Math.max(0, Math.min(1, (event.clientX - left) / width));
			if (preview && event.type !== "pointerup") preview(ratio);
			else write(ratio);
		}
	};

	const onPointerDown = (event: PointerEvent) => {
		if (event.button !== 0 || pointerId !== null) return;
		pointerId = event.pointerId;
		slider.setPointerCapture(pointerId);
		setScrubbing(true);
		update(event);
	};
	const onPointerMove = (event: PointerEvent) => {
		if (event.pointerId === pointerId) update(event);
	};
	const onPointerUp = (event: PointerEvent) => {
		if (event.pointerId === pointerId) update(event);
	};
	const onLostCapture = () => {
		pointerId = null;
		setScrubbing(false);
		preview?.(read());
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const stepMap: Record<string, number> = {
			ArrowUp: 0.05,
			ArrowRight: 0.05,
			ArrowDown: -0.05,
			ArrowLeft: -0.05,
		};
		const step = stepMap[event.key];
		if (step === undefined && event.key !== "Home" && event.key !== "End") {
			return;
		}
		event.preventDefault();
		const next =
			event.key === "Home" ? 0 : event.key === "End" ? 1 : read() + step;
		write(Math.max(0, Math.min(1, next)));
	};

	slider.addEventListener("pointerdown", onPointerDown);
	slider.addEventListener("pointermove", onPointerMove);
	slider.addEventListener("pointerup", onPointerUp);
	slider.addEventListener("lostpointercapture", onLostCapture);
	slider.addEventListener("keydown", onKeyDown);

	cleanups.push(() => {
		slider.removeEventListener("pointerdown", onPointerDown);
		slider.removeEventListener("pointermove", onPointerMove);
		slider.removeEventListener("pointerup", onPointerUp);
		slider.removeEventListener("lostpointercapture", onLostCapture);
		slider.removeEventListener("keydown", onKeyDown);
	});
}

// Only scroll the inner list. scrollIntoView can also move the whole player.
function revealCurrent(deck: HTMLElement, smooth = false) {
	if (deck.dataset.activeTab !== "queue") return;
	const panel = deck.querySelector<HTMLElement>('[data-am-panel="queue"]');
	const item = panel?.querySelector<HTMLElement>('[aria-current="true"]');
	if (!panel || !item || panel.dataset.followPaused === "true") return;
	const top = item.offsetTop - (panel.clientHeight - item.offsetHeight) / 2;
	panel.scrollTo({
		top,
		behavior:
			smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches
				? "smooth"
				: "instant",
	});
}

interface PanelController {
	show: (tab: "queue" | "lyrics" | "closed", remember?: boolean) => void;
	toggle: (tab: "queue" | "lyrics") => void;
	getTab: () => string;
	onTabChange?: () => void;
}

function bindPanels(
	root: HTMLElement,
	cleanups: Array<() => void>,
	onTabChange?: (tab: string) => void,
): PanelController | null {
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const side = root.querySelector<HTMLElement>("[data-am-side]");
	const close = root.querySelector<HTMLButtonElement>("[data-am-close]");
	if (!deck || !side || !close) return null;
	const buttons = root.querySelectorAll<HTMLButtonElement>("[data-am-tab]");
	const panels = side.querySelectorAll<HTMLElement>("[data-am-panel]");
	const queuePanel = side.querySelector<HTMLElement>('[data-am-panel="queue"]');
	const nowEl = root.querySelector<HTMLElement>(".am-now");
	const artworkWrap = root.querySelector<HTMLElement>(".am-artwork-wrap");
	const key = "music-vinyl-panel";
	const controller = new AbortController();
	const { signal } = controller;
	cleanups.push(() => controller.abort());

	// Keep mobile mini-artwork GPU scale in sync with container dimensions.
	if (nowEl && artworkWrap) {
		const updateMiniScale = () => {
			const sizePx = artworkWrap.offsetWidth;
			if (sizePx <= 0) return;
			const rem =
				Number.parseFloat(
					getComputedStyle(document.documentElement).fontSize,
				) || 16;
			const vh = (window.visualViewport?.height ?? window.innerHeight) / 100;
			const miniPx = Math.min(4.5 * rem, Math.max(3.2 * rem, 8 * vh));
			const scale = Math.min(1, Math.max(0.05, miniPx / sizePx));
			nowEl.style.setProperty("--am-mini-scale", scale.toFixed(4));
		};
		updateMiniScale();
		if (typeof ResizeObserver !== "undefined") {
			const ro = new ResizeObserver(updateMiniScale);
			ro.observe(nowEl);
			cleanups.push(() => ro.disconnect());
		} else {
			window.addEventListener("resize", updateMiniScale, { signal });
		}
	}

	let queueObserver: IntersectionObserver | undefined;
	let queueLoaded = false;
	const startQueueThumbLoader = () => {
		if (queueLoaded) return;
		queueLoaded = true;
		const thumbs = Array.from(
			side.querySelectorAll<HTMLImageElement>("img[data-src]"),
		);
		if (thumbs.length === 0) return;
		if (!queuePanel || typeof IntersectionObserver === "undefined") {
			for (const thumb of thumbs) {
				if (thumb.dataset.src) {
					assignMedia(thumb, thumb.dataset.src);
					thumb.removeAttribute("data-src");
				}
			}
			return;
		}
		queueObserver = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					const img = entry.target as HTMLImageElement;
					const src = img.dataset.src;
					if (src) {
						assignMedia(img, src);
						img.removeAttribute("data-src");
					}
					queueObserver?.unobserve(img);
				}
			},
			{ root: queuePanel, rootMargin: "240px 0px" },
		);
		for (const thumb of thumbs) {
			queueObserver.observe(thumb);
		}
		cleanups.push(() => queueObserver?.disconnect());
	};

	const display = (tab: string, remember = true) => {
		// Lazily observe queue thumbnails only once the queue is actually opened.
		if (tab === "queue") {
			startQueueThumbLoader();
		}
		const closed = tab === "closed";
		if (closed && side.contains(document.activeElement)) {
			root
				.querySelector<HTMLButtonElement>('[data-am-tab][aria-expanded="true"]')
				?.focus({ preventScroll: true });
		}
		if (remember) deck.dataset.panelChanged = "true";
		deck.dataset.activeTab = tab;
		onTabChange?.(tab);
		if (tab === "lyrics" && remember)
			void window.__fireflyMusic?.requestLyrics();
		side.inert = closed;
		for (const button of buttons) {
			button.setAttribute(
				"aria-expanded",
				String(button.dataset.amTab === tab),
			);
		}
		// Keep the outgoing content visible until the fade finishes.
		if (!closed) {
			for (const panel of panels) {
				panel.classList.toggle("hidden", panel.dataset.amPanel !== tab);
			}
			revealCurrent(deck);
		}
		panelController.onTabChange?.();
		if (remember) {
			try {
				localStorage.setItem(key, tab);
			} catch {
				// The controls also work with storage disabled.
			}
		}
	};

	const panelController: PanelController = {
		show: (tab, remember = true) => display(tab, remember),
		toggle: (tab) =>
			display(deck.dataset.activeTab === tab ? "closed" : tab, true),
		getTab: () => deck.dataset.activeTab ?? "closed",
	};
	let initial = matchMedia("(max-width: 760px)").matches ? "closed" : "queue";
	try {
		const saved = localStorage.getItem(key);
		if (saved === "queue" || saved === "lyrics" || saved === "closed")
			initial = saved;
	} catch {
		// Fall back to the default for this viewport.
	}
	display(initial, false);

	for (const button of buttons) {
		const tab = button.dataset.amTab;
		if (!tab) continue;
		button.addEventListener(
			"click",
			() => {
				display(deck.dataset.activeTab === tab ? "closed" : tab);
			},
			{ signal },
		);
	}
	close.addEventListener("click", () => display("closed"), { signal });
	document.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Escape" && !event.defaultPrevented && !side.inert) {
				display("closed");
			}
		},
		{ signal },
	);

	return panelController;
}

interface QueueSearchController {
	open: () => void;
	close: (restoreFocus?: boolean) => void;
	clear: () => void;
	hasQuery: () => boolean;
}

function bindQueueSearch(
	root: HTMLElement,
	queueRows: HTMLButtonElement[],
	cleanups: Array<() => void>,
): QueueSearchController {
	const toggleBtn = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-search-toggle]",
	);
	const bar = root.querySelector<HTMLElement>("[data-vinyl-search-bar]");
	const input = root.querySelector<HTMLInputElement>(
		"[data-vinyl-search-input]",
	);
	const countEl = root.querySelector<HTMLElement>("[data-vinyl-search-count]");
	const clearBtn = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-search-clear]",
	);
	const emptyEl = root.querySelector<HTMLElement>("[data-vinyl-search-empty]");

	if (!toggleBtn || !bar || !input) {
		return {
			open: () => {},
			close: () => {},
			clear: () => {},
			hasQuery: () => false,
		};
	}

	const controller = new AbortController();
	const { signal } = controller;
	cleanups.push(() => controller.abort());

	let isOpen = false;
	const applyFilter = (raw: string) => {
		const query = raw.trim().toLowerCase();
		let matched = 0;
		for (const row of queueRows) {
			const hit = !query || (row.dataset.searchText ?? "").includes(query);
			row.hidden = !hit;
			if (hit) matched += 1;
		}
		if (countEl) {
			countEl.textContent = `${matched}`;
			countEl.classList.toggle("hidden", !query);
		}
		clearBtn?.classList.toggle("hidden", !query);
		emptyEl?.classList.toggle("hidden", !query || matched > 0);
	};

	const setOpen = (next: boolean, restoreFocus = false) => {
		if (isOpen === next) {
			if (next) input.focus({ preventScroll: true });
			return;
		}
		isOpen = next;
		bar.hidden = !next;
		toggleBtn.setAttribute("aria-expanded", String(next));
		if (next) {
			input.focus({ preventScroll: true });
			input.select();
		} else {
			if (input.value) {
				input.value = "";
				applyFilter("");
			}
			if (restoreFocus) toggleBtn.focus({ preventScroll: true });
		}
	};

	toggleBtn.addEventListener("click", () => setOpen(!isOpen), { signal });
	input.addEventListener("input", () => applyFilter(input.value), { signal });
	clearBtn?.addEventListener(
		"click",
		() => {
			input.value = "";
			applyFilter("");
			input.focus({ preventScroll: true });
		},
		{ signal },
	);
	input.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				if (input.value) {
					input.value = "";
					applyFilter("");
				} else {
					setOpen(false, true);
				}
			}
		},
		{ signal },
	);

	return {
		open: () => setOpen(true),
		close: (restoreFocus = false) => setOpen(false, restoreFocus),
		clear: () => {
			if (!input.value) return;
			input.value = "";
			applyFilter("");
		},
		hasQuery: () => input.value.trim().length > 0,
	};
}

// Give the artwork and other first-screen resources priority. Swup may
// replace this deck before load or while the idle callback is queued.
function scheduleWarmUp(root: HTMLElement, mgr: MusicManagerApi): () => void {
	const controller = new AbortController();
	const { signal } = controller;
	let cancelPending: (() => void) | undefined;
	const run = () => {
		cancelPending = undefined;
		if (!signal.aborted && root.isConnected) mgr.warmUp();
	};
	const schedule = () => {
		cancelPending?.();
		cancelPending = undefined;
		if (document.readyState !== "complete" || document.hidden) return;
		if (window.requestIdleCallback) {
			const id = window.requestIdleCallback(run, { timeout: 1500 });
			cancelPending = () => window.cancelIdleCallback(id);
		} else {
			const id = window.setTimeout(run, 300);
			cancelPending = () => window.clearTimeout(id);
		}
	};
	window.addEventListener("load", schedule, { signal, once: true });
	if (!mgr.getState().initialized)
		window.addEventListener("fm:init", schedule, { signal, once: true });
	document.addEventListener("visibilitychange", schedule, { signal });
	schedule();
	return () => {
		controller.abort();
		cancelPending?.();
	};
}

const THEME_PREF_KEY = "music-vinyl-theme";
const MOTION_PREF_KEY = "music-vinyl-motion";

interface VisualPrefs {
	theme: boolean;
	motion: boolean;
	onThemeChange?: (enabled: boolean) => void;
	onMotionChange?: (enabled: boolean) => void;
}

function readBoolPref(key: string, fallback = true): boolean {
	try {
		const raw = localStorage.getItem(key);
		if (raw === "true") return true;
		if (raw === "false") return false;
	} catch {
		// Storage may be unavailable.
	}
	return fallback;
}

function writeBoolPref(key: string, value: boolean): void {
	try {
		localStorage.setItem(key, value ? "true" : "false");
	} catch {
		// Controls still work when storage is disabled.
	}
}

function bindVisualSettings(
	root: HTMLElement,
	cleanups: Array<() => void>,
): VisualPrefs {
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const wrap = root.querySelector<HTMLElement>("[data-vinyl-visuals-wrap]");
	const trigger = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-visuals-btn]",
	);
	const popover = root.querySelector<HTMLElement>(
		"[data-vinyl-visuals-popover]",
	);
	const themeToggle = root.querySelector<HTMLButtonElement>(
		'[data-vinyl-toggle="theme"]',
	);
	const motionToggle = root.querySelector<HTMLButtonElement>(
		'[data-vinyl-toggle="motion"]',
	);

	const prefs: VisualPrefs = {
		theme: readBoolPref(THEME_PREF_KEY, true),
		motion: readBoolPref(MOTION_PREF_KEY, true),
	};

	const syncToggleUI = () => {
		if (deck) {
			deck.dataset.themeEnabled = String(prefs.theme);
			deck.dataset.motionEnabled = String(prefs.motion);
		}
		themeToggle?.setAttribute("aria-checked", String(prefs.theme));
		motionToggle?.setAttribute("aria-checked", String(prefs.motion));
	};

	if (!prefs.theme && deck) clearMusicThemeVars(deck);
	syncToggleUI();

	if (!wrap || !trigger || !popover) return prefs;

	const controller = new AbortController();
	const { signal } = controller;
	cleanups.push(() => controller.abort());

	let open = false;
	const setOpen = (next: boolean, restoreFocus = false) => {
		if (open === next) return;
		open = next;
		trigger.setAttribute("aria-expanded", String(open));
		popover.hidden = !open;
		popover.dataset.open = open ? "true" : "false";
		if (!open && restoreFocus) {
			trigger.focus({ preventScroll: true });
		}
	};

	trigger.addEventListener("click", () => setOpen(!open), { signal });

	themeToggle?.addEventListener(
		"click",
		() => {
			prefs.theme = !prefs.theme;
			writeBoolPref(THEME_PREF_KEY, prefs.theme);
			syncToggleUI();
			prefs.onThemeChange?.(prefs.theme);
		},
		{ signal },
	);

	motionToggle?.addEventListener(
		"click",
		() => {
			prefs.motion = !prefs.motion;
			writeBoolPref(MOTION_PREF_KEY, prefs.motion);
			syncToggleUI();
			prefs.onMotionChange?.(prefs.motion);
		},
		{ signal },
	);

	document.addEventListener(
		"pointerdown",
		(event) => {
			if (!open) return;
			const target = event.target;
			if (target instanceof Node && !wrap.contains(target)) {
				setOpen(false);
			}
		},
		{ signal },
	);

	document.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Escape" && open) {
				event.preventDefault();
				setOpen(false, true);
			}
		},
		{ signal },
	);

	return prefs;
}

function attachVinylController(
	root: HTMLElement,
	labels: VinylI18n,
	mgr: MusicManagerApi,
	cleanups: Array<() => void>,
	prefs: VisualPrefs,
	panels: PanelController | null,
	queueSearch: QueueSearchController,
	queueRows: HTMLButtonElement[],
): void {
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const artworkFrame = root.querySelector<HTMLElement>(
		"[data-vinyl-artwork-frame]",
	);
	const metaRow = root.querySelector<HTMLElement>("[data-vinyl-meta-row]");
	const errorPill = root.querySelector<HTMLElement>("[data-vinyl-error]");
	const flacBadge = root.querySelector<HTMLElement>("[data-vinyl-flac-badge]");
	const trackIndexEl = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-track-index]",
	);
	const coverImg = root.querySelector<HTMLImageElement>("[data-vinyl-cover]");
	const titleEl = root.querySelector<HTMLElement>("[data-vinyl-title]");
	const artistEl = root.querySelector<HTMLElement>("[data-vinyl-artist]");
	const lyricsBox = root.querySelector<HTMLElement>("[data-vinyl-lyrics]");
	const lyricLines = root.querySelector<HTMLElement>("[data-am-lines]");
	const message = root.querySelector<HTMLElement>("[data-am-lyrics-message]");
	const lyricSub = root.querySelector<HTMLElement>("[data-am-lyrics-sub]");
	const lyricRetry = root.querySelector<HTMLButtonElement>(
		"[data-am-lyrics-retry]",
	);
	const lyricReturn = root.querySelector<HTMLButtonElement>(
		"[data-am-lyrics-return]",
	);
	const lyricTranslation = root.querySelector<HTMLButtonElement>(
		"[data-am-translation]",
	);
	const progressWrap = root.querySelector<HTMLElement>(
		"[data-vinyl-progress-wrap]",
	);
	const progressTrack = root.querySelector<HTMLElement>(
		"[data-vinyl-progress-track]",
	);
	const progressFill = root.querySelector<HTMLElement>(
		"[data-vinyl-progress-fill]",
	);
	const currentTimeEl = root.querySelector<HTMLElement>(
		"[data-vinyl-current-time]",
	);
	const durationEl = root.querySelector<HTMLElement>("[data-vinyl-duration]");
	const btnPlay = root.querySelector<HTMLButtonElement>("[data-vinyl-play]");
	const btnPrev = root.querySelector<HTMLButtonElement>("[data-vinyl-prev]");
	const btnNext = root.querySelector<HTMLButtonElement>("[data-vinyl-next]");
	const btnMode = root.querySelector<HTMLButtonElement>("[data-vinyl-mode]");
	const iconModeList = root.querySelector<HTMLElement>(
		"[data-vinyl-mode-list]",
	);
	const iconModeOne = root.querySelector<HTMLElement>("[data-vinyl-mode-one]");
	const iconModeRandom = root.querySelector<HTMLElement>(
		"[data-vinyl-mode-random]",
	);
	const btnMute = root.querySelector<HTMLButtonElement>("[data-vinyl-mute]");
	const iconVolHigh = root.querySelector<HTMLElement>("[data-vinyl-vol-high]");
	const iconVolMute = root.querySelector<HTMLElement>("[data-vinyl-vol-mute]");
	const volumeWrap = root.querySelector<HTMLElement>(
		"[data-vinyl-volume-wrap]",
	);
	const volumeTrack = root.querySelector<HTMLElement>(
		"[data-vinyl-volume-track]",
	);
	const volumeFill = root.querySelector<HTMLElement>(
		"[data-vinyl-volume-fill]",
	);

	if (
		!deck ||
		!coverImg ||
		!titleEl ||
		!artistEl ||
		!progressTrack ||
		!progressFill ||
		!btnPlay ||
		!btnPrev ||
		!btnNext ||
		!btnMode ||
		!btnMute ||
		!volumeTrack ||
		!volumeFill
	) {
		return;
	}

	const el = {
		deck,
		coverImg,
		titleEl,
		artistEl,
		progressTrack,
		progressFill,
		btnPlay,
		btnPrev,
		btnNext,
		btnMode,
		btnMute,
		volumeTrack,
		volumeFill,
	};

	let currentIndex = -1;
	let isPlaying = false;
	let isBuffering = false;
	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
	const pad2 = (n: number) => String(n).padStart(2, "0");
	let metadataAnimation: Animation | undefined;
	let coverKey = normalizeCoverKey(el.coverImg.getAttribute("src") ?? "");

	const canvas = deck.querySelector<HTMLCanvasElement>(
		"[data-music-background]",
	);
	const background = canvas
		? createMusicBackground({
				stage: deck,
				canvas,
				reducedMotion,
				themeEnabled: prefs.theme,
				motionEnabled: prefs.motion,
			})
		: undefined;
	const renderTheme = (theme: MusicThemeState) => {
		if (prefs.theme && !theme.pending) applyMusicThemeVars(deck, theme.tokens);
		background?.setTheme(theme);
	};
	const readTheme = (): MusicThemeState => ({
		...getMusicThemeState(),
		mode: document.documentElement.classList.contains("dark")
			? "dark"
			: "light",
	});
	const initialTheme = readTheme();
	if (
		initialTheme.key ||
		mgr.getState().track ||
		!deck.style.getPropertyValue("--music-bg") ||
		!prefs.theme
	) {
		renderTheme(initialTheme);
	}
	cleanups.push(subscribeMusicTheme(renderTheme), () => background?.destroy());
	prefs.onThemeChange = (enabled) => {
		if (!enabled) clearMusicThemeVars(deck);
		background?.setThemeEnabled(enabled);
		renderTheme(readTheme());
	};
	cleanups.push(() => {
		prefs.onThemeChange = undefined;
		metadataAnimation?.cancel();
		artworkFrame?.classList.remove("is-switching");
		artworkFrame?.style.removeProperty("--old-cover");
	});

	function syncQueueActive() {
		const audible = isPlaying && !isBuffering;
		for (const row of queueRows) {
			const idx = Number.parseInt(row.dataset.index ?? "-1", 10);
			const active = idx === currentIndex;
			if (active) {
				row.setAttribute("aria-current", "true");
			} else {
				row.removeAttribute("aria-current");
			}
			row.dataset.audible = active && audible ? "true" : "false";
		}
	}

	function syncError(message?: string | null) {
		if (!errorPill) return;
		const text = message?.trim() ?? "";
		errorPill.textContent = text;
		errorPill.classList.toggle("hidden", !text);
	}

	function syncPlaybackState() {
		background?.setPlayback(isPlaying, isBuffering);
		const audible = isPlaying && !isBuffering;
		el.deck.dataset.playing = audible ? "true" : "false";
		el.deck.dataset.buffering = isBuffering ? "true" : "false";
		syncError(mgr.getState().error);

		if (isBuffering) {
			el.btnPlay.setAttribute("aria-busy", "true");
		} else {
			el.btnPlay.removeAttribute("aria-busy");
		}

		el.btnPlay.setAttribute(
			"aria-label",
			isPlaying ? labels.pause : labels.play,
		);
		el.btnPlay.title = isPlaying ? labels.pause : labels.play;
		syncQueueActive();
	}

	function syncMode(playMode: number) {
		iconModeList?.classList.toggle("hidden", playMode !== 0);
		iconModeOne?.classList.toggle("hidden", playMode !== 1);
		iconModeRandom?.classList.toggle("hidden", playMode !== 2);
		el.btnMode.dataset.active = playMode !== 0 ? "true" : "false";
		const modeLabel =
			playMode === 1
				? labels.modeOne
				: playMode === 2
					? labels.modeRandom
					: labels.modeList;
		el.btnMode.title = modeLabel;
		el.btnMode.setAttribute("aria-label", modeLabel);
	}

	function syncVolume(volume: number, isMuted: boolean) {
		const pct = isMuted ? 0 : Math.round(volume * 100);
		el.volumeFill.style.width = `${pct}%`;
		el.volumeTrack.setAttribute("aria-valuenow", String(pct));
		const muted = isMuted || volume <= 0;
		iconVolHigh?.classList.toggle("hidden", muted);
		iconVolMute?.classList.toggle("hidden", !muted);
	}

	function syncProgress(pct: number, currentTime: number, duration: number) {
		const currentStr = formatTime(currentTime);
		const durationStr =
			duration > 0
				? `−${formatTime(Math.max(0, duration - currentTime))}`
				: "--:--";
		el.progressTrack.setAttribute(
			"aria-valuetext",
			`${currentStr} / ${formatTime(duration)}`,
		);
		const clamped = Math.max(0, Math.min(100, pct));
		el.progressFill.style.width = `${clamped}%`;
		el.progressTrack.setAttribute("aria-valuenow", String(Math.round(clamped)));
		if (currentTimeEl) currentTimeEl.textContent = currentStr;
		if (durationEl) durationEl.textContent = durationStr;
	}

	const lyricRows: HTMLButtonElement[] = [];
	const lyricPositions = new Map<number, number>();
	const lyricWordRows = new Map<number, LyricWordInk>();
	const lyricEvents = new AbortController();
	const translationKey = "dc-music-lyrics-translation";
	let showTranslation = true;
	let lyrics: LyricLine[] = [];
	let lyricDuration = 0;
	let highlighted = -1;
	let followState: "FOLLOW" | "BROWSE" | "RETURN" = "FOLLOW";
	let followTimer: number | undefined;
	let touchingLyrics = false;
	let positioned = false;
	let lyricAnchor = 0;
	let lyricTarget: number | null = null;
	let maxLyricScroll = 0;
	let scrollFrame: number | undefined;
	let scrollPosition = 0;
	let scrollVelocity = 0;
	let scrollTimestamp = 0;
	let scrollFrequency = 14;
	let progressFrame: number | undefined;
	let lyricProgress = -1;
	let lyricWordCenter: number | undefined;
	let lyricPreviewTime: number | undefined;
	let clockRaw = Number.NaN;
	let clockAnchor = 0;
	let clockPerf = 0;
	let clockLast = Number.NaN;
	try {
		showTranslation = localStorage.getItem(translationKey) !== "false";
	} catch {
		// Use the default when storage is unavailable.
	}

	function syncTranslation() {
		if (lyricLines)
			lyricLines.dataset.showTranslation = String(showTranslation);
		lyricTranslation?.setAttribute("aria-pressed", String(showTranslation));
		for (const position of lyricWordRows.keys()) labelLyricWordRow(position);
	}

	function syncLyricReturn() {
		if (!lyricReturn || !lyricsBox) return;
		lyricReturn.hidden =
			followState !== "BROWSE" ||
			lyricTarget === null ||
			Math.abs(lyricTarget - lyricsBox.scrollTop) < 12;
	}

	function setLyricFollow(state: typeof followState) {
		followState = state;
		if (lyricsBox) lyricsBox.dataset.followPaused = String(state === "BROWSE");
		syncLyricReturn();
	}

	const lyricsVisible = () =>
		deck.dataset.activeTab === "lyrics" && !document.hidden;
	const lyricMotionEnabled = () => prefs.motion && !reducedMotion.matches;
	const clamp = (value: number, min: number, max: number) =>
		Math.min(max, Math.max(min, value));

	function stopLyricScroll() {
		if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
		scrollFrame = undefined;
		scrollVelocity = 0;
	}

	function stepLyricScroll(timestamp: number) {
		if (!lyricsBox || lyricTarget === null) {
			stopLyricScroll();
			return;
		}
		const dt = clamp((timestamp - scrollTimestamp) / 1000, 0, 0.05);
		scrollTimestamp = timestamp;
		const error = scrollPosition - lyricTarget;
		// Exact critically damped solution for the current target and velocity.
		const slope = scrollVelocity + scrollFrequency * error;
		const decay = Math.exp(-scrollFrequency * dt);
		const next = lyricTarget + (error + slope * dt) * decay;
		scrollPosition = clamp(next, 0, maxLyricScroll);
		scrollVelocity =
			next === scrollPosition
				? (scrollVelocity - scrollFrequency * slope * dt) * decay
				: 0;

		if (
			Math.abs(scrollPosition - lyricTarget) < 0.5 &&
			Math.abs(scrollVelocity) < 5
		) {
			lyricsBox.scrollTop = lyricTarget;
			stopLyricScroll();
			setLyricFollow("FOLLOW");
			return;
		}
		lyricsBox.scrollTop = scrollPosition;
		scrollFrame = requestAnimationFrame(stepLyricScroll);
	}

	function positionLyric(instant = false) {
		if (!lyricsBox || !lyricsVisible()) return;
		const row = lyricRows[highlighted];
		const height = lyricsBox.clientHeight;
		if (!row || !height) {
			lyricTarget = null;
			stopLyricScroll();
			if (followState === "RETURN") setLyricFollow("FOLLOW");
			syncLyricReturn();
			return;
		}
		const rowHeight = row.offsetHeight;
		// Match the opaque part of the panel mask, pinning oversized rows at the top.
		const rowTop = clamp(
			lyricAnchor - rowHeight / 2,
			18,
			Math.max(18, height - 28 - rowHeight),
		);
		maxLyricScroll = Math.max(0, lyricsBox.scrollHeight - height);
		lyricTarget = clamp(row.offsetTop - rowTop, 0, maxLyricScroll);
		if (followState === "BROWSE") {
			syncLyricReturn();
			return;
		}
		const distance = Math.abs(lyricTarget - lyricsBox.scrollTop);
		if (
			instant ||
			!positioned ||
			!lyricMotionEnabled() ||
			!isPlaying ||
			isBuffering ||
			lyricPreviewTime !== undefined ||
			distance > 1.5 * height ||
			(scrollFrame === undefined && distance < 0.5)
		) {
			stopLyricScroll();
			lyricsBox.scrollTop = lyricTarget;
			positioned = true;
			setLyricFollow("FOLLOW");
			return;
		}
		const index = Number(row.dataset.index);
		const gap = (lyrics[index + 1]?.time ?? lyricDuration) - lyrics[index].time;
		scrollFrequency = gap > 0 && gap < 0.85 ? 22 : 14;
		const speedLimit = height * 8;
		scrollVelocity = clamp(scrollVelocity, -speedLimit, speedLimit);
		if (scrollFrame === undefined) {
			scrollPosition = lyricsBox.scrollTop;
			scrollTimestamp = performance.now();
			scrollFrame = requestAnimationFrame(stepLyricScroll);
		}
	}

	function returnToLyric() {
		window.clearTimeout(followTimer);
		setLyricFollow("RETURN");
		positionLyric();
	}

	function scheduleLyricReturn() {
		window.clearTimeout(followTimer);
		if (!touchingLyrics) followTimer = window.setTimeout(returnToLyric, 3000);
	}

	function browseLyrics() {
		if (!lyricRows.length || !lyricsVisible()) return;
		stopLyricScroll();
		setLyricFollow("BROWSE");
		scheduleLyricReturn();
	}

	function updateLyricInsets() {
		if (!lyricsBox || !lyricsVisible()) return;
		const height = lyricsBox.clientHeight;
		if (!height) return;
		const anchor = height >= 520 ? 0.38 : height >= 360 ? 0.42 : 0.48;
		lyricAnchor = height * anchor;
		lyricsBox.style.setProperty("--am-lyrics-inset-top", `${lyricAnchor}px`);
		lyricsBox.style.setProperty(
			"--am-lyrics-inset-bottom",
			`${height - lyricAnchor}px`,
		);
	}

	const lyricSignal = { signal: lyricEvents.signal };
	const passiveLyricSignal = { ...lyricSignal, passive: true };
	if (lyricsBox) lyricsBox.tabIndex = 0;
	lyricsBox?.addEventListener("wheel", browseLyrics, passiveLyricSignal);
	const onLyricTouch = () => {
		touchingLyrics = true;
		browseLyrics();
	};
	const onLyricTouchEnd = (event: TouchEvent) => {
		if (event.touches.length) return;
		touchingLyrics = false;
		if (followState === "BROWSE") scheduleLyricReturn();
	};
	lyricsBox?.addEventListener("touchstart", onLyricTouch, passiveLyricSignal);
	lyricsBox?.addEventListener("touchmove", onLyricTouch, passiveLyricSignal);
	lyricsBox?.addEventListener("touchend", onLyricTouchEnd, passiveLyricSignal);
	lyricsBox?.addEventListener(
		"touchcancel",
		onLyricTouchEnd,
		passiveLyricSignal,
	);
	lyricsBox?.addEventListener(
		"keydown",
		(event) => {
			if (
				["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(
					event.key,
				) ||
				(event.key === " " && event.target === lyricsBox)
			) {
				event.stopPropagation();
				browseLyrics();
			}
		},
		lyricSignal,
	);
	lyricsBox?.addEventListener(
		"scroll",
		() => {
			if (followState === "BROWSE") syncLyricReturn();
		},
		passiveLyricSignal,
	);
	lyricReturn?.addEventListener(
		"click",
		() => {
			lyricRows[highlighted]?.focus({ preventScroll: true });
			returnToLyric();
		},
		lyricSignal,
	);
	lyricRetry?.addEventListener(
		"click",
		() => void mgr.requestLyrics(),
		lyricSignal,
	);
	lyricTranslation?.addEventListener(
		"click",
		() => {
			showTranslation = !showTranslation;
			syncTranslation();
			try {
				localStorage.setItem(translationKey, String(showTranslation));
			} catch {
				// Only persistence depends on storage.
			}
			positionLyric(true);
		},
		lyricSignal,
	);
	lyricLines?.addEventListener(
		"click",
		(event) => {
			if (!(event.target instanceof Element)) return;
			const row = event.target.closest<HTMLButtonElement>(".am-lyric-line");
			const line = lyrics[Number(row?.dataset.index)];
			if (!line) return;
			mgr.seekToTime(line.time);
			refreshLyricTime();
		},
		lyricSignal,
	);
	const lyricsObserver = new ResizeObserver(() => {
		updateLyricInsets();
		positionLyric(true);
	});
	if (lyricsBox) lyricsObserver.observe(lyricsBox);
	cleanups.push(() => {
		lyricEvents.abort();
		lyricsObserver.disconnect();
		window.clearTimeout(followTimer);
		stopLyricScroll();
		stopLyricProgress();
		clearLyricWordWindow();
		if (panels) panels.onTabChange = undefined;
	});
	syncTranslation();

	function syncLyricHighlight(index: number) {
		const next = lyricPositions.get(index) ?? -1;
		if (next === highlighted) return false;
		const previous = highlighted;
		highlighted = next;
		lyricRows[previous]?.removeAttribute("data-active");
		lyricRows[previous]?.style.removeProperty("--am-lyric-progress");
		lyricRows[next]?.setAttribute("data-active", "true");
		lyricProgress = -1;
		for (const center of [previous, next]) {
			if (center < 0) continue;
			for (let offset = -2; offset <= 2; offset++) {
				const position = center + offset;
				const row = lyricRows[position];
				if (!row) continue;
				const distance = position - next;
				if (next >= 0 && Math.abs(distance) <= 2)
					row.dataset.distance = String(distance);
				else delete row.dataset.distance;
			}
		}
		return true;
	}

	function labelLyricWordRow(position: number) {
		const row = lyricRows[position];
		const { text, translation } = lyrics[Number(row.dataset.index)];
		row.setAttribute(
			"aria-label",
			showTranslation && translation ? `${text} ${translation}` : text,
		);
	}

	function unmountLyricWordRow(position: number) {
		const row = lyricRows[position];
		const ink = row.querySelector<HTMLElement>(".am-lyric-ink");
		if (ink) ink.textContent = lyrics[Number(row.dataset.index)].text;
		delete row.dataset.wordMounted;
		row.removeAttribute("aria-label");
		lyricWordRows.delete(position);
	}

	function clearLyricWordWindow() {
		for (const position of lyricWordRows.keys()) unmountLyricWordRow(position);
		lyricWordCenter = undefined;
		if (lyricProgress !== -1) {
			lyricRows[highlighted]?.style.removeProperty("--am-lyric-progress");
			lyricProgress = -1;
		}
	}

	function syncLyricWordWindow() {
		if (highlighted === lyricWordCenter) return;
		lyricWordCenter = highlighted;
		const planned = new Map<number, LyricWordInk>();
		let count = 0;
		if (highlighted >= 0) {
			for (const offset of [0, -1, 1]) {
				const position = highlighted + offset;
				const row = lyricRows[position];
				if (!row?.dataset.wordSynced) continue;
				const { text, words } = lyrics[Number(row.dataset.index)];
				const mounted =
					lyricWordRows.get(position) ??
					(words && createLyricWordInk(text, words));
				if (!mounted || count + mounted.count > lyricWordBudget) {
					planned.delete(highlighted - 1);
					break;
				}
				count += mounted.count;
				planned.set(position, mounted);
			}
		}
		for (const position of lyricWordRows.keys()) {
			if (!planned.has(position)) unmountLyricWordRow(position);
		}
		for (const [position, mounted] of planned) {
			if (lyricWordRows.has(position)) continue;
			const row = lyricRows[position];
			const ink = row.querySelector<HTMLElement>(".am-lyric-ink");
			if (!ink) continue;
			ink.replaceChildren(mounted.fragment);
			row.dataset.wordMounted = "true";
			labelLyricWordRow(position);
			lyricWordRows.set(position, mounted);
		}
	}

	function syncLyricWordProgress(
		mounted: LyricWordInk,
		words: NonNullable<LyricLine["words"]>,
		time: number,
	) {
		const result = wordProgressAt(words, time * 1000);
		const active = result.state === "active" ? result.index : -1;
		const completed = active >= 0 ? active : result.index + 1;
		if (completed !== mounted.completed || active !== mounted.active) {
			for (const [index, parts] of mounted.parts.entries()) {
				const state =
					index < completed ? "done" : index === active ? "active" : "idle";
				for (const part of parts) {
					if (part.dataset.wordState !== state) part.dataset.wordState = state;
				}
			}
			mounted.completed = completed;
		}
		if (active !== mounted.active) {
			if (mounted.progress >= 0) {
				for (const part of mounted.parts[mounted.active])
					part.style.removeProperty("--am-word-progress");
			}
			mounted.active = active;
			mounted.progress = -1;
		}
		if (result.state === "active" && result.progress !== undefined) {
			const progress = Math.round(result.progress * 1000) / 10;
			if (progress === mounted.progress) return;
			for (const part of mounted.parts[active])
				part.style.setProperty("--am-word-progress", `${progress}%`);
			mounted.progress = progress;
		}
	}

	function resetLyricClock() {
		clockRaw = Number.NaN;
		clockLast = Number.NaN;
	}

	function sampleLyricClock(raw: number, now = performance.now()) {
		if (!isPlaying || isBuffering || lyricPreviewTime !== undefined) {
			resetLyricClock();
			return raw;
		}
		if (
			Number.isNaN(clockRaw) ||
			raw < clockRaw - 0.15 ||
			raw > clockRaw + 0.35
		) {
			clockRaw = raw;
			clockAnchor = raw;
			clockPerf = now;
			clockLast = raw;
			return raw;
		}
		if (raw !== clockRaw) {
			const predicted = clockAnchor + (now - clockPerf) / 1000;
			const drift = raw - predicted;
			clockRaw = raw;
			clockAnchor = Math.abs(drift) > 0.15 ? raw : predicted + drift * 0.35;
			clockPerf = now;
		}
		const estimated = Math.min(
			clockAnchor + (now - clockPerf) / 1000,
			clockRaw + 0.15,
		);
		const monotonic = Number.isNaN(clockLast)
			? estimated
			: Math.max(clockLast, estimated);
		clockLast = monotonic;
		return monotonic;
	}

	function stopLyricProgress() {
		if (progressFrame !== undefined) cancelAnimationFrame(progressFrame);
		progressFrame = undefined;
		resetLyricClock();
	}

	function refreshLyricTime(
		playbackTime = mgr.getPlaybackTime(),
		instant = false,
		now?: number,
	) {
		if (!lyricsVisible()) return;
		if (instant) resetLyricClock();
		const time =
			lyricPreviewTime ??
			(instant ? playbackTime : sampleLyricClock(playbackTime, now));
		const index = lyricIndexAt(lyrics, time);
		const changed = syncLyricHighlight(index);
		const motionEnabled = lyricMotionEnabled();
		if (motionEnabled) syncLyricWordWindow();
		if (
			changed ||
			instant ||
			(scrollFrame !== undefined && (!isPlaying || isBuffering))
		)
			positionLyric(instant);
		const row = lyricRows[highlighted];
		if (!row || !motionEnabled) {
			stopLyricProgress();
			return;
		}
		const mounted = lyricWordRows.get(highlighted);
		const { time: start, words } = lyrics[index];
		if (mounted && words) {
			syncLyricWordProgress(mounted, words, time);
		} else {
			const interval = (lyrics[index + 1]?.time ?? lyricDuration) - start;
			const fraction =
				interval < 0.35
					? 1
					: clamp((time - start) / Math.min(10, interval * 0.9), 0, 1);
			const progress = Math.round(fraction * 1000) / 10;
			if (progress !== lyricProgress) {
				row.style.setProperty("--am-lyric-progress", `${progress}%`);
				lyricProgress = progress;
			}
		}
		if (isPlaying && !isBuffering && lyricPreviewTime === undefined) {
			progressFrame ??= requestAnimationFrame((frameNow) => {
				progressFrame = undefined;
				refreshLyricTime(mgr.getPlaybackTime(), false, frameNow);
			});
		} else {
			stopLyricProgress();
		}
	}

	function syncLyricPanel() {
		window.clearTimeout(followTimer);
		touchingLyrics = false;
		stopLyricScroll();
		stopLyricProgress();
		setLyricFollow("FOLLOW");
		if (!lyricsVisible()) {
			lyricPreviewTime = undefined;
			clearLyricWordWindow();
			return;
		}
		positioned = false;
		updateLyricInsets();
		refreshLyricTime();
		if (!positioned) positionLyric(true);
	}

	if (panels) panels.onTabChange = syncLyricPanel;
	document.addEventListener("visibilitychange", syncLyricPanel, lyricSignal);
	function syncLyricMotion() {
		stopLyricScroll();
		stopLyricProgress();
		if (!lyricMotionEnabled()) clearLyricWordWindow();
		refreshLyricTime(undefined, true);
	}
	reducedMotion.addEventListener("change", syncLyricMotion, lyricSignal);

	function syncLyrics(
		lines: LyricLine[],
		status: MusicManagerState["lyricsStatus"],
	) {
		if (!lyricsBox || !lyricLines || !message) return;
		window.clearTimeout(followTimer);
		stopLyricScroll();
		stopLyricProgress();
		clearLyricWordWindow();
		lyricPreviewTime = undefined;
		lyrics = lines;
		lyricRows.length = 0;
		lyricPositions.clear();
		highlighted = -1;
		lyricTarget = null;
		touchingLyrics = false;
		positioned = false;
		setLyricFollow("FOLLOW");
		lyricLines.replaceChildren();
		lyricsBox.scrollTop = 0;
		lyricsBox.dataset.hasLines = String(status === "loaded");
		if (lyricTranslation)
			lyricTranslation.hidden =
				status !== "loaded" || !lines.some((line) => line.translation);
		if (lyricRetry) lyricRetry.hidden = status !== "failed";
		if (lyricSub) lyricSub.hidden = status !== "instrumental";
		if (status !== "loaded") {
			message.textContent = {
				none: labels.noLyrics,
				idle: labels.loadingLyrics,
				loading: labels.loadingLyrics,
				instrumental: labels.instrumental,
				failed: labels.failedLyrics,
				invalid: labels.invalidLyrics,
			}[status];
			return;
		}
		const fragment = document.createDocumentFragment();
		lines.forEach((line, index) => {
			if (!line.text) return;
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "am-lyric-line";
			btn.dataset.index = String(index);
			if (line.words?.length) btn.dataset.wordSynced = "true";
			const main = document.createElement("span");
			main.className = "am-lyric-main";
			const ink = document.createElement("span");
			ink.className = "am-lyric-ink";
			ink.textContent = line.text;
			main.append(ink);
			btn.append(main);
			if (line.translation) {
				const sub = document.createElement("span");
				sub.className = "am-lyric-sub";
				sub.textContent = line.translation;
				btn.append(sub);
			}
			lyricPositions.set(index, lyricRows.length);
			lyricRows.push(btn);
			fragment.append(btn);
		});
		lyricLines.append(fragment);
		updateLyricInsets();
	}

	function syncTrack(
		index: number,
		track: MusicTrack | null,
		total: number,
		animate = false,
	) {
		const changed = currentIndex !== -1 && currentIndex !== index;
		currentIndex = index;
		if (trackIndexEl && total > 0 && index >= 0) {
			trackIndexEl.textContent = `${pad2(index + 1)} / ${pad2(total)}`;
		}
		if (!track) return;

		if (animate && changed && metaRow && !reducedMotion.matches) {
			metadataAnimation?.cancel();
			metadataAnimation = metaRow.animate(
				[
					{ opacity: 0.52, transform: "translateY(3px)" },
					{ opacity: 1, transform: "none" },
				],
				{ duration: 210, easing: "ease-out" },
			);
		}

		el.titleEl.textContent = track.name;
		el.artistEl.textContent = track.artist.trim();
		if (flacBadge) {
			flacBadge.classList.toggle(
				"hidden",
				!/\.flac(?:\?|#|$)/i.test(track.url),
			);
		}

		const nextCover = normalizeCoverKey(track.pic ?? "");
		el.coverImg.alt = nextCover
			? `${track.name} - ${track.artist.trim()}`
			: labels.noCover;
		if (coverKey !== nextCover) {
			if (
				animate &&
				changed &&
				!reducedMotion.matches &&
				artworkFrame &&
				el.coverImg.currentSrc &&
				el.coverImg.naturalWidth
			) {
				artworkFrame.style.setProperty(
					"--old-cover",
					musicCoverTexture(el.coverImg.currentSrc),
				);
				artworkFrame.classList.add("is-switching");
			}
			coverKey = nextCover;
			if (nextCover) {
				assignMedia(el.coverImg, nextCover);
			} else {
				el.coverImg.removeAttribute("src");
				artworkFrame?.classList.remove("is-switching");
			}
		}
		el.coverImg.classList.toggle("opacity-0", !nextCover);
		el.deck.setAttribute("data-music-track-ready", "");

		syncQueueActive();
		if (el.deck.dataset.activeTab === "queue") revealCurrent(el.deck, changed);
	}

	function syncAll() {
		const s = mgr.getState();
		if (!s.initialized) return;

		if (s.playlist.length === 0) {
			el.titleEl.textContent = s.error || labels.noSongs;
			el.artistEl.textContent = "";
			return;
		}

		isPlaying = Boolean(s.isPlaying);
		isBuffering = Boolean(s.isBuffering);
		syncTrack(s.currentIndex, s.track, s.playlist.length, false);
		syncPlaybackState();
		syncMode(s.playMode);
		syncVolume(s.volume, s.isMuted);
		if (s.duration > 0) {
			syncProgress(s.progress, s.currentTime, s.duration);
		} else {
			syncProgress(0, 0, 0);
		}
		lyricDuration = s.duration;
		syncLyrics(s.lyrics, s.lyricsStatus);
		refreshLyricTime();
		if (el.deck.dataset.activeTab === "lyrics" && s.lyricsStatus === "idle")
			void mgr.requestLyrics();
	}

	const onWindowEvent = (name: string, listener: (e: Event) => void) => {
		window.addEventListener(name, listener);
		cleanups.push(() => window.removeEventListener(name, listener));
	};

	onWindowEvent("fm:init", () => syncAll());
	onWindowEvent("fm:track", (e: Event) => {
		const detail = (e as CustomEvent<{ index: number; track: MusicTrack }>)
			.detail;
		const total = mgr.getState().playlist.length || queueRows.length;
		lyricDuration = 0;
		lyricPreviewTime = undefined;
		clearLyricWordWindow();
		syncTrack(detail.index, detail.track, total, true);
		if (el.deck.dataset.activeTab === "lyrics") void mgr.requestLyrics();
		syncProgress(0, 0, 0);
		refreshLyricTime(0, true);
	});
	onWindowEvent("fm:play-state", (e: Event) => {
		isPlaying = Boolean(
			(e as CustomEvent<{ isPlaying: boolean }>).detail.isPlaying,
		);
		syncPlaybackState();
		refreshLyricTime();
	});
	onWindowEvent("fm:buffering", (e: Event) => {
		isBuffering = Boolean(
			(e as CustomEvent<{ isBuffering: boolean }>).detail.isBuffering,
		);
		syncPlaybackState();
		refreshLyricTime();
	});
	onWindowEvent("fm:time", (e: Event) => {
		const d = (
			e as CustomEvent<
				Pick<MusicManagerState, "progress" | "currentTime" | "duration">
			>
		).detail;
		lyricDuration = d.duration;
		if (progressFrame !== undefined && lyricPreviewTime === undefined) {
			sampleLyricClock(d.currentTime);
		} else {
			refreshLyricTime(d.currentTime);
		}
		if (el.progressTrack.dataset.dragging === "true") return;
		syncProgress(d.progress, d.currentTime, d.duration);
	});
	onWindowEvent("fm:volume", (e: Event) => {
		const d = (e as CustomEvent<{ volume: number; isMuted: boolean }>).detail;
		syncVolume(d.volume, d.isMuted);
	});
	onWindowEvent("fm:mode", (e: Event) => {
		const d = (e as CustomEvent<{ playMode: number }>).detail;
		syncMode(d.playMode);
	});
	onWindowEvent("fm:lyrics", (e: Event) => {
		const d = (
			e as CustomEvent<{
				lyrics: LyricLine[];
				status: MusicManagerState["lyricsStatus"];
			}>
		).detail;
		syncLyrics(d.lyrics, d.status);
		if (currentIndex === mgr.getState().currentIndex) refreshLyricTime();
	});
	onWindowEvent("fm:lrc-index", () => {
		if (currentIndex === mgr.getState().currentIndex) refreshLyricTime();
	});
	onWindowEvent("fm:error", (e: Event) => {
		const d = (e as CustomEvent<{ message?: string }>).detail;
		syncError(d.message || labels.error);
	});

	const onCoverSettled = () => artworkFrame?.classList.remove("is-switching");
	el.coverImg.addEventListener("error", onCoverSettled);
	el.coverImg.addEventListener("load", onCoverSettled);
	cleanups.push(() => {
		el.coverImg.removeEventListener("error", onCoverSettled);
		el.coverImg.removeEventListener("load", onCoverSettled);
	});

	const bindClick = (target: HTMLElement, fn: () => void) => {
		target.addEventListener("click", fn);
		cleanups.push(() => target.removeEventListener("click", fn));
	};

	bindClick(el.btnPlay, () => mgr.togglePlay());
	bindClick(el.btnPrev, () => mgr.playPrev());
	bindClick(el.btnNext, () => mgr.playNext());
	bindClick(el.btnMode, () => mgr.cyclePlayMode());
	bindClick(el.btnMute, () => mgr.toggleMute());

	for (const row of queueRows) {
		const idx = Number.parseInt(row.dataset.index ?? "-1", 10);
		if (idx >= 0) {
			bindClick(row, () => {
				mgr.playTrackByIndex(idx, "full");
			});
		}
	}

	if (trackIndexEl) {
		bindClick(trackIndexEl, () => {
			if (panels && panels.getTab() !== "queue") {
				panels.show("queue");
			}
			if (queueSearch.hasQuery()) queueSearch.clear();
			revealCurrent(el.deck, true);
		});
	}

	const onGlobalKeyDown = (event: KeyboardEvent) => {
		if (
			event.defaultPrevented ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey
		) {
			return;
		}
		const target = event.target as HTMLElement | null;
		if (
			target &&
			(target.tagName === "INPUT" ||
				target.tagName === "TEXTAREA" ||
				target.tagName === "SELECT" ||
				target.isContentEditable)
		) {
			return;
		}
		const onSlider = target?.getAttribute("role") === "slider";
		switch (event.key) {
			case " ":
			case "Spacebar": {
				if (target?.tagName === "BUTTON" || target?.tagName === "A") return;
				event.preventDefault();
				mgr.togglePlay();
				break;
			}
			case "ArrowLeft": {
				if (onSlider) return;
				event.preventDefault();
				mgr.playPrev();
				break;
			}
			case "ArrowRight": {
				if (onSlider) return;
				event.preventDefault();
				mgr.playNext();
				break;
			}
			case "ArrowUp": {
				if (onSlider) return;
				event.preventDefault();
				const s = mgr.getState();
				mgr.setVolume(Math.min(1, (s.isMuted ? 0 : s.volume) + 0.05));
				break;
			}
			case "ArrowDown": {
				if (onSlider) return;
				event.preventDefault();
				const s = mgr.getState();
				mgr.setVolume(Math.max(0, (s.isMuted ? 0 : s.volume) - 0.05));
				break;
			}
			case "m":
			case "M": {
				event.preventDefault();
				mgr.toggleMute();
				break;
			}
			case "l":
			case "L": {
				event.preventDefault();
				panels?.toggle("lyrics");
				break;
			}
			case "q":
			case "Q": {
				event.preventDefault();
				panels?.toggle("queue");
				break;
			}
			case "/": {
				event.preventDefault();
				if (panels && panels.getTab() !== "queue") {
					panels.show("queue");
				}
				queueSearch.open();
				break;
			}
		}
	};
	document.addEventListener("keydown", onGlobalKeyDown);
	cleanups.push(() => document.removeEventListener("keydown", onGlobalKeyDown));

	bindSlider(
		el.progressTrack,
		progressWrap,
		() => mgr.getState().progress / 100,
		(ratio) => {
			lyricPreviewTime = undefined;
			mgr.seek(ratio);
			refreshLyricTime(undefined, true);
		},
		cleanups,
		(ratio) => {
			const { duration } = mgr.getState();
			if (duration <= 0) return;
			const time = ratio * duration;
			const dragging = el.progressTrack.dataset.dragging === "true";
			lyricPreviewTime = dragging && lyricsVisible() ? time : undefined;
			syncProgress(ratio * 100, time, duration);
			refreshLyricTime(lyricPreviewTime, true);
		},
	);
	bindSlider(
		el.volumeTrack,
		volumeWrap,
		() => {
			const s = mgr.getState();
			return s.isMuted ? 0 : s.volume;
		},
		(ratio) => mgr.setVolume(ratio),
		cleanups,
	);

	mgr.setScope("full");
	cleanups.push(() => {
		const s = mgr.getState();
		if (s.widgetTrackLimit > 0 && s.currentIndex < s.widgetTrackLimit) {
			mgr.setScope("widget");
		}
	});
	cleanups.push(scheduleWarmUp(root, mgr));
	if (mgr.getState().initialized) {
		syncAll();
	} else {
		void mgr.init();
	}
	const motion = bindMusicMotion({
		root,
		deck,
		manager: mgr,
		reducedMotion,
		enabled: prefs.motion,
	});
	prefs.onMotionChange = (enabled) => {
		motion.setEnabled(enabled);
		background?.setMotionEnabled(enabled);
		syncLyricMotion();
	};
	cleanups.push(() => {
		prefs.onMotionChange = undefined;
		motion.destroy();
	});
}

function mountVinylPage(): (() => void) | undefined {
	const root = document.querySelector<HTMLElement>("[data-vinyl-page]");
	if (!root) return undefined;

	const rawI18n = root.dataset.i18n;
	if (!rawI18n) return undefined;
	const labels: VinylI18n = JSON.parse(rawI18n);

	const cleanups: Array<() => void> = [];
	const queueRows = Array.from(
		root.querySelectorAll<HTMLButtonElement>("[data-vinyl-track-row]"),
	);
	const prefs = bindVisualSettings(root, cleanups);
	const queueSearch = bindQueueSearch(root, queueRows, cleanups);
	const panels = bindPanels(root, cleanups, (tab) => {
		if (tab !== "queue") queueSearch.close();
	});
	const win = window;

	if (win.__fireflyMusic) {
		attachVinylController(
			root,
			labels,
			win.__fireflyMusic,
			cleanups,
			prefs,
			panels,
			queueSearch,
			queueRows,
		);
	} else {
		const onReady = () => {
			if (win.__fireflyMusic) {
				attachVinylController(
					root,
					labels,
					win.__fireflyMusic,
					cleanups,
					prefs,
					panels,
					queueSearch,
					queueRows,
				);
			}
		};
		window.addEventListener("fm:ready", onReady, { once: true });
		cleanups.push(() => window.removeEventListener("fm:ready", onReady));
	}

	return () => {
		for (const fn of cleanups) fn();
	};
}

registerPageFeature("vinyl-music-page", mountVinylPage);
