import { assignMedia } from "@/utils/media-client";
import { formatTime } from "@/utils/media-text";
import { registerPageFeature } from "@/utils/page-lifecycle";

type MusicManagerApi = NonNullable<Window["__fireflyMusic"]>;
type MusicManagerState = ReturnType<MusicManagerApi["getState"]>;
type MusicTrack = MusicManagerState["playlist"][number];
type LyricLine = MusicManagerState["lyrics"][number];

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
	noLyrics: string;
	loadingLyrics: string;
	failedLyrics: string;
	error: string;
}

function isInstrumentalOnly(lyrics: LyricLine[]): boolean {
	return !lyrics?.some(
		({ text }) =>
			text.trim() && !/^(?:纯音乐.*|instrumental)$/i.test(text.trim()),
	);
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
	const tab = deck.dataset.activeTab;
	if (tab !== "queue" && tab !== "lyrics") return;
	const panel = deck.querySelector<HTMLElement>(`[data-am-panel="${tab}"]`);
	const item = panel?.querySelector<HTMLElement>(
		tab === "queue" ? '[aria-current="true"]' : '[data-active="true"]',
	);
	if (!panel || !item) return;
	const top = item.offsetTop - (panel.clientHeight - item.offsetHeight) / 2;
	panel.scrollTo({
		top,
		behavior:
			smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches
				? "smooth"
				: "instant",
	});
}

function bindPanels(root: HTMLElement, cleanups: Array<() => void>) {
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const side = root.querySelector<HTMLElement>("[data-am-side]");
	const close = root.querySelector<HTMLButtonElement>("[data-am-close]");
	if (!deck || !side || !close) return;
	const buttons = root.querySelectorAll<HTMLButtonElement>("[data-am-tab]");
	const panels = side.querySelectorAll<HTMLElement>("[data-am-panel]");
	const key = "music-vinyl-panel";
	const controller = new AbortController();
	const { signal } = controller;
	cleanups.push(() => controller.abort());

	let queueLoaded = false;
	const display = (tab: string, remember = true) => {
		// A translated, inert panel can still intersect the native lazy-load margin.
		if (tab === "queue" && !queueLoaded) {
			queueLoaded = true;
			for (const thumb of side.querySelectorAll<HTMLImageElement>(
				"img[data-src]",
			)) {
				if (thumb.dataset.src) assignMedia(thumb, thumb.dataset.src);
			}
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
		if (remember) {
			try {
				localStorage.setItem(key, tab);
			} catch {
				// The controls also work with storage disabled.
			}
		}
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

function attachVinylController(
	root: HTMLElement,
	labels: VinylI18n,
	mgr: MusicManagerApi,
	cleanups: Array<() => void>,
): void {
	const deck = root.querySelector<HTMLElement>("[data-vinyl-deck]");
	const ambient = root.querySelector<HTMLElement>("[data-vinyl-ambient]");
	const ambientSecondary = root.querySelector<HTMLElement>(
		"[data-vinyl-ambient-secondary]",
	);
	const coverGlow = root.querySelector<HTMLElement>("[data-vinyl-cover-glow]");
	const artworkFrame = root.querySelector<HTMLElement>(
		"[data-vinyl-artwork-frame]",
	);
	const metaRow = root.querySelector<HTMLElement>("[data-vinyl-meta-row]");
	const statusText = root.querySelector<HTMLElement>("[data-vinyl-status]");
	const flacBadge = root.querySelector<HTMLElement>("[data-vinyl-flac-badge]");
	const trackIndexEl = root.querySelector<HTMLElement>(
		"[data-vinyl-track-index]",
	);
	const coverImg = root.querySelector<HTMLImageElement>("[data-vinyl-cover]");
	const titleEl = root.querySelector<HTMLElement>("[data-vinyl-title]");
	const artistEl = root.querySelector<HTMLElement>("[data-vinyl-artist]");
	const lyricsBox = root.querySelector<HTMLElement>("[data-vinyl-lyrics]");
	const lyricLines = root.querySelector<HTMLElement>("[data-am-lines]");
	const message = root.querySelector<HTMLElement>("[data-am-lyrics-message]");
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
	const queueRows = Array.from(
		root.querySelectorAll<HTMLButtonElement>("[data-vinyl-track-row]"),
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
	let hasEverPlayed = false;
	let switchTimer: number | null = null;

	cleanups.push(() => {
		if (switchTimer !== null) {
			window.clearTimeout(switchTimer);
			switchTimer = null;
		}
	});

	const pad2 = (n: number) => String(n).padStart(2, "0");

	function applyAmbientBg(bgUrl: string) {
		if (ambient) ambient.style.backgroundImage = bgUrl;
		if (ambientSecondary) ambientSecondary.style.backgroundImage = bgUrl;
		if (coverGlow) coverGlow.style.backgroundImage = bgUrl;
	}

	function triggerTrackCrossfade() {
		if (switchTimer !== null) window.clearTimeout(switchTimer);
		if (artworkFrame && el.coverImg.currentSrc) {
			artworkFrame.style.setProperty(
				"--old-cover",
				`url("${el.coverImg.currentSrc}")`,
			);
			artworkFrame.classList.add("is-switching");
		}
		metaRow?.classList.add("is-switching");
		ambient?.classList.add("is-switching");
		ambientSecondary?.classList.add("is-switching");
		switchTimer = window.setTimeout(() => {
			metaRow?.classList.remove("is-switching");
			ambient?.classList.remove("is-switching");
			ambientSecondary?.classList.remove("is-switching");
			switchTimer = null;
		}, 140);
	}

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

	function syncPlaybackState() {
		const audible = isPlaying && !isBuffering;
		if (isPlaying) hasEverPlayed = true;
		el.deck.dataset.playing = audible ? "true" : "false";
		el.deck.dataset.buffering = isBuffering ? "true" : "false";

		if (statusText) {
			const error = mgr.getState().error;
			if (error) statusText.textContent = error;
			else if (isBuffering) statusText.textContent = labels.buffering;
			else if (isPlaying) statusText.textContent = labels.nowPlaying;
			else
				statusText.textContent = hasEverPlayed ? labels.paused : labels.ready;
		}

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

	let highlighted = -1;
	function syncLyricHighlight(index: number) {
		if (!lyricLines || lyricsBox?.dataset.hasLines !== "true") return;
		// Only the old and new three-line neighborhoods can change.
		for (const center of [highlighted, index]) {
			if (center < 0) continue;
			for (let i = center - 1; i <= center + 1; i++) {
				const line = lyricLines.children[i] as HTMLElement | undefined;
				if (!line) continue;
				line.dataset.active = String(i === index);
				line.dataset.near = String(index >= 0 && Math.abs(i - index) === 1);
			}
		}
		highlighted = index;
		if (el.deck.dataset.activeTab === "lyrics") revealCurrent(el.deck, true);
	}

	function syncLyrics(
		lyrics: LyricLine[],
		activeIndex: number,
		status?: string,
	) {
		if (!lyricsBox || !lyricLines || !message) return;
		highlighted = activeIndex;
		lyricLines.replaceChildren();
		lyricsBox.scrollTop = 0;
		const available = !isInstrumentalOnly(lyrics);
		lyricsBox.dataset.hasLines = String(available);
		if (!available) {
			if (status === "loading") message.textContent = labels.loadingLyrics;
			else if (status === "failed") message.textContent = labels.failedLyrics;
			else
				message.textContent = lyrics.some((line) => line.text.trim())
					? labels.instrumental
					: labels.noLyrics;
			return;
		}
		for (let i = 0; i < lyrics.length; i++) {
			const line = lyrics[i];
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "am-lyric-line";
			btn.textContent = line.text;
			btn.dataset.index = String(i);
			btn.dataset.active = i === activeIndex ? "true" : "false";
			btn.dataset.near =
				activeIndex >= 0 && Math.abs(i - activeIndex) === 1 ? "true" : "false";
			btn.addEventListener("click", () => mgr.seekToTime(line.time));
			lyricLines.appendChild(btn);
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

		if (animate && changed) {
			triggerTrackCrossfade();
		}

		el.titleEl.textContent = track.name;
		el.artistEl.textContent = track.artist.trim();
		if (flacBadge) {
			flacBadge.classList.toggle(
				"hidden",
				!/\.flac(?:\?|#|$)/i.test(track.url),
			);
		}

		if (track.pic) {
			assignMedia(el.coverImg, track.pic);
			el.coverImg.alt = `${track.name} - ${track.artist.trim()}`;
			el.coverImg.classList.remove("opacity-0");
			applyAmbientBg(`url("${el.coverImg.currentSrc || track.pic}")`);
		} else {
			artworkFrame?.classList.remove("is-switching");
			el.coverImg.src = "";
			el.coverImg.alt = labels.noCover;
			el.coverImg.classList.add("opacity-0");
			applyAmbientBg("");
		}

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
		syncLyrics(s.lyrics, s.currentLrcIndex, s.lyricsStatus);
		if (el.deck.dataset.activeTab === "lyrics" && s.lyricsStatus === "idle")
			void mgr.requestLyrics();
		if (el.deck.dataset.activeTab === "lyrics") revealCurrent(el.deck);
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
		syncTrack(detail.index, detail.track, total, true);
		if (el.deck.dataset.activeTab === "lyrics") void mgr.requestLyrics();
		syncProgress(0, 0, 0);
	});
	onWindowEvent("fm:play-state", (e: Event) => {
		isPlaying = Boolean(
			(e as CustomEvent<{ isPlaying: boolean }>).detail.isPlaying,
		);
		syncPlaybackState();
	});
	onWindowEvent("fm:buffering", (e: Event) => {
		isBuffering = Boolean(
			(e as CustomEvent<{ isBuffering: boolean }>).detail.isBuffering,
		);
		syncPlaybackState();
	});
	onWindowEvent("fm:time", (e: Event) => {
		if (el.progressTrack.dataset.dragging === "true") return;
		const d = (
			e as CustomEvent<
				Pick<MusicManagerState, "progress" | "currentTime" | "duration">
			>
		).detail;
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
		const d = (e as CustomEvent<{ lyrics: LyricLine[]; status?: string }>)
			.detail;
		syncLyrics(d.lyrics, -1, d.status);
		if (el.deck.dataset.activeTab === "lyrics") revealCurrent(el.deck);
	});
	onWindowEvent("fm:lrc-index", (e: Event) => {
		const d = (e as CustomEvent<{ index: number }>).detail;
		syncLyricHighlight(d.index);
	});
	onWindowEvent("fm:error", (e: Event) => {
		const d = (e as CustomEvent<{ message?: string }>).detail;
		if (statusText) statusText.textContent = d.message || labels.error;
	});

	const onCoverLoad = () => {
		artworkFrame?.classList.remove("is-switching");
		if (el.coverImg.currentSrc) {
			applyAmbientBg(`url("${el.coverImg.currentSrc}")`);
		}
	};
	const onCoverError = () => artworkFrame?.classList.remove("is-switching");
	el.coverImg.addEventListener("error", onCoverError);
	cleanups.push(() => el.coverImg.removeEventListener("error", onCoverError));
	el.coverImg.addEventListener("load", onCoverLoad);
	cleanups.push(() => el.coverImg.removeEventListener("load", onCoverLoad));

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
			bindClick(row, () => mgr.playTrackByIndex(idx));
		}
	}

	bindSlider(
		el.progressTrack,
		progressWrap,
		() => mgr.getState().progress / 100,
		(ratio) => mgr.seek(ratio),
		cleanups,
		(ratio) => {
			const { duration } = mgr.getState();
			if (duration > 0) syncProgress(ratio * 100, ratio * duration, duration);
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

	cleanups.push(scheduleWarmUp(root, mgr));
	if (mgr.getState().initialized) {
		syncAll();
	} else {
		void mgr.init();
	}
}

function mountVinylPage(): (() => void) | undefined {
	const root = document.querySelector<HTMLElement>("[data-vinyl-page]");
	if (!root) return undefined;

	const rawI18n = root.dataset.i18n;
	if (!rawI18n) return undefined;
	const labels: VinylI18n = JSON.parse(rawI18n);

	const cleanups: Array<() => void> = [];
	bindPanels(root, cleanups);
	const win = window;

	if (win.__fireflyMusic) {
		attachVinylController(root, labels, win.__fireflyMusic, cleanups);
	} else {
		const onReady = () => {
			if (win.__fireflyMusic) {
				attachVinylController(root, labels, win.__fireflyMusic, cleanups);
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
