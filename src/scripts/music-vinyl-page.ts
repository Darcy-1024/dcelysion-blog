import { assignMedia } from "@/utils/media-client";
import { registerPageFeature } from "@/utils/page-lifecycle";

interface MusicTrack {
	name: string;
	artist: string;
	url: string;
	pic?: string;
	lrc?: string;
}

interface LyricLine {
	time: number;
	text: string;
}

interface MusicManagerState {
	playlist: MusicTrack[];
	currentIndex: number;
	track: MusicTrack | null;
	isPlaying: boolean;
	isBuffering: boolean;
	playMode: number;
	volume: number;
	isMuted: boolean;
	currentTime: number;
	duration: number;
	progress: number;
	currentTimeStr: string;
	durationStr: string;
	lyrics: LyricLine[];
	currentLrcIndex: number;
	initialized: boolean;
	error: string | null;
}

interface MusicManagerApi {
	init: () => Promise<void>;
	getState: () => MusicManagerState;
	togglePlay: () => void;
	playNext: () => void;
	playPrev: () => void;
	cyclePlayMode: () => void;
	setVolume: (val: number) => void;
	toggleMute: () => void;
	seek: (percent: number) => void;
	seekToTime: (time: number) => void;
	playTrackByIndex: (index: number) => void;
}

type VinylWindow = Window & {
	__fireflyMusic?: MusicManagerApi;
};

interface VinylI18n {
	nowPlaying: string;
	paused: string;
	ready: string;
	buffering: string;
	instrumental: string;
	modeList: string;
	modeOne: string;
	modeRandom: string;
	play: string;
	pause: string;
	noCover: string;
	noSongs: string;
	error: string;
}

function isInstrumentalOnly(lyrics: LyricLine[]): boolean {
	if (!lyrics || lyrics.length === 0) return true;
	if (lyrics.length === 1 && /纯音乐|instrumental/i.test(lyrics[0].text)) {
		return true;
	}
	return false;
}

function bindSlider(
	slider: HTMLElement,
	wrap: HTMLElement | null,
	read: () => number,
	write: (ratio: number) => void,
	cleanups: Array<() => void>,
): void {
	let pointerId: number | null = null;
	const setScrubbing = (active: boolean) => {
		slider.dataset.dragging = active ? "true" : "false";
		if (wrap) wrap.dataset.scrubbing = active ? "true" : "false";
	};
	const update = (event: PointerEvent) => {
		const { left, width } = slider.getBoundingClientRect();
		if (width > 0) {
			write(Math.max(0, Math.min(1, (event.clientX - left) / width)));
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
	const tabButtons = Array.from(
		root.querySelectorAll<HTMLButtonElement>("[data-am-tab]"),
	);
	const tabPanels = Array.from(
		root.querySelectorAll<HTMLElement>("[data-am-panel]"),
	);
	const coverImg = root.querySelector<HTMLImageElement>("[data-vinyl-cover]");
	const titleEl = root.querySelector<HTMLElement>("[data-vinyl-title]");
	const artistEl = root.querySelector<HTMLElement>("[data-vinyl-artist]");
	const lyricsBox = root.querySelector<HTMLElement>("[data-vinyl-lyrics]");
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
		artworkFrame?.classList.add("is-switching");
		metaRow?.classList.add("is-switching");
		ambient?.classList.add("is-switching");
		ambientSecondary?.classList.add("is-switching");
		switchTimer = window.setTimeout(() => {
			artworkFrame?.classList.remove("is-switching");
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
			if (isBuffering) statusText.textContent = labels.buffering;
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

	function syncProgress(pct: number, currentStr: string, durationStr: string) {
		const clamped = Math.max(0, Math.min(100, pct));
		el.progressFill.style.width = `${clamped}%`;
		el.progressTrack.setAttribute("aria-valuenow", String(Math.round(clamped)));
		if (currentTimeEl) currentTimeEl.textContent = currentStr;
		if (durationEl) durationEl.textContent = durationStr;
	}

	function syncLyricHighlight(index: number) {
		if (lyricsBox?.dataset.hasLines !== "true") return;
		const lines = lyricsBox.querySelectorAll<HTMLElement>(".am-lyric-line");
		lines.forEach((line, i) => {
			line.dataset.active = i === index ? "true" : "false";
			line.dataset.near =
				index >= 0 && Math.abs(i - index) === 1 ? "true" : "false";
		});
		const activeEl = lyricsBox.querySelector<HTMLElement>(
			`.am-lyric-line[data-index="${index}"]`,
		);
		if (activeEl) {
			activeEl.scrollIntoView({ block: "center", behavior: "smooth" });
		}
	}

	function syncLyrics(lyrics: LyricLine[], activeIndex: number) {
		if (!lyricsBox) return;
		lyricsBox.innerHTML = "";
		if (isInstrumentalOnly(lyrics)) {
			lyricsBox.dataset.hasLines = "false";
			const note = document.createElement("div");
			note.className = "am-instrumental-empty";
			const dot = document.createElement("span");
			dot.className = "text-2xl text-(--primary)";
			dot.setAttribute("aria-hidden", "true");
			dot.textContent = "♪";
			const text = document.createElement("span");
			text.textContent = labels.instrumental;
			note.append(dot, text);
			lyricsBox.appendChild(note);
			return;
		}
		lyricsBox.dataset.hasLines = "true";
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
			lyricsBox.appendChild(btn);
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
			el.coverImg.src = "";
			el.coverImg.alt = labels.noCover;
			el.coverImg.classList.add("opacity-0");
			applyAmbientBg("");
		}

		syncQueueActive();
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
			syncProgress(s.progress, s.currentTimeStr, s.durationStr);
		} else {
			syncProgress(0, "00:00", "--:--");
		}
		syncLyrics(s.lyrics, s.currentLrcIndex);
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
		syncProgress(0, "00:00", "--:--");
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
		const d = (
			e as CustomEvent<{
				progress: number;
				currentTimeStr: string;
				durationStr: string;
			}>
		).detail;
		syncProgress(d.progress, d.currentTimeStr, d.durationStr);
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
		const d = (e as CustomEvent<{ lyrics: LyricLine[] }>).detail;
		syncLyrics(d.lyrics, -1);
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
		if (el.coverImg.currentSrc) {
			applyAmbientBg(`url("${el.coverImg.currentSrc}")`);
		}
	};
	el.coverImg.addEventListener("load", onCoverLoad);
	cleanups.push(() => el.coverImg.removeEventListener("load", onCoverLoad));

	const bindClick = (target: HTMLElement, fn: () => void) => {
		target.addEventListener("click", fn);
		cleanups.push(() => target.removeEventListener("click", fn));
	};

	const setActiveTab = (tabName: string) => {
		el.deck.dataset.activeTab = tabName;
		for (const btn of tabButtons) {
			btn.setAttribute(
				"aria-selected",
				btn.dataset.amTab === tabName ? "true" : "false",
			);
		}
		for (const panel of tabPanels) {
			panel.classList.toggle("hidden", panel.dataset.amPanel !== tabName);
		}
	};
	for (const btn of tabButtons) {
		const target = btn.dataset.amTab;
		if (target) {
			bindClick(btn, () => setActiveTab(target));
		}
	}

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
		const thumb = row.querySelector<HTMLImageElement>("img[data-src]");
		if (thumb?.dataset.src) {
			assignMedia(thumb, thumb.dataset.src);
		}
	}

	bindSlider(
		el.progressTrack,
		progressWrap,
		() => mgr.getState().progress / 100,
		(ratio) => mgr.seek(ratio),
		cleanups,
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

	if (mgr.getState().initialized) {
		syncAll();
	} else {
		void mgr.init().then(syncAll);
	}
}

function mountVinylPage(): (() => void) | undefined {
	const root = document.querySelector<HTMLElement>("[data-vinyl-page]");
	if (!root) return undefined;

	const rawI18n = root.dataset.i18n;
	if (!rawI18n) return undefined;
	const labels: VinylI18n = JSON.parse(rawI18n);

	const cleanups: Array<() => void> = [];
	const win = window as VinylWindow;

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
