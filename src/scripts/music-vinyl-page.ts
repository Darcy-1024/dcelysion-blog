import {
	DomLyricPlayer,
	LayoutReason,
	type LyricLineMouseEvent,
} from "@applemusic-like-lyrics/core";
import { createMusicBackground } from "@/scripts/music-background";
import { bindMusicMotion } from "@/scripts/music-motion";
import { normalizeCoverKey } from "@/utils/color/palette";
import {
	type GlideFeel,
	type GlideSpan,
	type GlideState,
	glideAt,
	glideSpan,
	isGlideAtRest,
	LIVELY_GLIDE_FEEL,
	prefersReducedMotion,
	stepGlide,
} from "@/utils/glide-spring";
import { assignMedia, mediaRouter } from "@/utils/media-client";
import { formatTime, toAmllLyricLines } from "@/utils/media-text";
import {
	buildTrackShareUrl,
	cleanSharedTrackUrl,
	resolveSharedTrackIndex,
} from "@/utils/music-share";
import {
	applyMusicThemeVars,
	clearMusicThemeVars,
	getMusicThemeState,
	type MusicThemeState,
	musicCoverTexture,
	subscribeMusicTheme,
} from "@/utils/music-theme";
import { registerPageFeature } from "@/utils/page-lifecycle";

// Apple-style smooth critically-damped spring for full-width panel glides.
const PANEL_GLIDE_FEEL: GlideFeel = {
	center: { stiffness: 280, damping: 33 },
	size: { stiffness: 280, damping: 33 },
	stretch: 0,
	maxStretch: 0,
};
const PANEL_GLIDE_GAP = 20;

type MusicManagerApi = NonNullable<Window["__fireflyMusic"]>;
type MusicManagerState = ReturnType<MusicManagerApi["getState"]>;
type MusicTrack = MusicManagerState["playlist"][number];
type LyricLine = MusicManagerState["lyrics"][number];

interface VinylI18n {
	nowPlaying: string;
	paused: string;
	ready: string;
	shareTrack: string;
	shareCopied: string;
	shareFailed: string;
	trackNotFound: string;
	playlistFailed: string;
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
	route: Record<
		| "auto"
		| "r2"
		| "tencent"
		| "local"
		| "idle"
		| "pending"
		| "unavailable"
		| "switchUnavailable",
		string
	>;
}

function bindSlider(
	slider: HTMLElement,
	wrap: HTMLElement | null,
	read: () => number,
	write: (ratio: number) => void,
	cleanups: Array<() => void>,
	preview?: {
		start: () => void;
		update: (ratio: number) => void;
		cancel: () => void;
	},
): void {
	let pointerId: number | null = null;
	let previewFrame: number | undefined;
	let previewRatio = 0;
	const setScrubbing = (active: boolean) => {
		slider.dataset.dragging = active ? "true" : "false";
		if (wrap) wrap.dataset.scrubbing = active ? "true" : "false";
	};
	const readPointer = (event: PointerEvent) => {
		const { left, width } = slider.getBoundingClientRect();
		if (width > 0)
			return Math.max(0, Math.min(1, (event.clientX - left) / width));
	};
	const update = (event: PointerEvent) => {
		const ratio = readPointer(event);
		if (ratio === undefined) return;
		if (!preview) {
			write(ratio);
			return;
		}
		previewRatio = ratio;
		previewFrame ??= requestAnimationFrame(() => {
			previewFrame = undefined;
			preview.update(previewRatio);
		});
	};
	const stopScrubbing = () => {
		pointerId = null;
		setScrubbing(false);
		if (previewFrame !== undefined) cancelAnimationFrame(previewFrame);
		previewFrame = undefined;
	};

	const onPointerDown = (event: PointerEvent) => {
		if (event.button !== 0 || pointerId !== null) return;
		pointerId = event.pointerId;
		slider.setPointerCapture(pointerId);
		setScrubbing(true);
		preview?.start();
		update(event);
	};
	const onPointerMove = (event: PointerEvent) => {
		if (event.pointerId === pointerId) update(event);
	};
	const onPointerUp = (event: PointerEvent) => {
		if (event.pointerId !== pointerId) return;
		stopScrubbing();
		const ratio = readPointer(event);
		if (ratio !== undefined) write(ratio);
		else preview?.cancel();
	};
	const onPointerCancel = (event: PointerEvent) => {
		if (event.pointerId !== pointerId) return;
		stopScrubbing();
		preview?.cancel();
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
	slider.addEventListener("pointercancel", onPointerCancel);
	slider.addEventListener("lostpointercapture", onPointerCancel);
	slider.addEventListener("keydown", onKeyDown);

	cleanups.push(() => {
		slider.removeEventListener("pointerdown", onPointerDown);
		slider.removeEventListener("pointermove", onPointerMove);
		slider.removeEventListener("pointerup", onPointerUp);
		slider.removeEventListener("pointercancel", onPointerCancel);
		slider.removeEventListener("lostpointercapture", onPointerCancel);
		slider.removeEventListener("keydown", onKeyDown);
		stopScrubbing();
	});
}

// Only scroll the inner list. scrollIntoView can also move the whole player.
function revealCurrent(deck: HTMLElement, smooth = false) {
	if (deck.dataset.activeTab !== "queue") return;
	const panel = deck.querySelector<HTMLElement>(".am-queue-list");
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

interface GlidePillController {
	moveTo: (target: HTMLElement | null, options?: { snap?: boolean }) => void;
	snap: () => void;
	destroy: () => void;
}

const PILL_FADE_OUT_MS = 180;

function measurePillSpan(
	target: HTMLElement,
	container: HTMLElement,
): (GlideSpan & { top: number; height: number }) | null {
	if (
		!target.isConnected ||
		!container.isConnected ||
		container.offsetWidth === 0 ||
		container.offsetHeight === 0 ||
		target.offsetWidth === 0 ||
		target.offsetHeight === 0
	) {
		return null;
	}
	let left = 0;
	let top = 0;
	let current: HTMLElement | null = target;
	while (current && current !== container) {
		left += current.offsetLeft;
		top += current.offsetTop;
		current = current.offsetParent as HTMLElement | null;
	}
	let width = target.offsetWidth;
	let height = target.offsetHeight;
	if (current !== container) {
		const cRect = container.getBoundingClientRect();
		const tRect = target.getBoundingClientRect();
		if (tRect.width === 0 || tRect.height === 0) return null;
		const scaleX = cRect.width / container.offsetWidth || 1;
		const scaleY = cRect.height / container.offsetHeight || 1;
		const originX = cRect.left + container.clientLeft * scaleX;
		const originY = cRect.top + container.clientTop * scaleY;
		left = (tRect.left - originX) / scaleX;
		top = (tRect.top - originY) / scaleY;
		width = tRect.width / scaleX;
		height = tRect.height / scaleY;
	}
	return { left, right: left + width, top, height };
}

function createGlidePill(
	container: HTMLElement,
	pill: HTMLElement,
	canAnimate: () => boolean,
	cleanups: Array<() => void>,
): GlidePillController {
	container.dataset.glidePill = "true";
	let target: HTMLElement | null = null;
	let visible = false;
	let hiddenAt = Number.NEGATIVE_INFINITY;
	let state: GlideState | null = null;
	let frame = 0;
	let lastTime = 0;

	const paint = (span: GlideSpan & { top: number; height: number }) => {
		const width = Math.max(span.right - span.left, 0);
		pill.style.translate = `${span.left}px ${span.top}px`;
		pill.style.width = `${width}px`;
		pill.style.height = `${span.height}px`;
	};

	const stop = () => {
		if (frame) {
			cancelAnimationFrame(frame);
			frame = 0;
		}
		delete pill.dataset.gliding;
	};

	const snap = () => {
		stop();
		if (!target) return;
		const span = measurePillSpan(target, container);
		if (!span) return;
		state = glideAt(span);
		paint(span);
	};

	const tick = (now: number) => {
		frame = 0;
		if (!visible && now - hiddenAt >= PILL_FADE_OUT_MS) {
			delete pill.dataset.gliding;
			return;
		}
		if (!target || !state || !canAnimate() || prefersReducedMotion()) {
			snap();
			return;
		}
		const span = measurePillSpan(target, container);
		if (!span) {
			state = null;
			delete pill.dataset.gliding;
			return;
		}
		state = stepGlide(state, span, LIVELY_GLIDE_FEEL, now - lastTime);
		lastTime = now;
		if (isGlideAtRest(state, span)) {
			snap();
			return;
		}
		const stretched = glideSpan(state, LIVELY_GLIDE_FEEL);
		paint({ ...stretched, top: span.top, height: span.height });
		frame = requestAnimationFrame(tick);
	};

	const moveTo = (
		nextTarget: HTMLElement | null,
		options?: { snap?: boolean },
	) => {
		const now = performance.now();
		const onScreen = visible || now - hiddenAt < PILL_FADE_OUT_MS;
		if (
			!nextTarget ||
			container.offsetWidth === 0 ||
			container.offsetHeight === 0
		) {
			visible = false;
			hiddenAt = now;
			pill.dataset.visible = "false";
			if (container.offsetWidth === 0 || container.offsetHeight === 0) {
				target = nextTarget;
				state = null;
				stop();
			}
			return;
		}
		const span = measurePillSpan(nextTarget, container);
		if (!span) {
			visible = false;
			target = nextTarget;
			state = null;
			hiddenAt = now;
			pill.dataset.visible = "false";
			stop();
			return;
		}
		const sameTarget = target === nextTarget;
		target = nextTarget;
		visible = true;
		pill.dataset.visible = "true";

		if (
			options?.snap ||
			!onScreen ||
			!state ||
			(sameTarget && !frame) ||
			!canAnimate() ||
			prefersReducedMotion() ||
			document.hidden
		) {
			stop();
			state = glideAt(span);
			paint(span);
			return;
		}
		if (!frame) {
			pill.dataset.gliding = "true";
			lastTime = now;
			frame = requestAnimationFrame(tick);
		}
	};

	let ro: ResizeObserver | undefined;
	if (typeof ResizeObserver !== "undefined") {
		ro = new ResizeObserver(() => {
			if (!frame && visible) snap();
		});
		ro.observe(container);
	}

	const destroy = () => {
		stop();
		ro?.disconnect();
		target = null;
		state = null;
		delete container.dataset.glidePill;
	};
	cleanups.push(destroy);

	return { moveTo, snap, destroy };
}

interface PanelController {
	show: (tab: "queue" | "lyrics" | "closed", remember?: boolean) => void;
	toggle: (tab: "queue" | "lyrics") => void;
	getTab: () => string;
	onTabChange?: () => void;
}

function bindPanels(
	root: HTMLElement,
	prefs: VisualPrefs,
	cleanups: Array<() => void>,
	onTabSettled?: (tab: string) => void,
): PanelController | null {
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const side = root.querySelector<HTMLElement>("[data-am-side]");
	const close = root.querySelector<HTMLButtonElement>("[data-am-close]");
	if (!deck || !side || !close) return null;
	const buttons = root.querySelectorAll<HTMLButtonElement>("[data-am-tab]");
	const toolsContainer = root.querySelector<HTMLElement>("[data-vinyl-tools]");
	const toolsPillEl = root.querySelector<HTMLElement>(
		"[data-vinyl-tools-pill]",
	);
	const toolsPill =
		toolsContainer && toolsPillEl
			? createGlidePill(
					toolsContainer,
					toolsPillEl,
					() => prefs.motion,
					cleanups,
				)
			: null;
	const stage = side.querySelector<HTMLElement>("[data-am-stage]");
	const panels = side.querySelectorAll<HTMLElement>("[data-am-panel]");
	const queuePanel = side.querySelector<HTMLElement>('[data-am-panel="queue"]');
	const queueList = side.querySelector<HTMLElement>(".am-queue-list");
	const lyricsPanel = side.querySelector<HTMLElement>(
		'[data-am-panel="lyrics"]',
	);
	const nowEl = root.querySelector<HTMLElement>(".am-now");
	const artworkWrap = root.querySelector<HTMLElement>(".am-artwork-wrap");
	const key = "music-vinyl-panel";
	const controller = new AbortController();
	const { signal } = controller;
	const tabOrder: Record<string, number> = { lyrics: 0, queue: 1 };
	let glideFrame = 0;
	let glideLastTime = 0;
	let glideStride = 0;
	let glideTargetTab: "lyrics" | "queue" | null = null;
	let glideState: GlideState | null = null;
	let headDirTimer: number | undefined;
	const paintPanelGlide = (pos: number, stride: number) => {
		// Same direction as the bottom pill: lyrics -> queue moves right (+pos).
		if (lyricsPanel) {
			lyricsPanel.style.transform = `translate3d(${pos}px, 0, 0)`;
		}
		if (queuePanel) {
			queuePanel.style.transform = `translate3d(${pos - stride}px, 0, 0)`;
		}
	};
	const stopPanelGlide = (syncVisibility = true, notifySettled = false) => {
		if (glideFrame) {
			cancelAnimationFrame(glideFrame);
			glideFrame = 0;
		}
		if (headDirTimer !== undefined) {
			window.clearTimeout(headDirTimer);
			headDirTimer = undefined;
		}
		glideState = null;
		glideTargetTab = null;
		glideStride = 0;
		if (stage) delete stage.dataset.switching;
		delete side.dataset.headDir;
		const currentTab = deck.dataset.activeTab;
		for (const panel of panels) {
			panel.style.transform = "";
			panel.inert = false;
			if (syncVisibility && currentTab && currentTab !== "closed") {
				panel.classList.toggle("hidden", panel.dataset.amPanel !== currentTab);
			}
		}
		if (notifySettled && currentTab) {
			onTabSettled?.(currentTab);
		}
	};
	const stepPanelGlide = (now: number) => {
		glideFrame = 0;
		if (
			!glideState ||
			!glideTargetTab ||
			glideStride <= 0 ||
			!prefs.motion ||
			prefersReducedMotion() ||
			document.hidden
		) {
			stopPanelGlide(true, true);
			return;
		}
		const targetPos = glideTargetTab === "queue" ? glideStride : 0;
		const targetSpan: GlideSpan = { left: targetPos, right: targetPos + 1 };
		glideState = stepGlide(
			glideState,
			targetSpan,
			PANEL_GLIDE_FEEL,
			now - glideLastTime,
		);
		glideLastTime = now;
		if (isGlideAtRest(glideState, targetSpan)) {
			stopPanelGlide(true, true);
			return;
		}
		paintPanelGlide(glideState.center - 0.5, glideStride);
		glideFrame = requestAnimationFrame(stepPanelGlide);
	};
	cleanups.push(() => {
		stopPanelGlide(false);
		controller.abort();
	});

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
		if (!queueList || typeof IntersectionObserver === "undefined") {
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
			{ root: queueList, rootMargin: "240px 0px" },
		);
		for (const thumb of thumbs) {
			queueObserver.observe(thumb);
		}
		cleanups.push(() => queueObserver?.disconnect());
	};

	const display = (tab: string, remember = true) => {
		const prevTab = deck.dataset.activeTab;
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
		if (tab === "lyrics" && remember)
			void window.__fireflyMusic?.requestLyrics();
		side.inert = closed;
		let activeButton: HTMLButtonElement | null = null;
		for (const button of buttons) {
			const expanded = button.dataset.amTab === tab;
			button.setAttribute("aria-expanded", String(expanded));
			if (expanded) activeButton = button;
		}
		toolsPill?.moveTo(closed ? null : activeButton, { snap: !remember });
		// Keep the outgoing content visible until the fade finishes.
		if (closed) {
			stopPanelGlide(false);
			for (const panel of panels) {
				if (prevTab && panel.dataset.amPanel !== prevTab) {
					panel.classList.add("hidden");
				}
			}
			onTabSettled?.(tab);
		} else {
			const canAnimateSwitch =
				remember &&
				Boolean(stage) &&
				Boolean(lyricsPanel) &&
				Boolean(queuePanel) &&
				prevTab !== undefined &&
				prevTab !== tab &&
				prevTab in tabOrder &&
				tab in tabOrder &&
				prefs.motion &&
				!prefersReducedMotion() &&
				!document.hidden;
			const stageWidth = stage?.clientWidth ?? 0;
			if (canAnimateSwitch && prevTab && stageWidth > 0) {
				const dir = tabOrder[tab] > tabOrder[prevTab] ? "right" : "left";
				const nextStride = stageWidth + PANEL_GLIDE_GAP;
				if (!glideState || glideStride <= 0) {
					const startPos = prevTab === "queue" ? nextStride : 0;
					glideState = glideAt({ left: startPos, right: startPos + 1 });
				} else if (glideStride !== nextStride) {
					const ratio = nextStride / glideStride;
					glideState = {
						...glideState,
						center: (glideState.center - 0.5) * ratio + 0.5,
						centerVelocity: glideState.centerVelocity * ratio,
					};
				}
				glideStride = nextStride;
				glideTargetTab = tab as "lyrics" | "queue";
				if (stage) stage.dataset.switching = "true";
				side.dataset.headDir = dir;
				if (headDirTimer !== undefined) window.clearTimeout(headDirTimer);
				headDirTimer = window.setTimeout(() => {
					headDirTimer = undefined;
					delete side.dataset.headDir;
				}, 360);
				for (const panel of panels) {
					const name = panel.dataset.amPanel;
					const visible = name === "lyrics" || name === "queue";
					panel.classList.toggle("hidden", !visible);
					panel.inert = name !== tab;
				}
				paintPanelGlide(glideState.center - 0.5, glideStride);
				if (!glideFrame) {
					glideLastTime = performance.now();
					glideFrame = requestAnimationFrame(stepPanelGlide);
				}
			} else {
				stopPanelGlide(false);
				for (const panel of panels) {
					panel.classList.toggle("hidden", panel.dataset.amPanel !== tab);
				}
				onTabSettled?.(tab);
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

	if (stage && lyricsPanel && queuePanel) {
		let touchActive = false;
		let touchLock: "none" | "horizontal" | "vertical" = "none";
		let startX = 0;
		let startY = 0;
		let lastX = 0;
		let lastTime = 0;
		let vx = 0;
		let basePos = 0;
		let dragPos = 0;

		stage.addEventListener(
			"touchstart",
			(event) => {
				if (event.touches.length !== 1) return;
				const activeTab = deck.dataset.activeTab;
				if (activeTab !== "lyrics" && activeTab !== "queue") return;
				if (!prefs.motion || prefersReducedMotion()) return;
				const target = event.target;
				if (target instanceof Element && target.closest("input, textarea")) {
					return;
				}
				const touch = event.touches[0];
				if (!touch) return;
				// Leave 24px edge zones for system back-swipe gestures.
				if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) {
					return;
				}
				touchActive = true;
				touchLock = "none";
				startX = touch.clientX;
				startY = touch.clientY;
				lastX = startX;
				lastTime = performance.now();
				vx = 0;
			},
			{ signal, passive: true },
		);

		stage.addEventListener(
			"touchmove",
			(event) => {
				if (!touchActive || event.touches.length !== 1) return;
				const touch = event.touches[0];
				if (!touch) return;
				const dx = touch.clientX - startX;
				const dy = touch.clientY - startY;
				if (touchLock === "none") {
					if (Math.hypot(dx, dy) < 10) return;
					if (Math.abs(dx) > Math.abs(dy) * 1.25) {
						const stageWidth = stage.clientWidth;
						if (stageWidth <= 0) {
							touchActive = false;
							return;
						}
						touchLock = "horizontal";
						if (glideFrame) {
							cancelAnimationFrame(glideFrame);
							glideFrame = 0;
						}
						glideStride = stageWidth + PANEL_GLIDE_GAP;
						basePos = glideState
							? glideState.center - 0.5
							: deck.dataset.activeTab === "queue"
								? glideStride
								: 0;
						dragPos = basePos;
						stage.dataset.switching = "true";
						startQueueThumbLoader();
						void window.__fireflyMusic?.requestLyrics();
						for (const panel of panels) {
							const name = panel.dataset.amPanel;
							const show = name === "lyrics" || name === "queue";
							panel.classList.toggle("hidden", !show);
						}
					} else {
						touchLock = "vertical";
						return;
					}
				}
				if (touchLock !== "horizontal") return;
				event.preventDefault();
				const now = performance.now();
				const dt = now - lastTime;
				if (dt > 0) {
					const instantVx = ((touch.clientX - lastX) / dt) * 1000;
					vx = vx * 0.35 + instantVx * 0.65;
					lastX = touch.clientX;
					lastTime = now;
				}
				const rawPos = basePos + dx;
				if (rawPos < 0) {
					dragPos = rawPos * 0.22;
				} else if (rawPos > glideStride) {
					dragPos = glideStride + (rawPos - glideStride) * 0.22;
				} else {
					dragPos = rawPos;
				}
				paintPanelGlide(dragPos, glideStride);
			},
			{ signal, passive: false },
		);

		const finishTouch = () => {
			if (!touchActive) return;
			const wasHorizontal = touchLock === "horizontal";
			touchActive = false;
			touchLock = "none";
			if (!wasHorizontal || glideStride <= 0) return;

			const activeTab = deck.dataset.activeTab;
			if (activeTab !== "lyrics" && activeTab !== "queue") {
				stopPanelGlide(true);
				return;
			}
			const velocity = Math.max(-2400, Math.min(2400, vx));
			let nextTab: "lyrics" | "queue" = activeTab;
			if (activeTab === "lyrics") {
				if (dragPos > glideStride * 0.26 || (velocity > 320 && dragPos > 18)) {
					nextTab = "queue";
				}
			} else if (
				dragPos < glideStride * 0.74 ||
				(velocity < -320 && glideStride - dragPos > 18)
			) {
				nextTab = "lyrics";
			}

			glideState = {
				center: dragPos + 0.5,
				centerVelocity: velocity,
				size: 1,
				sizeVelocity: 0,
			};
			if (nextTab !== activeTab) {
				display(nextTab);
			} else {
				glideTargetTab = activeTab;
				if (!glideFrame) {
					glideLastTime = performance.now();
					glideFrame = requestAnimationFrame(stepPanelGlide);
				}
			}
		};

		stage.addEventListener("touchend", finishTouch, { signal, passive: true });
		stage.addEventListener("touchcancel", finishTouch, {
			signal,
			passive: true,
		});
	}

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
const ROMANIZATION_PREF_KEY = "dc-music-lyrics-romanization";

interface VisualPrefs {
	theme: boolean;
	motion: boolean;
	romanization: boolean;
	onThemeChange?: (enabled: boolean) => void;
	onMotionChange?: (enabled: boolean) => void;
	onRomanizationChange?: (enabled: boolean) => void;
	onPopoverOpen?: () => void;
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
	const romanizationToggle = root.querySelector<HTMLButtonElement>(
		'[data-vinyl-toggle="romanization"]',
	);

	const prefs: VisualPrefs = {
		theme: readBoolPref(THEME_PREF_KEY, true),
		motion: readBoolPref(MOTION_PREF_KEY, true),
		romanization: readBoolPref(ROMANIZATION_PREF_KEY, false),
	};

	const syncToggleUI = () => {
		if (deck) {
			deck.dataset.themeEnabled = String(prefs.theme);
			deck.dataset.motionEnabled = String(prefs.motion);
		}
		themeToggle?.setAttribute("aria-checked", String(prefs.theme));
		motionToggle?.setAttribute("aria-checked", String(prefs.motion));
		romanizationToggle?.setAttribute(
			"aria-checked",
			String(prefs.romanization),
		);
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
		if (open) prefs.onPopoverOpen?.();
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

	romanizationToggle?.addEventListener(
		"click",
		() => {
			prefs.romanization = !prefs.romanization;
			writeBoolPref(ROMANIZATION_PREF_KEY, prefs.romanization);
			syncToggleUI();
			prefs.onRomanizationChange?.(prefs.romanization);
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

function bindPlaybackRoutes(
	root: HTMLElement,
	labels: VinylI18n["route"],
	mgr: MusicManagerApi,
	prefs: VisualPrefs,
	cleanups: Array<() => void>,
): void {
	const routeOptions = root.querySelector<HTMLElement>(".am-route-options");
	const routeThumb = root.querySelector<HTMLElement>(".am-route-thumb");
	const routePill =
		routeOptions && routeThumb
			? createGlidePill(routeOptions, routeThumb, () => prefs.motion, cleanups)
			: null;
	const choices = root.querySelectorAll<HTMLButtonElement>(
		"[data-vinyl-route-choice]",
	);
	const retest = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-route-retest]",
	);
	const active = root.querySelector<HTMLElement>("[data-vinyl-route-active]");
	const preferred = root.querySelector<HTMLElement>(
		"[data-vinyl-route-preferred]",
	);
	const status = root.querySelector<HTMLElement>("[data-vinyl-route-status]");
	const recover = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-route-switch]",
	);
	const feedback = root.querySelector<HTMLElement>(
		"[data-vinyl-route-feedback]",
	);
	const settings = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-visuals-btn]",
	);
	if (!retest || !active || !preferred || !status || !recover || !feedback)
		return;

	const router = mediaRouter();
	const controller = new AbortController();
	const { signal } = controller;
	cleanups.push(() => controller.abort());
	let switching = false;
	let selecting = false;
	let trackVersion = 0;

	const sync = (snapPill = false) => {
		const state = mgr.getState();
		const choice = router.manual ? router.preferred : "auto";
		const pending = router.phase === "pending" || selecting;
		active.textContent = labels[state.activeSource ?? "idle"];
		preferred.textContent = labels[choice];
		let activeChoice: HTMLButtonElement | null = null;
		for (const button of choices) {
			const pressed = button.dataset.vinylRouteChoice === choice;
			button.disabled = pending;
			button.setAttribute("aria-pressed", String(pressed));
			if (pressed) activeChoice = button;
		}
		routePill?.moveTo(activeChoice, { snap: snapPill });
		retest.disabled = pending;
		status.textContent = pending
			? labels.pending
			: router.capacityUnavailable
				? labels.unavailable
				: "";
		status.hidden = !status.textContent;
		recover.hidden =
			!state.canSwitchSource || !(state.error || state.slowBuffering);
		recover.disabled = switching;
		if (recover.hidden) feedback.hidden = true;
	};

	const select = async (choice: string | undefined) => {
		const failed = mgr.getState().error;
		const version = trackVersion;
		selecting = true;
		sync();
		try {
			if (choice === "r2" || choice === "tencent") {
				const selected = await router.selectSource(choice);
				if (
					failed &&
					!signal.aborted &&
					version === trackVersion &&
					selected === choice
				)
					await mgr.switchSourceAndResume(choice);
			} else await router.start(true);
		} finally {
			selecting = false;
			if (!signal.aborted) sync();
		}
	};
	for (const button of choices) {
		button.addEventListener(
			"click",
			() => void select(button.dataset.vinylRouteChoice),
			{ signal },
		);
	}
	retest.addEventListener("click", () => void select("auto"), { signal });
	settings?.addEventListener("click", () => sync(true), { signal });
	prefs.onPopoverOpen = () => sync(true);
	cleanups.push(() => {
		prefs.onPopoverOpen = undefined;
	});

	recover.addEventListener(
		"click",
		async () => {
			const hadFocus = document.activeElement === recover;
			switching = true;
			feedback.hidden = true;
			sync();
			const version = trackVersion;
			const switched = await mgr.switchSourceAndResume();
			switching = false;
			if (signal.aborted) return;
			sync();
			if (
				switched &&
				hadFocus &&
				recover.hidden &&
				document.activeElement === document.body
			) {
				settings?.focus({ preventScroll: true });
			} else if (!switched && version === trackVersion && !recover.hidden) {
				feedback.textContent = labels.switchUnavailable;
				feedback.hidden = false;
			}
		},
		{ signal },
	);

	router.addEventListener("change", () => sync(), { signal });
	window.addEventListener(
		"fm:track",
		() => {
			trackVersion++;
			feedback.hidden = true;
			sync();
		},
		{ signal },
	);
	for (const event of [
		"fm:init",
		"fm:play-state",
		"fm:buffering",
		"fm:source",
		"fm:error",
	]) {
		window.addEventListener(event, () => sync(), { signal });
	}
	sync(true);
}

function copyWithTextarea(text: string): boolean {
	const input = document.createElement("textarea");
	const focused = document.activeElement;
	input.value = text;
	input.readOnly = true;
	input.className = "sr-only";
	document.body.append(input);
	try {
		input.select();
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		input.remove();
		if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
	}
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
	bindPlaybackRoutes(root, labels.route, mgr, prefs, cleanups);
	const sharedUrl = new URL(window.location.href);
	const targetIndex = resolveSharedTrackIndex(
		queueRows.map((row) => ({ id: row.dataset.trackId })),
		sharedUrl,
	);
	const shareButton =
		root.querySelector<HTMLButtonElement>("[data-vinyl-share]");
	const shareStatus = root.querySelector<HTMLElement>(
		"[data-vinyl-share-status]",
	);
	const shareController = new AbortController();
	let shareTimer: number | undefined;
	const showShareStatus = (text: string, copied = false) => {
		window.clearTimeout(shareTimer);
		if (shareButton) shareButton.dataset.copied = String(copied);
		if (shareStatus) {
			shareStatus.textContent = text;
			shareStatus.dataset.visible = "true";
		}
		shareTimer = window.setTimeout(() => {
			if (shareButton) delete shareButton.dataset.copied;
			if (!shareStatus) return;
			delete shareStatus.dataset.visible;
			shareTimer = window.setTimeout(() => {
				shareStatus.textContent = "";
			}, 180);
		}, 2000);
	};
	cleanups.push(() => {
		shareController.abort();
		window.clearTimeout(shareTimer);
		if (shareButton) delete shareButton.dataset.copied;
		if (shareStatus) {
			delete shareStatus.dataset.visible;
			shareStatus.textContent = "";
		}
	});
	if (targetIndex === -1) showShareStatus(labels.trackNotFound);

	const getShareTrackId = () => {
		const { initialized, track } = mgr.getState();
		if (initialized) {
			return track && "id" in track && typeof track.id === "string"
				? track.id
				: undefined;
		}
		return queueRows.find((row) => row.getAttribute("aria-current") === "true")
			?.dataset.trackId;
	};
	let copying = false;
	shareButton?.addEventListener(
		"click",
		async () => {
			const id = getShareTrackId();
			if (!id || copying) return;
			const href = buildTrackShareUrl(window.location.href, id);
			copying = true;
			let copied = false;
			try {
				await navigator.clipboard.writeText(href);
				copied = true;
			} catch {
				if (!shareController.signal.aborted) copied = copyWithTextarea(href);
			} finally {
				copying = false;
			}
			if (!shareController.signal.aborted) {
				showShareStatus(
					copied ? labels.shareCopied : labels.shareFailed,
					copied,
				);
			}
		},
		{ signal: shareController.signal },
	);
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const artworkFrame = root.querySelector<HTMLElement>(
		"[data-vinyl-artwork-frame]",
	);
	const metaRow = root.querySelector<HTMLElement>("[data-vinyl-meta-row]");
	const errorPill = root.querySelector<HTMLElement>("[data-vinyl-error]");
	const playlistRetry = root.querySelector<HTMLButtonElement>(
		"[data-vinyl-playlist-retry]",
	);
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
	let coverSources: string[] = [];
	let coverSourceIndex = 0;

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
	const syncBrowserThemeColor = () => {
		const root = document.documentElement;
		if (!prefs.theme) {
			root.style.removeProperty("--browser-theme-color");
			return;
		}
		const style = getComputedStyle(deck);
		const edge =
			style.getPropertyValue("--music-edge").trim() ||
			style.getPropertyValue("--music-bg").trim();
		if (edge) root.style.setProperty("--browser-theme-color", edge);
		else root.style.removeProperty("--browser-theme-color");
	};
	const renderTheme = (theme: MusicThemeState) => {
		if (prefs.theme && !theme.pending) applyMusicThemeVars(deck, theme.tokens);
		syncBrowserThemeColor();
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
	} else {
		syncBrowserThemeColor();
	}
	cleanups.push(subscribeMusicTheme(renderTheme), () => background?.destroy());
	prefs.onThemeChange = (enabled) => {
		if (!enabled) clearMusicThemeVars(deck);
		background?.setThemeEnabled(enabled);
		renderTheme(readTheme());
	};
	cleanups.push(() => {
		prefs.onThemeChange = undefined;
		document.documentElement.style.removeProperty("--browser-theme-color");
		metadataAnimation?.cancel();
		artworkFrame?.classList.remove("is-switching");
		artworkFrame?.style.removeProperty("--old-cover");
	});

	function syncQueueActive() {
		const audible = isPlaying && !isBuffering;
		if (shareButton) shareButton.disabled = !getShareTrackId();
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

	function syncError() {
		const { error, playlistFailed, playlistLoading } = mgr.getState();
		const text = error?.trim() || (playlistFailed ? labels.playlistFailed : "");
		if (errorPill) {
			if (errorPill.textContent !== text) errorPill.textContent = text;
			errorPill.classList.toggle("hidden", !text);
		}
		if (playlistRetry) {
			playlistRetry.hidden = !playlistFailed;
			playlistRetry.disabled = playlistLoading;
		}
	}

	function syncPlaybackState() {
		background?.setPlayback(isPlaying, isBuffering);
		const audible = isPlaying && !isBuffering;
		el.deck.dataset.playing = audible ? "true" : "false";
		el.deck.dataset.buffering = isBuffering ? "true" : "false";
		syncError();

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

	// AMLL owns manual scrolling. Read its suspension state for the existing button.
	const player = lyricLines
		? new (class extends DomLyricPlayer {
				private preserveScroll = false;

				constructor() {
					super();
					this.setEnableAutoSeekDetection(false);
					const calc = this.layoutCalculator;
					const setLineHeight = calc.setLineHeight.bind(calc);
					// Hiding the lyrics panel (display: none) emits 0px ResizeObserver
					// entries. Ignoring non-positive heights prevents AMLL from marking
					// mounted lines as measured at 0px and deadlocking isInRenderRange().
					calc.setLineHeight = (index: number, height: number) => {
						if (!Number.isFinite(height) || height <= 0) return;
						setLineHeight(index, height);
					};
				}

				get browsing() {
					return this.scrollState.isAutoAlignSuspended;
				}

				override getEnableSpring() {
					// New rows start outside the viewport. Without a playback frame
					// loop, apply their target positions immediately instead of animating.
					return this.getIsPlaying() && super.getEnableSpring();
				}

				withScrollPreserved(update: () => void) {
					this.preserveScroll = true;
					try {
						update();
					} finally {
						this.preserveScroll = false;
					}
				}

				override resetScroll() {
					if (!this.preserveScroll) super.resetScroll();
				}

				override calcLayout(reason: LayoutReason) {
					super.calcLayout(reason);
					// Commit layouts from AMLL's observers and scroll handlers while paused.
					if (
						!this.getIsPlaying() &&
						(reason === LayoutReason.Resize ||
							reason === LayoutReason.ContinuousScroll ||
							reason === LayoutReason.DiscreteScroll)
					) {
						this.update(0);
					}
				}
			})()
		: undefined;
	const playerElement = player?.getElement();
	if (playerElement) lyricLines?.append(playerElement);
	player?.setLyricProcessConfig({
		optimizeOptions: {
			normalizeSpaces: false,
			resetLineTimestamps: false,
			cleanUnintentionalOverlaps: true,
			tryAdvanceStartTime: false,
		},
	});

	const lyricEvents = new AbortController();
	const lyricSignal = { signal: lyricEvents.signal };
	const forcedColors = window.matchMedia("(forced-colors: active)");
	const translationKey = "dc-music-lyrics-translation";
	let showTranslation = readBoolPref(translationKey, true);
	let lyrics: readonly LyricLine[] = [];
	let lyricDuration = 0;
	let renderedLyrics: readonly LyricLine[] | undefined;
	let renderedDuration = 0;
	let lyricPreviewTime: number | undefined;
	let progressFrame: number | undefined;
	let frameTimestamp: number | undefined;

	let lastRaw: number | undefined;
	let lastRawChange = 0;
	let stalled = false;

	const lyricsVisible = () =>
		deck.dataset.activeTab === "lyrics" && !document.hidden;
	const lyricsReady = () => lyrics.length > 0 && lyricsVisible();
	const lyricsPlaying = () =>
		lyricsReady() &&
		isPlaying &&
		!isBuffering &&
		el.progressTrack.dataset.dragging !== "true";

	function syncLyricReturn() {
		if (!lyricReturn) return;
		if (
			!lyricsVisible() &&
			root.querySelector('[data-am-stage][data-switching="true"]')
		) {
			return;
		}
		lyricReturn.hidden = !lyricsReady() || !player?.browsing;
	}

	function stopLyricProgress() {
		if (progressFrame !== undefined) cancelAnimationFrame(progressFrame);
		progressFrame = undefined;
		frameTimestamp = undefined;
		lastRaw = undefined;
		stalled = false;
	}

	function syncLyricPlayback() {
		if (!player) return;
		const playing = lyricsPlaying() && !stalled;
		if (player.getIsPlaying() !== playing) {
			if (playing) {
				positionLyrics(mgr.getPlaybackTime(), false);
				player.resume();
			} else player.pause();
		}
	}

	function stepLyricProgress(now: number) {
		progressFrame = undefined;
		if (!player || !lyricsPlaying()) return;
		const raw = mgr.getPlaybackTime();
		const timeMs = Math.round(raw * 1000);
		const moved = lastRaw !== undefined && raw !== lastRaw;
		if (raw !== lastRaw) lastRawChange = now;
		lastRaw = raw;

		if (!stalled && now - lastRawChange > 180) {
			stalled = true;
			player.pause();
		}
		if (!stalled) {
			player.setCurrentTime(timeMs);
			player.update(Math.min(now - (frameTimestamp ?? now), 100));
			syncLyricReturn();
		} else if (moved) {
			positionLyrics(raw, false);
			stalled = false;
			player.resume();
		}
		frameTimestamp = now;
		progressFrame = requestAnimationFrame(stepLyricProgress);
	}

	function refreshLyricTime() {
		const shouldTick = lyricsPlaying();
		if (!shouldTick) stopLyricProgress();
		syncLyricPlayback();
		if (!player || !lyricsReady()) return;
		if (shouldTick) progressFrame ??= requestAnimationFrame(stepLyricProgress);
		syncLyricReturn();
	}

	function positionLyrics(raw: number, resetScroll: boolean) {
		if (!player || !lyricsReady()) return;
		const time = Math.round(raw * 1000);
		if (resetScroll) player.resetScroll();
		player.withScrollPreserved(() => player.setCurrentTime(time, true));
		player.update(0);
		syncLyricReturn();
	}

	function renderLyricLines(
		time = lyricPreviewTime ?? mgr.getPlaybackTime(),
		resetScroll = true,
	) {
		if (!player || !lyricsReady()) return false;
		if (lyrics === renderedLyrics && lyricDuration === renderedDuration)
			return false;
		renderedLyrics = lyrics;
		renderedDuration = lyricDuration;
		const rebuild = () =>
			player.setLyricLines(
				toAmllLyricLines(lyrics, lyricDuration),
				Math.round(time * 1000),
			);
		if (resetScroll) rebuild();
		else player.withScrollPreserved(rebuild);
		for (const { mainLine } of player.currentLyricGroups) {
			const row = mainLine.getElement();
			row.tabIndex = 0;
			row.setAttribute("role", "button");
		}
		refreshLyricTime();
		return true;
	}

	function syncLyricPanel() {
		stopLyricProgress();
		const time = lyricPreviewTime ?? mgr.getPlaybackTime();
		if (!renderLyricLines(time)) positionLyrics(time, false);
		refreshLyricTime();
	}

	function syncLyricMotion() {
		const enabled =
			prefs.motion && !reducedMotion.matches && !forcedColors.matches;
		if (lyricsBox) lyricsBox.dataset.lyricMotion = String(enabled);
		player?.setEnableBlur(enabled);
		player?.setEnableScale(enabled);
		player?.setEnableSpring(enabled);
		syncLyricPlayback();
		if (lyricsReady()) {
			player?.calcLayout(LayoutReason.Resize);
			player?.update(0);
		}
	}

	function syncLyricTextVisibility() {
		if (lyricsBox) {
			lyricsBox.dataset.showTranslation = String(showTranslation);
			lyricsBox.dataset.showRomanization = String(prefs.romanization);
		}
		lyricTranslation?.setAttribute("aria-pressed", String(showTranslation));
		if (lyricsReady()) {
			// AMLL's ResizeObserver updates measured row heights after display changes.
			player?.calcLayout(LayoutReason.Resize);
			player?.update(0);
		}
	}

	player?.addEventListener(
		"line-click",
		(event) => {
			const { startTime } = (event as LyricLineMouseEvent).line.getLine();
			const time = startTime / 1000;
			lyricPreviewTime = undefined;
			mgr.seekToTime(time);
			if (player.getIsPlaying()) player.pause();
			positionLyrics(time, false);
			refreshLyricTime();
		},
		lyricSignal,
	);
	playerElement?.addEventListener(
		"keydown",
		(event) => {
			if (event.key !== "Enter" && event.key !== " ") return;
			const row = event.target;
			if (
				!(row instanceof HTMLElement) ||
				row.getAttribute("role") !== "button"
			)
				return;
			event.preventDefault();
			row.click();
		},
		lyricSignal,
	);
	playerElement?.addEventListener("wheel", syncLyricReturn, lyricSignal);
	playerElement?.addEventListener("touchmove", syncLyricReturn, lyricSignal);
	lyricReturn?.addEventListener(
		"click",
		() => {
			player?.resetScroll();
			player?.calcLayout(LayoutReason.Resize);
			player?.update(0);
			syncLyricReturn();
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
			writeBoolPref(translationKey, showTranslation);
			syncLyricTextVisibility();
		},
		lyricSignal,
	);
	prefs.onRomanizationChange = syncLyricTextVisibility;
	syncLyricTextVisibility();
	syncLyricMotion();
	if (panels) panels.onTabChange = syncLyricPanel;
	document.addEventListener("visibilitychange", syncLyricPanel, lyricSignal);
	reducedMotion.addEventListener("change", syncLyricMotion, lyricSignal);
	forcedColors.addEventListener("change", syncLyricMotion, lyricSignal);
	cleanups.push(() => {
		lyricEvents.abort();
		stopLyricProgress();
		player?.dispose();
		playerElement?.remove();
		prefs.onRomanizationChange = undefined;
		if (panels) panels.onTabChange = undefined;
	});

	function syncLyrics(
		lines: readonly LyricLine[],
		status: MusicManagerState["lyricsStatus"],
	) {
		if (!lyricsBox || !message) return;
		stopLyricProgress();
		lyrics = status === "loaded" ? lines : [];
		lyricsBox.dataset.hasLines = String(status === "loaded");
		if (lyricTranslation)
			lyricTranslation.hidden =
				status !== "loaded" || !lines.some((line) => line.translation);
		if (lyricRetry) lyricRetry.hidden = status !== "failed";
		if (lyricSub) lyricSub.hidden = status !== "instrumental";
		if (status === "loaded") {
			renderLyricLines();
		} else {
			if (renderedLyrics) player?.setLyricLines([]);
			renderedLyrics = undefined;
			message.textContent = {
				none: labels.noLyrics,
				idle: labels.loadingLyrics,
				loading: labels.loadingLyrics,
				instrumental: labels.instrumental,
				failed: labels.failedLyrics,
				invalid: labels.invalidLyrics,
			}[status];
		}
		syncLyricReturn();
	}

	function applyCoverSource() {
		const source = coverSources[coverSourceIndex];
		if (source) {
			assignMedia(el.coverImg, source);
		} else {
			el.coverImg.removeAttribute("src");
			el.coverImg.alt = labels.noCover;
			el.coverImg.classList.add("opacity-0");
			artworkFrame?.classList.remove("is-switching");
		}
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
				!(
					/\.flac(?:\?|#|$)/i.test(track.url) ||
					/\.m4a(?:\?|#|$)/i.test(track.alacUrl ?? "")
				),
			);
		}

		const narrow = matchMedia("(max-width: 760px)").matches;
		const orderedCovers = narrow
			? [track.preview, track.pic]
			: [track.pic, track.preview];
		const nextSources = [
			...new Set(
				orderedCovers
					.map((url) => normalizeCoverKey(url ?? ""))
					.filter(Boolean),
			),
		];
		if (
			coverSources[0] !== nextSources[0] ||
			coverSources[1] !== nextSources[1]
		) {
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
			const initialCover =
				!coverSources.length &&
				currentIndex === 0 &&
				normalizeCoverKey(el.coverImg.getAttribute("src") ?? "") ===
					nextSources[0];
			coverSources = nextSources;
			coverSourceIndex = 0;
			if (!initialCover) {
				applyCoverSource();
			} else if (el.coverImg.complete && !el.coverImg.naturalWidth) {
				// The server-rendered image may have failed before initialization.
				coverSourceIndex++;
				applyCoverSource();
			}
		}
		const hasCover = Boolean(coverSources[coverSourceIndex]);
		el.coverImg.alt = hasCover
			? `${track.name} - ${track.artist.trim()}`
			: labels.noCover;
		el.coverImg.classList.toggle("opacity-0", !hasCover);
		el.deck.setAttribute("data-music-track-ready", "");

		syncQueueActive();
		if (el.deck.dataset.activeTab === "queue") revealCurrent(el.deck, changed);
	}

	function syncAll() {
		const s = mgr.getState();
		syncError();
		if (!s.initialized) return;

		if (s.playlist.length === 0) {
			el.titleEl.textContent = s.error || labels.noSongs;
			el.artistEl.textContent = "";
			if (shareButton) shareButton.disabled = true;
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

	const initialState = mgr.getState();
	let linkedTrackIndex =
		targetIndex === -1
			? initialState.initialized
				? initialState.currentIndex
				: null
			: targetIndex;
	onWindowEvent("fm:init", () => syncAll());
	onWindowEvent("fm:playlist-status", syncError);
	const retryFullPlaylist = () => mgr.retryPlaylist();
	playlistRetry?.addEventListener("click", retryFullPlaylist);
	cleanups.push(() =>
		playlistRetry?.removeEventListener("click", retryFullPlaylist),
	);
	onWindowEvent("fm:track", (e: Event) => {
		const detail = (e as CustomEvent<{ index: number; track: MusicTrack }>)
			.detail;
		if (targetIndex !== null) {
			if (linkedTrackIndex === null) linkedTrackIndex = detail.index;
			if (detail.index !== linkedTrackIndex) {
				const currentUrl = new URL(window.location.href);
				if (
					currentUrl.pathname === sharedUrl.pathname &&
					currentUrl.searchParams.get("track") ===
						sharedUrl.searchParams.get("track")
				) {
					window.history.replaceState(
						window.history.state,
						"",
						cleanSharedTrackUrl(currentUrl.href),
					);
				}
			}
		}
		const total = mgr.getState().playlist.length || queueRows.length;
		lyricDuration = 0;
		lyricPreviewTime = undefined;
		stopLyricProgress();
		syncTrack(detail.index, detail.track, total, true);
		syncError();
		if (!renderLyricLines(0)) positionLyrics(0, true);
		if (el.deck.dataset.activeTab === "lyrics") void mgr.requestLyrics();
		syncProgress(0, 0, 0);
		refreshLyricTime();
		syncLyricReturn();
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
	onWindowEvent("fm:playing", () => {
		refreshLyricTime();
	});
	onWindowEvent("fm:seeked", (e: Event) => {
		const d = (e as CustomEvent<{ currentTime: number; duration: number }>)
			.detail;
		if (d.duration > 0 && lyricDuration !== d.duration) {
			lyricDuration = d.duration;
			if (renderLyricLines(lyricPreviewTime ?? d.currentTime, false)) return;
		}
		if (el.progressTrack.dataset.dragging === "true") return;
		stopLyricProgress();
		positionLyrics(d.currentTime, false);
		refreshLyricTime();
	});
	onWindowEvent("fm:time", (e: Event) => {
		const d = (
			e as CustomEvent<
				Pick<MusicManagerState, "progress" | "currentTime" | "duration">
			>
		).detail;
		if (lyricDuration !== d.duration) {
			lyricDuration = d.duration;
			renderLyricLines(lyricPreviewTime ?? d.currentTime, false);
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
		const sameTrack = currentIndex === mgr.getState().currentIndex;
		if (!sameTrack) {
			lyricDuration = 0;
			lyricPreviewTime = undefined;
		}
		syncLyrics(d.lyrics, d.status);
		if (sameTrack) refreshLyricTime();
	});
	onWindowEvent("fm:source", syncError);
	onWindowEvent("fm:error", syncError);

	const onCoverSettled = (event: Event) => {
		artworkFrame?.classList.remove("is-switching");
		if (event.type !== "error" || !coverSources[coverSourceIndex]) return;
		coverSourceIndex++;
		applyCoverSource();
	};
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

	const skipAnimations = new WeakMap<Element, Animation[]>();
	const liveControlAnimations = new Set<Animation>();
	let playPopAnimation: Animation | undefined;

	const trackSkipAnimation = (element: Element, animation: Animation) => {
		skipAnimations.set(element, [animation]);
		liveControlAnimations.add(animation);
		animation.addEventListener(
			"finish",
			() => {
				liveControlAnimations.delete(animation);
			},
			{ once: true },
		);
	};

	const cancelSkipAnimations = (elements: Element[]) => {
		for (const element of elements) {
			const previous = skipAnimations.get(element);
			if (!previous) continue;
			for (const animation of previous) {
				animation.cancel();
				liveControlAnimations.delete(animation);
			}
			skipAnimations.delete(element);
		}
	};

	const triggerSkipRelay = (
		button: HTMLButtonElement,
		direction: "prev" | "next",
	) => {
		if (!prefs.motion || reducedMotion.matches) return;
		const enter = button.querySelector<SVGElement>('[data-skip-arrow="enter"]');
		const back = button.querySelector<SVGElement>('[data-skip-arrow="back"]');
		const front = button.querySelector<SVGElement>('[data-skip-arrow="front"]');
		const targets: Element[] = [button];
		if (enter) targets.push(enter);
		if (back) targets.push(back);
		if (front) targets.push(front);
		cancelSkipAnimations(targets);
		const sign = direction === "next" ? 1 : -1;
		trackSkipAnimation(
			button,
			button.animate(
				[
					{ transform: "scale(1) translateX(0)" },
					{ transform: `scale(0.88) translateX(${sign * 3}px)`, offset: 0.28 },
					{ transform: `scale(1.04) translateX(${sign * -1}px)`, offset: 0.68 },
					{ transform: "scale(1) translateX(0)" },
				],
				{
					duration: 340,
					easing: "cubic-bezier(0.22, 1.15, 0.36, 1)",
				},
			),
		);
		const springTiming: KeyframeAnimationOptions = {
			duration: 360,
			easing: "cubic-bezier(0.22, 1.24, 0.36, 1)",
		};
		if (enter) {
			trackSkipAnimation(
				enter,
				enter.animate(
					[
						{ transform: "translateX(-6px) scale(0.18)", opacity: 0 },
						{ transform: "translateX(6px) scale(1)", opacity: 1 },
					],
					springTiming,
				),
			);
		}
		if (back) {
			trackSkipAnimation(
				back,
				back.animate(
					[
						{ transform: "translateX(6px) scale(1)", opacity: 1 },
						{ transform: "translateX(19px) scale(1)", opacity: 1 },
					],
					springTiming,
				),
			);
		}
		if (front) {
			trackSkipAnimation(
				front,
				front.animate(
					[
						{ transform: "translateX(19px) scale(1)", opacity: 1 },
						{ transform: "translateX(27px) scale(0.18)", opacity: 0 },
					],
					{
						duration: 280,
						easing: "cubic-bezier(0.25, 0.1, 0.25, 1)",
					},
				),
			);
		}
	};

	const triggerPlayPop = () => {
		if (!prefs.motion || reducedMotion.matches) return;
		playPopAnimation?.cancel();
		const animation = el.btnPlay.animate(
			[
				{ transform: "scale(1)" },
				{ transform: "scale(0.87)", offset: 0.3 },
				{ transform: "scale(1.05)", offset: 0.72 },
				{ transform: "scale(1)" },
			],
			{
				duration: 320,
				easing: "cubic-bezier(0.22, 1.22, 0.36, 1)",
			},
		);
		playPopAnimation = animation;
		animation.addEventListener(
			"finish",
			() => {
				if (playPopAnimation === animation) playPopAnimation = undefined;
			},
			{ once: true },
		);
	};

	cleanups.push(() => {
		playPopAnimation?.cancel();
		playPopAnimation = undefined;
		for (const animation of liveControlAnimations) animation.cancel();
		liveControlAnimations.clear();
	});

	bindClick(el.btnPlay, () => {
		triggerPlayPop();
		mgr.togglePlay();
	});
	bindClick(el.btnPrev, () => {
		triggerSkipRelay(el.btnPrev, "prev");
		mgr.playPrev();
	});
	bindClick(el.btnNext, () => {
		triggerSkipRelay(el.btnNext, "next");
		mgr.playNext();
	});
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
				if (target?.closest("#am-visuals-popover")) return;
				if (target?.tagName === "BUTTON" || target?.tagName === "A") return;
				event.preventDefault();
				triggerPlayPop();
				mgr.togglePlay();
				break;
			}
			case "ArrowLeft": {
				if (event.repeat || onSlider) return;
				if (target?.closest('#am-visuals-popover, [role="dialog"]')) return;
				event.preventDefault();
				triggerSkipRelay(el.btnPrev, "prev");
				mgr.playPrev();
				break;
			}
			case "ArrowRight": {
				if (event.repeat || onSlider) return;
				if (target?.closest('#am-visuals-popover, [role="dialog"]')) return;
				event.preventDefault();
				triggerSkipRelay(el.btnNext, "next");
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
			const { duration } = mgr.getState();
			if (duration <= 0) {
				refreshLyricTime();
				return;
			}
			const time = ratio * duration;
			syncProgress(ratio * 100, time, duration);
			if (player?.getIsPlaying()) player.pause();
			positionLyrics(time, false);
			refreshLyricTime();
		},
		cleanups,
		{
			start: refreshLyricTime,
			update: (ratio) => {
				const { duration } = mgr.getState();
				if (duration <= 0) return;
				const time = ratio * duration;
				lyricPreviewTime = time;
				syncProgress(ratio * 100, time, duration);
				positionLyrics(time, false);
			},
			cancel: () => {
				lyricPreviewTime = undefined;
				const { progress, currentTime, duration } = mgr.getState();
				syncProgress(progress, currentTime, duration);
				positionLyrics(currentTime, false);
				refreshLyricTime();
			},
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
	if (
		targetIndex !== null &&
		targetIndex >= 0 &&
		(!initialState.initialized || initialState.currentIndex !== targetIndex)
	) {
		mgr.loadTrack(targetIndex, Boolean(initialState.isPlaying));
	}
	if (mgr.getState().initialized) {
		syncAll();
	} else if (targetIndex === null || targetIndex < 0) {
		void mgr.init();
	}
	const motion = bindMusicMotion({
		root,
		deck,
		manager: mgr,
		reducedMotion,
		enabled: prefs.motion,
		onEnergy: background
			? (bass, flow, brightness) =>
					background.setAudioEnergy?.(bass, flow, brightness)
			: undefined,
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
	const panels = bindPanels(root, prefs, cleanups, (tab) => {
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
