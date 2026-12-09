import { assignMedia } from "../utils/media-client";
import { ensureMusicManager } from "./music-manager.js";

(() => {
	const MOBILE_MQ = "(max-width: 767px)";

	function mountMobileMusicBar() {
		const root = document.getElementById("mobile-music-root");
		if (!root) return;

		const prev = window.__fireflyMobileMusic;
		if (prev && prev.root === root && document.contains(root)) return;

		const mgr = ensureMusicManager();
		if (!mgr) return;

		const bar = document.getElementById("mobile-music-bar");
		const barMain = bar?.querySelector(".mobile-music-bar-main");
		const cover = bar?.querySelector(".mobile-music-cover");
		const titleEl = bar?.querySelector(".mobile-music-title");
		const artistEl = bar?.querySelector(".mobile-music-artist");
		const progressFill = bar?.querySelector(".mobile-music-progress-fill");
		const btnPlay = bar?.querySelector(".mobile-music-play");
		const iconPlay = bar?.querySelector(".mobile-music-icon-play");
		const iconPause = bar?.querySelector(".mobile-music-icon-pause");
		const iconBuffering = bar?.querySelector(".mobile-music-icon-buffering");
		const btnNext = bar?.querySelector(".mobile-music-next");
		const btnDismiss = bar?.querySelector(".mobile-music-dismiss");

		const sheet = document.getElementById("mobile-music-sheet");
		const backdrop = sheet?.querySelector(".mobile-music-sheet-backdrop");
		const panel = sheet?.querySelector(".mobile-music-sheet-panel");
		const sheetHeader = sheet?.querySelector(".mobile-music-sheet-header");
		const btnCloseSheet = sheet?.querySelector(".mobile-music-sheet-close");

		if (
			!bar ||
			!barMain ||
			!cover ||
			!titleEl ||
			!artistEl ||
			!progressFill ||
			!btnPlay ||
			!iconPlay ||
			!iconPause ||
			!iconBuffering ||
			!btnNext ||
			!btnDismiss ||
			!sheet ||
			!backdrop ||
			!panel ||
			!sheetHeader ||
			!btnCloseSheet
		) {
			return;
		}

		const cfgCarrier = document.getElementById("firefly-music-view-config");
		let i18n = {
			play: "Play",
			pause: "Pause",
			noPlaying: "",
			noCover: "",
			music: "Music",
		};
		try {
			if (cfgCarrier?.dataset.config) {
				const parsed = JSON.parse(cfgCarrier.dataset.config);
				if (parsed?.i18n) i18n = { ...i18n, ...parsed.i18n };
			}
		} catch {
			// Fallback to default aria labels.
		}

		const mq = window.matchMedia(MOBILE_MQ);
		const isMobileViewport = () => mq.matches;

		let armed = false;
		let sheetOpen = false;
		let isPlaying = false;
		let isBuffering = false;
		let wasPlaying = false;
		let hasTrack = false;
		let barVisible = false;

		function syncNavSwitchExpanded() {
			if (!isMobileViewport()) return;
			const navBtn = document.getElementById("music-player-switch");
			if (navBtn) {
				navBtn.setAttribute("aria-expanded", String(sheetOpen));
			}
		}

		function syncBarVisibility() {
			const shouldShow =
				isMobileViewport() &&
				armed &&
				!sheetOpen &&
				(hasTrack || isPlaying || isBuffering);

			if (barVisible !== shouldShow) {
				barVisible = shouldShow;
				bar.classList.toggle("is-visible", shouldShow);
				bar.inert = !shouldShow;
				bar.setAttribute("aria-hidden", String(!shouldShow));
				document.body.classList.toggle("mobile-music-bar-visible", shouldShow);
			}

			if (shouldShow) {
				requestAnimationFrame(() => {
					if (!barVisible) return;
					const height = bar.offsetHeight;
					if (height > 0) {
						document.body.style.setProperty(
							"--mobile-music-bar-height",
							`${height}px`,
						);
					}
				});
			} else {
				document.body.style.removeProperty("--mobile-music-bar-height");
			}
		}

		function syncPlaybackVisuals() {
			const isActive = isPlaying || isBuffering;
			btnPlay.dataset.active = isActive ? "true" : "false";
			btnPlay.dataset.buffering = isBuffering ? "true" : "false";

			if (isBuffering) {
				iconBuffering.classList.remove("hidden");
				iconPlay.classList.add("hidden");
				iconPause.classList.add("hidden");
				btnPlay.setAttribute("aria-busy", "true");
			} else {
				iconBuffering.classList.add("hidden");
				btnPlay.removeAttribute("aria-busy");
				iconPlay.classList.toggle("hidden", isPlaying);
				iconPause.classList.toggle("hidden", !isPlaying);
			}

			const isAudiblyPlaying = isPlaying && !isBuffering;
			cover.style.animationPlayState = isAudiblyPlaying ? "running" : "paused";

			const label = isPlaying ? i18n.pause : i18n.play;
			btnPlay.setAttribute("aria-label", label);
			btnPlay.title = label;
		}

		function updateTrack(track) {
			if (!track) return;
			hasTrack = true;
			titleEl.textContent = track.name || i18n.music;
			artistEl.textContent = track.artist || i18n.noPlaying;

			if (track.pic) {
				cover.classList.add("opacity-0");
				assignMedia(cover, track.pic);
				cover.alt = `${track.name} - ${track.artist}`;
			} else {
				cover.src = "";
				cover.classList.add("opacity-0");
				cover.alt = i18n.noCover;
			}

			cover.classList.remove("animate-spin-slow");
			void cover.offsetWidth;
			cover.classList.add("animate-spin-slow");
			cover.style.animationPlayState =
				isPlaying && !isBuffering ? "running" : "paused";

			progressFill.style.width = "0%";
			syncBarVisibility();
		}

		function updateProgress(progress) {
			const pct = Number.isFinite(progress)
				? Math.max(0, Math.min(100, progress))
				: 0;
			progressFill.style.width = `${pct}%`;
		}

		function openSheet() {
			if (!isMobileViewport()) return;
			const state = mgr.getState();
			if (!state.initialized) {
				mgr.init();
			}
			sheetOpen = true;
			sheet.classList.add("is-open");
			sheet.inert = false;
			sheet.setAttribute("aria-hidden", "false");
			document.body.classList.add("mobile-music-sheet-open");
			panel.style.transform = "";
			syncNavSwitchExpanded();
			syncBarVisibility();
		}

		function closeSheet() {
			if (!sheetOpen) return;
			sheetOpen = false;
			sheet.classList.remove("is-open");
			sheet.inert = true;
			sheet.setAttribute("aria-hidden", "true");
			document.body.classList.remove("mobile-music-sheet-open");
			panel.style.transform = "";
			syncNavSwitchExpanded();
			syncBarVisibility();
		}

		function toggleSheet() {
			if (sheetOpen) closeSheet();
			else openSheet();
		}

		// ── Mini bar interactions ───────────────────────────────
		barMain.addEventListener("click", () => {
			openSheet();
		});

		btnPlay.addEventListener("click", (event) => {
			event.stopPropagation();
			mgr.togglePlay();
		});

		btnNext.addEventListener("click", (event) => {
			event.stopPropagation();
			mgr.playNext();
		});

		btnDismiss.addEventListener("click", (event) => {
			event.stopPropagation();
			armed = false;
			syncBarVisibility();
			btnDismiss.blur();
		});

		cover.addEventListener("load", () => {
			cover.classList.remove("opacity-0");
		});
		cover.addEventListener("error", () => {
			cover.classList.add("opacity-0");
		});

		// ── Bottom sheet interactions & swipe down to close ─────
		backdrop.addEventListener("click", closeSheet);
		btnCloseSheet.addEventListener("click", closeSheet);

		let dragStartY = 0;
		let dragOffsetY = 0;
		let isDragging = false;

		sheetHeader.addEventListener(
			"touchstart",
			(event) => {
				if (!sheetOpen || event.touches.length !== 1) return;
				dragStartY = event.touches[0].clientY;
				dragOffsetY = 0;
				isDragging = true;
				panel.classList.add("is-dragging");
			},
			{ passive: true },
		);

		sheetHeader.addEventListener(
			"touchmove",
			(event) => {
				if (!isDragging || event.touches.length !== 1) return;
				const delta = event.touches[0].clientY - dragStartY;
				if (delta > 0) {
					dragOffsetY = delta;
					panel.style.transform = `translate3d(0, ${delta}px, 0)`;
					event.preventDefault();
				}
			},
			{ passive: false },
		);

		function finishDrag() {
			if (!isDragging) return;
			isDragging = false;
			panel.classList.remove("is-dragging");
			if (dragOffsetY > 64) {
				closeSheet();
			} else {
				panel.style.transform = "";
			}
			dragOffsetY = 0;
		}

		sheetHeader.addEventListener("touchend", finishDrag, { passive: true });
		sheetHeader.addEventListener("touchcancel", finishDrag, { passive: true });

		document.addEventListener("keydown", (event) => {
			if (event.key === "Escape" && sheetOpen) {
				event.preventDefault();
				closeSheet();
			}
		});

		// ── MusicManager events ─────────────────────────────────
		window.addEventListener("fm:init", (event) => {
			const detail = event.detail || {};
			if (detail.track) updateTrack(detail.track);
			syncBarVisibility();
		});

		window.addEventListener("fm:track", (event) => {
			const detail = event.detail || {};
			if (detail.track) updateTrack(detail.track);
		});

		window.addEventListener("fm:play-state", (event) => {
			const nextPlaying = Boolean(event.detail?.isPlaying);
			// Restore mini bar when transitioning from paused to playing.
			if (nextPlaying && !wasPlaying) {
				armed = true;
			}
			isPlaying = nextPlaying;
			wasPlaying = nextPlaying;
			syncPlaybackVisuals();
			syncBarVisibility();
		});

		window.addEventListener("fm:buffering", (event) => {
			isBuffering = Boolean(event.detail?.isBuffering);
			if (isBuffering) armed = true;
			syncPlaybackVisuals();
			syncBarVisibility();
		});

		window.addEventListener("fm:time", (event) => {
			if (event.detail && typeof event.detail.progress === "number") {
				updateProgress(event.detail.progress);
			}
		});

		// ── Viewport changes ────────────────────────────────────
		function handleViewportChange() {
			if (!isMobileViewport() && sheetOpen) {
				closeSheet();
			}
			syncBarVisibility();
		}
		if (mq.addEventListener) {
			mq.addEventListener("change", handleViewportChange);
		} else {
			window.addEventListener("resize", handleViewportChange, {
				passive: true,
			});
		}

		// ── Initial sync from manager state ─────────────────────
		const state = mgr.getState();
		if (state.initialized) {
			if (state.track) updateTrack(state.track);
			isPlaying = Boolean(state.isPlaying);
			wasPlaying = isPlaying;
			isBuffering = Boolean(state.isBuffering);
			if (isPlaying || isBuffering) armed = true;
			updateProgress(state.progress);
			syncPlaybackVisuals();
			syncBarVisibility();
		} else {
			syncPlaybackVisuals();
		}

		window.__fireflyMobileMusic = {
			root,
			openSheet,
			closeSheet,
			toggleSheet,
			isMobileViewport,
		};
	}

	mountMobileMusicBar();
})();
