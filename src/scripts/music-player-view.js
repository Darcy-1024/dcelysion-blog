// biome-ignore-all lint/correctness/noInnerDeclarations: Preserve var scoping in the existing widget callbacks during extraction.
import I18nKey from "../i18n/i18nKey";
import { i18n } from "../i18n/translation";
import { assignMedia } from "../utils/media-client";
import { formatTime, lyricSingingStart } from "../utils/media-text";
import { ensureMusicManager } from "./music-manager.js";

(() => {
	var carrier = document.getElementById("firefly-music-view-config");
	if (!carrier?.dataset.config) return;
	var cfg = JSON.parse(carrier.dataset.config);

	var mgr = ensureMusicManager();
	if (!mgr) return;

	var initScheduled = false;
	function scheduleInit() {
		if (initScheduled) return;
		initScheduled = true;

		var fired = false;
		function go() {
			if (fired) return;
			fired = true;
			document.removeEventListener("pointerdown", go, true);
			document.removeEventListener("keydown", go, true);
			mgr.init();
		}
		document.addEventListener("pointerdown", go, true);
		document.addEventListener("keydown", go, true);

		function afterDomReady() {
			if (window.requestIdleCallback)
				window.requestIdleCallback(go, { timeout: 2000 });
			else setTimeout(go, 800);
		}
		// Slow images or analytics must not hold up playlist UI.
		if (document.readyState === "loading")
			document.addEventListener("DOMContentLoaded", afterDomReady, {
				once: true,
			});
		else afterDomReady();
	}

	function getWidgetPlaylist(playlist) {
		var limit = cfg.widgetTrackLimit;
		if (Number.isInteger(limit) && limit > 0 && playlist.length > limit) {
			return playlist.slice(0, limit);
		}
		return playlist;
	}

	function initWidget(widget) {
		// ── UI element refs ──────────────────────────────────────
		var ui = {
			widget: widget,
			loading: widget.querySelector(".music-loading"),
			cover: widget.querySelector(".music-cover"),
			title: widget.querySelector(".music-title"),
			artist: widget.querySelector(".music-artist"),
			progressBar: widget.querySelector(".progress-bar"),
			progressThumb: widget.querySelector(".progress-thumb"),
			progressContainer: widget.querySelector(".progress-container"),
			currentTime: widget.querySelector(".current-time"),
			totalTime: widget.querySelector(".total-time"),
			btnPlay: widget.querySelector(".btn-play"),
			iconPlay: widget.querySelector(".icon-play"),
			iconPause: widget.querySelector(".icon-pause"),
			iconBuffering: widget.querySelector(".icon-buffering"),
			btnPrev: widget.querySelector(".btn-prev"),
			btnNext: widget.querySelector(".btn-next"),
			btnRepeat: widget.querySelector(".btn-repeat"),
			iconRepeat: widget.querySelector(".icon-repeat"),
			iconRepeatOne: widget.querySelector(".icon-repeat-one"),
			iconShuffle: widget.querySelector(".icon-shuffle"),
			btnMute: widget.querySelector(".btn-mute"),
			iconVolHigh: widget.querySelector(".icon-vol-high"),
			iconVolMute: widget.querySelector(".icon-vol-mute"),
			volContainer: widget.querySelector(".vol-container"),
			volBar: widget.querySelector(".vol-bar"),
			btnLrc: widget.querySelector(".btn-lrc-toggle"),
			iconLrcOn: widget.querySelector(".icon-lrc-on"),
			iconLrcOff: widget.querySelector(".icon-lrc-off"),
			lrcDrawer: widget.querySelector(".lrc-drawer"),
			lrcContainer: widget.querySelector(".lrc-container"),
			btnDrawer: widget.querySelector(".btn-drawer-toggle"),
			playlistDrawer: widget.querySelector(".playlist-drawer"),
			playlistContainer: widget.querySelector(".playlist-container"),
			itemTemplate: document.getElementById("playlist-item-template"),
		};

		// Verify critical elements
		var _critical = [
			ui.btnPlay,
			ui.btnRepeat,
			ui.btnMute,
			ui.volContainer,
			ui.btnDrawer,
			ui.btnLrc,
			ui.lrcDrawer,
			ui.lrcContainer,
			ui.progressContainer,
			ui.btnNext,
			ui.btnPrev,
			ui.loading,
			ui.cover,
			ui.title,
			ui.artist,
			ui.playlistContainer,
			ui.itemTemplate,
		];
		if (_critical.some((el) => !el)) return;
		ui.lrcDrawer.inert = ui.lrcDrawer.style.gridTemplateRows !== "1fr";

		// ── Local state (drawers, user scrolling, virtual scroll) ──
		var ITEM_H = 42;
		var OVERSCAN = 8;
		var local = {
			isPlaying: false,
			isBuffering: false,
			isUserScrolling: false,
			isTouchScrolling: false,
			scrollTimeout: null,
			currentLrcIndex: -1,
			vs: {
				playlist: [],
				currentIndex: -1,
				renderedStart: -1,
				renderedEnd: -1,
				renderedEls: {},
				scrollRaf: 0,
				drawerOpen: false,
			},
		};
		const lyricMotionPreference = window.matchMedia(
			"(prefers-reduced-motion: reduce)",
		);

		// ── UI update functions ──────────────────────────────────
		function setLoading(bool) {
			if (bool) {
				ui.loading.classList.remove("opacity-0", "pointer-events-none");
			} else {
				ui.loading.classList.add("opacity-0", "pointer-events-none");
			}
		}

		function syncPlaybackVisuals() {
			var isPlaying = local.isPlaying;
			var isBuffering = local.isBuffering;
			var isActive = isPlaying || isBuffering;
			if (isActive) {
				ui.btnPlay.classList.add(
					"bg-(--primary)",
					"text-white",
					"hover:brightness-110",
				);
				ui.btnPlay.classList.remove(
					"bg-(--btn-regular-bg)",
					"hover:bg-(--btn-regular-bg-hover)",
					"active:bg-(--btn-regular-bg-active)",
					"text-(--primary)",
				);
			} else {
				ui.btnPlay.classList.remove(
					"bg-(--primary)",
					"text-white",
					"hover:brightness-110",
				);
				ui.btnPlay.classList.add(
					"bg-(--btn-regular-bg)",
					"hover:bg-(--btn-regular-bg-hover)",
					"active:bg-(--btn-regular-bg-active)",
					"text-(--primary)",
				);
			}

			ui.btnPlay.dataset.buffering = isBuffering ? "true" : "false";
			if (isBuffering && ui.iconBuffering) {
				ui.iconBuffering.classList.remove("hidden");
				ui.iconPlay.classList.add("hidden");
				ui.iconPause.classList.add("hidden");
				ui.btnPlay.setAttribute("aria-busy", "true");
			} else {
				if (ui.iconBuffering) ui.iconBuffering.classList.add("hidden");
				ui.btnPlay.removeAttribute("aria-busy");
				ui.iconPlay.classList.toggle("hidden", isPlaying);
				ui.iconPause.classList.toggle("hidden", !isPlaying);
			}

			var isAudiblyPlaying = isPlaying && !isBuffering;
			ui.cover.style.animationPlayState = isAudiblyPlaying
				? "running"
				: "paused";
			ui.btnPlay.setAttribute(
				"aria-label",
				isPlaying ? cfg.i18n.pause : cfg.i18n.play,
			);
			ui.btnPlay.title = isPlaying ? cfg.i18n.pause : cfg.i18n.play;

			// Toggle eq-bars / play icon in playlist
			var activeItems = ui.playlistContainer.querySelectorAll(
				'.playlist-item[aria-current="true"]',
			);
			activeItems.forEach((item) => {
				var eqBars = item.querySelector(".eq-bars");
				var playIcon = item.querySelector(".eq-play-icon");
				if (isAudiblyPlaying) {
					eqBars.classList.remove("hidden");
					eqBars.classList.add("flex");
					playIcon.classList.add("hidden");
				} else {
					eqBars.classList.add("hidden");
					eqBars.classList.remove("flex");
					playIcon.classList.remove("hidden");
				}
			});
		}

		function updatePlayStateUI(isPlaying) {
			local.isPlaying = Boolean(isPlaying);
			syncPlaybackVisuals();
		}

		function updateBufferingUI(isBuffering) {
			local.isBuffering = Boolean(isBuffering);
			syncPlaybackVisuals();
		}

		function updateModeUI(playMode) {
			var primaryColor = "text-(--primary)";
			if (playMode === 0) {
				ui.btnRepeat.className =
					"py-2 pr-2 pl-0 active:scale-95 transition-colors text-neutral-300 dark:text-neutral-600 hover:text-(--primary)";
				ui.iconRepeat.classList.remove("hidden");
				ui.iconRepeatOne.classList.add("hidden");
				ui.iconShuffle.classList.add("hidden");
			} else if (playMode === 1) {
				ui.btnRepeat.className = `py-2 pr-2 pl-0 active:scale-95 transition-colors ${primaryColor}`;
				ui.iconRepeat.classList.add("hidden");
				ui.iconRepeatOne.classList.remove("hidden");
				ui.iconShuffle.classList.add("hidden");
			} else {
				ui.btnRepeat.className = `py-2 pr-2 pl-0 active:scale-95 transition-colors ${primaryColor}`;
				ui.iconRepeat.classList.add("hidden");
				ui.iconRepeatOne.classList.add("hidden");
				ui.iconShuffle.classList.remove("hidden");
			}
		}

		function updateVolumeUI(volume, isMuted) {
			var pct = isMuted ? 0 : volume * 100;
			ui.volBar.style.width = `${pct}%`;
			ui.volContainer.setAttribute("aria-valuenow", Math.round(pct).toString());
			if (isMuted || volume === 0) {
				ui.iconVolHigh.classList.add("hidden");
				ui.iconVolMute.classList.remove("hidden");
			} else {
				ui.iconVolHigh.classList.remove("hidden");
				ui.iconVolMute.classList.add("hidden");
			}
		}

		function updateTrackUI(track) {
			if (!track) return;
			ui.title.textContent = track.name;
			ui.title.title = track.name;
			ui.artist.textContent = track.artist;
			ui.artist.title = track.artist;

			if (track.pic) {
				ui.cover.classList.add("opacity-0");
				assignMedia(ui.cover, track.preview || track.pic);
				ui.cover.alt = `${track.name} - ${track.artist}`;
			} else {
				ui.cover.src = "";
				ui.cover.classList.add("opacity-0");
				ui.cover.alt = cfg.i18n.noCover;
			}

			// Reset cover rotation
			ui.cover.classList.remove("animate-spin-slow");
			void ui.cover.offsetWidth;
			ui.cover.classList.add("animate-spin-slow");
			ui.cover.style.animationPlayState = "paused";

			// Reset progress
			ui.progressBar.style.width = "0%";
			ui.progressThumb.style.left = "0%";
			ui.progressContainer.setAttribute("aria-valuenow", "0");
			ui.currentTime.textContent = "--:--";
			ui.totalTime.textContent = "--:--";
		}

		// ── Virtual scroll helpers (absolute-position based) ──────
		var PRIMARY_COLOR =
			getComputedStyle(document.documentElement)
				.getPropertyValue("--primary")
				.trim() || "#6366f1";

		function vsApplyActiveStyle(el, isActive) {
			var overlay = el.querySelector(".item-active-overlay");
			var title = el.querySelector(".item-title");
			var eqBars = el.querySelector(".eq-bars");
			var playIcon = el.querySelector(".eq-play-icon");
			var mgrState = mgr.getState();
			var isAudiblyPlaying = mgrState.isPlaying && !mgrState.isBuffering;
			if (isActive) {
				el.classList.add("bg-neutral-100", "dark:bg-white/10");
				el.setAttribute("aria-current", "true");
				overlay.classList.remove("hidden");
				overlay.classList.add("flex");
				title.style.color = PRIMARY_COLOR;
				if (isAudiblyPlaying) {
					eqBars.classList.remove("hidden");
					eqBars.classList.add("flex");
					playIcon.classList.add("hidden");
				} else {
					eqBars.classList.add("hidden");
					eqBars.classList.remove("flex");
					playIcon.classList.remove("hidden");
				}
			} else {
				el.classList.remove("bg-neutral-100", "dark:bg-white/10");
				el.removeAttribute("aria-current");
				overlay.classList.add("hidden");
				overlay.classList.remove("flex");
				title.style.color = "";
			}
		}

		function vsCreateItemEl(idx) {
			var vs = local.vs;
			var track = vs.playlist[idx];
			var clone = ui.itemTemplate.content.cloneNode(true);
			var itemEl = clone.querySelector(".playlist-item");
			var img = clone.querySelector(".item-cover");
			var title = clone.querySelector(".item-title");
			var artist = clone.querySelector(".item-artist");

			assignMedia(img, track.preview || track.pic || "");
			img.alt = `${track.name} - ${track.artist}`;
			title.textContent = track.name;
			artist.textContent = track.artist;

			itemEl.dataset.index = idx;
			itemEl.setAttribute("role", "option");
			itemEl.setAttribute("aria-label", `${track.name} - ${track.artist}`);
			itemEl.onclick = () => {
				mgr.playTrackByIndex(idx, "widget");
			};

			// Absolute positioning for virtual scroll
			itemEl.style.position = "absolute";
			itemEl.style.left = "0";
			itemEl.style.right = "0";
			itemEl.style.top = `${idx * ITEM_H}px`;
			itemEl.style.height = `${ITEM_H}px`;

			if (idx === vs.currentIndex) {
				vsApplyActiveStyle(itemEl, true);
			}
			return clone;
		}

		function vsCommitRange() {
			var vs = local.vs;
			if (vs.playlist.length === 0 || !vs.drawerOpen) return;

			var container = ui.playlistContainer;
			var scrollTop = container.scrollTop;
			var viewHeight = container.clientHeight;
			var start = Math.max(0, Math.floor(scrollTop / ITEM_H) - OVERSCAN);
			var end = Math.min(
				vs.playlist.length,
				Math.ceil((scrollTop + viewHeight) / ITEM_H) + OVERSCAN,
			);

			if (start === vs.renderedStart && end === vs.renderedEnd) return;

			if (vs.renderedStart === -1) {
				// First render: batch via fragment
				var frag = document.createDocumentFragment();
				for (var i = start; i < end; i++) {
					frag.appendChild(vsCreateItemEl(i));
				}
				container.appendChild(frag);
			} else {
				// Incremental: remove out-of-range, add new items
				var oldEls = vs.renderedEls;
				for (var ri = vs.renderedStart; ri < vs.renderedEnd; ri++) {
					if (ri < start || ri >= end) {
						if (oldEls[ri]) {
							oldEls[ri].remove();
							delete oldEls[ri];
						}
					}
				}
				for (var ai = start; ai < end; ai++) {
					if (!oldEls[ai]) {
						var newEl = vsCreateItemEl(ai);
						var inserted = false;
						for (var ni = ai + 1; ni < end; ni++) {
							if (oldEls[ni]) {
								container.insertBefore(newEl, oldEls[ni]);
								inserted = true;
								break;
							}
						}
						if (!inserted) container.appendChild(newEl);
						oldEls[ai] = newEl;
					}
				}
			}

			// Rebuild reference map
			vs.renderedEls = {};
			var children = container.children;
			for (var ci = 0; ci < children.length; ci++) {
				var idx = Number.parseInt(children[ci].dataset.index, 10);
				if (!Number.isNaN(idx)) vs.renderedEls[idx] = children[ci];
			}

			vs.renderedStart = start;
			vs.renderedEnd = end;
		}

		function vsRequestUpdate() {
			var vs = local.vs;
			if (vs.scrollRaf) return;
			vs.scrollRaf = requestAnimationFrame(() => {
				vs.scrollRaf = 0;
				vsCommitRange();
			});
		}

		function vsSetContainerHeight() {
			ui.playlistContainer.style.height = `${local.vs.playlist.length * ITEM_H}px`;
		}

		function renderPlaylist(playlist, currentIndex) {
			var vs = local.vs;
			vs.playlist = playlist;
			vs.currentIndex = currentIndex;
			vs.renderedStart = -1;
			vs.renderedEnd = -1;
			vs.renderedEls = {};
			vs.drawerOpen = ui.playlistDrawer.style.gridTemplateRows === "1fr";
			ui.playlistContainer.innerHTML = "";
			if (vs.drawerOpen) {
				vsSetContainerHeight();
				vsCommitRange();
			}
		}

		function updatePlaylistActiveUI(currentIndex) {
			var vs = local.vs;
			var oldIndex = vs.currentIndex;
			vs.currentIndex = currentIndex;

			if (vs.renderedEls[oldIndex]) {
				vsApplyActiveStyle(vs.renderedEls[oldIndex], false);
			}

			if (currentIndex >= 0 && currentIndex < vs.playlist.length) {
				if (currentIndex < vs.renderedStart || currentIndex >= vs.renderedEnd) {
					ui.playlistContainer.scrollTop = currentIndex * ITEM_H;
					vsCommitRange();
				}
				if (vs.renderedEls[currentIndex]) {
					vsApplyActiveStyle(vs.renderedEls[currentIndex], true);
				}
			}
		}

		function renderLyricsUI(lyrics, status) {
			local.currentLrcIndex = -1;
			if (!cfg.showLyrics) return;
			ui.lrcContainer.replaceChildren();
			scrollToLyric(null, true);
			ui.lrcContainer.classList.toggle("py-24", status === "loaded");
			ui.lrcContainer.classList.toggle("justify-center", status !== "loaded");
			ui.lrcContainer.setAttribute(
				"role",
				status === "loaded" ? "listbox" : "region",
			);
			if (status !== "loaded") {
				const message = document.createElement("div");
				message.className = "text-neutral-400 text-sm";
				message.setAttribute("role", "status");
				message.textContent =
					{
						idle: cfg.i18n.loadingLyrics,
						loading: cfg.i18n.loadingLyrics,
						failed: cfg.i18n.failedLyrics,
						invalid: i18n(I18nKey.musicInvalidLyrics),
						instrumental: i18n(I18nKey.musicVinylInstrumental),
					}[status] ?? cfg.i18n.noLyrics;
				ui.lrcContainer.append(message);
				if (status === "failed") {
					const retry = document.createElement("button");
					retry.type = "button";
					retry.className = "text-sm text-(--primary) underline";
					retry.textContent = i18n(I18nKey.musicLyricsRetry);
					retry.onclick = () => void mgr.requestLyrics();
					ui.lrcContainer.append(retry);
				}
				return;
			}
			lyrics.forEach((line, index) => {
				if (line.isBG || !line.text) return;
				const lineEl = document.createElement("button");
				lineEl.type = "button";
				lineEl.className =
					"lrc-line grid max-w-full shrink-0 cursor-pointer py-1 text-sm wrap-anywhere text-neutral-400 opacity-60 scale-95 transition-[color,opacity,scale] duration-300 motion-reduce:transition-none hover:text-(--primary) after:invisible after:col-start-1 after:row-start-1 after:font-bold after:content-[attr(aria-label)]";
				// Reserve room for the bold text so wrapped lines retain their height.
				const label = document.createElement("span");
				label.className = "col-start-1 row-start-1";
				label.textContent = line.text;
				lineEl.append(label);
				lineEl.dataset.index = String(index);
				lineEl.setAttribute("role", "option");
				lineEl.setAttribute("aria-label", line.text);
				lineEl.onclick = () => {
					resetLyricScrolling();
					const alreadyHighlighted = index === local.currentLrcIndex;
					mgr.seekToTime(lyricSingingStart(line));
					if (alreadyHighlighted) scrollToLyric(lineEl);
				};
				ui.lrcContainer.appendChild(lineEl);
			});
		}

		function lyricRow(index) {
			return ui.lrcContainer.querySelector(`.lrc-line[data-index="${index}"]`);
		}

		function scrollToLyric(line, immediate = false) {
			if (ui.lrcDrawer.inert || ui.lrcDrawer.style.gridTemplateRows !== "1fr")
				return;
			const top = line
				? line.offsetTop +
					(line.offsetHeight - ui.lrcContainer.clientHeight) / 2
				: 0;
			ui.lrcContainer.scrollTo({
				top,
				behavior:
					immediate || lyricMotionPreference.matches ? "instant" : "smooth",
			});
		}

		function updateLrcHighlight(index) {
			if (!cfg.showLyrics || index === local.currentLrcIndex) return;
			const previous = lyricRow(local.currentLrcIndex);
			const line = lyricRow(index);
			previous?.classList.remove(
				"text-(--primary)",
				"font-bold",
				"opacity-100",
				"scale-100",
			);
			previous?.classList.add("text-neutral-400", "opacity-60", "scale-95");
			line?.classList.add(
				"text-(--primary)",
				"font-bold",
				"opacity-100",
				"scale-100",
			);
			line?.classList.remove("text-neutral-400", "opacity-60", "scale-95");
			local.currentLrcIndex = index;

			if (line && !local.isUserScrolling) scrollToLyric(line);
		}

		// ── Full sync from manager state (for late-mount) ────────
		function syncAll() {
			var s = mgr.getState();
			if (!s.initialized) return;

			// Loading off
			setLoading(false);

			if (s.playlist.length === 0) {
				ui.title.textContent = s.error || cfg.i18n.noSongs;
				return;
			}

			renderPlaylist(getWidgetPlaylist(s.playlist), s.currentIndex);
			if (s.track) updateTrackUI(s.track);
			if (s.error) ui.title.textContent = s.error;
			local.isPlaying = Boolean(s.isPlaying);
			local.isBuffering = Boolean(s.isBuffering);
			syncPlaybackVisuals();
			updateModeUI(s.playMode);
			updateVolumeUI(s.volume, s.isMuted);

			// Progress
			if (s.duration > 0) drawProgress(s);

			// Lyrics
			renderLyricsUI(s.lyrics, s.lyricsStatus);
			if (s.currentLrcIndex >= 0) updateLrcHighlight(s.currentLrcIndex);

			// Cover image: if already set, show it
			if (
				s.track?.pic &&
				ui.cover.src &&
				ui.cover.complete &&
				ui.cover.naturalWidth > 0
			) {
				ui.cover.classList.remove("opacity-0");
			}
			// Update cover animation state to match play & buffering state
			ui.cover.style.animationPlayState =
				s.isPlaying && !s.isBuffering ? "running" : "paused";
		}

		// ── Event listeners (fm:* from manager) ──────────────────
		var handlers = {};

		function on(name, fn) {
			handlers[name] = fn;
			window.addEventListener(name, fn);
		}

		on("fm:init", (e) => {
			var d = e.detail;
			setLoading(false);
			if (d.playlist.length > 0) {
				renderPlaylist(
					getWidgetPlaylist(d.playlist),
					mgr.getState().currentIndex,
				);
				updateModeUI(d.playMode);
				updateVolumeUI(d.volume, d.isMuted);
			} else {
				ui.title.textContent = cfg.i18n.noSongs;
			}
		});

		on("fm:track", (e) => {
			var d = e.detail;
			updateTrackUI(d.track);
			updatePlaylistActiveUI(d.index);
			if (
				ui.lrcDrawer.style.gridTemplateRows === "1fr" &&
				mgr.getState().lyricsStatus === "idle"
			)
				void mgr.requestLyrics();
		});

		on("fm:play-state", (e) => {
			updatePlayStateUI(e.detail.isPlaying);
		});

		on("fm:buffering", (e) => {
			updateBufferingUI(e.detail.isBuffering);
		});

		function drawProgress(d) {
			ui.progressBar.style.width = `${d.progress}%`;
			ui.progressThumb.style.left = `${d.progress}%`;
			ui.progressContainer.setAttribute(
				"aria-valuenow",
				Math.round(d.progress).toString(),
			);
			ui.currentTime.textContent = d.currentTimeStr;
			ui.totalTime.textContent = d.durationStr;
		}

		on("fm:time", (e) => {
			if (ui.progressContainer.dataset.dragging !== "true") {
				drawProgress(e.detail);
			}
		});

		on("fm:volume", (e) => {
			updateVolumeUI(e.detail.volume, e.detail.isMuted);
		});

		on("fm:mode", (e) => {
			updateModeUI(e.detail.playMode);
		});

		on("fm:lyrics", (e) => {
			renderLyricsUI(e.detail.lyrics, e.detail.status);
		});

		on("fm:lrc-index", (e) => {
			updateLrcHighlight(e.detail.index);
		});

		on("fm:error", (e) => {
			ui.title.textContent = e.detail.message || cfg.i18n.error;
		});

		// ── Button click delegates ───────────────────────────────
		ui.btnPlay.addEventListener("click", () => {
			mgr.togglePlay();
		});
		ui.btnNext.addEventListener("click", () => {
			mgr.playNext();
		});
		ui.btnPrev.addEventListener("click", () => {
			mgr.playPrev();
		});
		ui.btnRepeat.addEventListener("click", () => {
			mgr.cyclePlayMode();
		});
		ui.btnMute.addEventListener("click", () => {
			mgr.toggleMute();
		});

		function bindSlider(slider, read, write, preview) {
			let pointerId = null;
			const update = (event, apply) => {
				const { left, width } = slider.getBoundingClientRect();
				if (width)
					apply(Math.max(0, Math.min(1, (event.clientX - left) / width)));
			};
			const release = () => {
				pointerId = null;
				delete slider.dataset.dragging;
			};
			const cancel = (event) => {
				if (event.pointerId !== pointerId) return;
				release();
				if (preview) drawProgress(mgr.getState());
			};
			slider.addEventListener("pointerdown", (event) => {
				if (event.button !== 0 || pointerId !== null) return;
				pointerId = event.pointerId;
				slider.setPointerCapture(pointerId);
				if (preview) slider.dataset.dragging = "true";
				update(event, preview ?? write);
			});
			slider.addEventListener("pointermove", (event) => {
				if (event.pointerId === pointerId) update(event, preview ?? write);
			});
			slider.addEventListener("pointerup", (event) => {
				if (event.pointerId !== pointerId) return;
				release();
				update(event, write);
			});
			slider.addEventListener("pointercancel", cancel);
			slider.addEventListener("lostpointercapture", cancel);
			slider.addEventListener("keydown", (event) => {
				const step = {
					ArrowUp: 0.05,
					ArrowRight: 0.05,
					ArrowDown: -0.05,
					ArrowLeft: -0.05,
				}[event.key];
				if (step === undefined && event.key !== "Home" && event.key !== "End")
					return;
				event.preventDefault();
				const next =
					event.key === "Home" ? 0 : event.key === "End" ? 1 : read() + step;
				write(Math.max(0, Math.min(1, next)));
			});
		}

		bindSlider(
			ui.volContainer,
			() => {
				const state = mgr.getState();
				return state.isMuted ? 0 : state.volume;
			},
			mgr.setVolume,
		);
		bindSlider(
			ui.progressContainer,
			() => mgr.getState().progress / 100,
			(ratio) => {
				previewProgress(ratio);
				mgr.seek(ratio);
			},
			previewProgress,
		);

		function previewProgress(ratio) {
			const { duration, durationStr } = mgr.getState();
			if (duration <= 0) return;
			drawProgress({
				progress: ratio * 100,
				currentTimeStr: formatTime(ratio * duration),
				durationStr,
			});
		}

		// ── Drawer logic (local state) ───────────────────────────
		ui.btnLrc.addEventListener("click", () => {
			var isOpen = ui.lrcDrawer.style.gridTemplateRows === "1fr";
			ui.lrcDrawer.inert = isOpen;
			if (isOpen) {
				resetLyricScrolling();
				ui.lrcDrawer.style.gridTemplateRows = "0fr";
				ui.lrcDrawer.classList.remove("opacity-100");
				ui.lrcDrawer.classList.add("opacity-0");
				ui.btnLrc.classList.remove("text-(--primary)");
				ui.btnLrc.classList.add("text-neutral-400");
				ui.iconLrcOn.classList.add("hidden");
				ui.iconLrcOff.classList.remove("hidden");
			} else {
				// Close playlist if open
				ui.playlistDrawer.style.gridTemplateRows = "0fr";
				ui.playlistDrawer.classList.remove("opacity-100");
				ui.playlistDrawer.classList.add("opacity-0");
				ui.btnDrawer.classList.remove("text-(--primary)");
				ui.btnDrawer.classList.add("text-neutral-400");

				void mgr.requestLyrics();
				local.vs.drawerOpen = false;
				ui.lrcDrawer.style.gridTemplateRows = "1fr";
				ui.lrcDrawer.classList.add("opacity-100");
				ui.lrcDrawer.classList.remove("opacity-0");
				ui.btnLrc.classList.add("text-(--primary)");
				ui.btnLrc.classList.remove("text-neutral-400");
				ui.iconLrcOn.classList.remove("hidden");
				ui.iconLrcOff.classList.add("hidden");
				scrollToLyric(lyricRow(local.currentLrcIndex), true);
			}
		});

		ui.btnDrawer.addEventListener("click", () => {
			var isOpen = ui.playlistDrawer.style.gridTemplateRows === "1fr";
			if (isOpen) {
				ui.playlistDrawer.style.gridTemplateRows = "0fr";
				ui.playlistDrawer.classList.remove("opacity-100");
				ui.playlistDrawer.classList.add("opacity-0");
				ui.btnDrawer.classList.add("text-neutral-400");
				ui.btnDrawer.classList.remove("text-(--primary)");
				local.vs.drawerOpen = false;
			} else {
				// Close lyrics if open
				ui.lrcDrawer.inert = true;
				resetLyricScrolling();
				ui.lrcDrawer.style.gridTemplateRows = "0fr";
				ui.lrcDrawer.classList.remove("opacity-100");
				ui.lrcDrawer.classList.add("opacity-0");
				ui.btnLrc.classList.remove("text-(--primary)");
				ui.btnLrc.classList.add("text-neutral-400");
				ui.iconLrcOn.classList.add("hidden");
				ui.iconLrcOff.classList.remove("hidden");

				ui.playlistDrawer.style.gridTemplateRows = "1fr";
				ui.playlistDrawer.classList.add("opacity-100");
				ui.playlistDrawer.classList.remove("opacity-0");
				ui.btnDrawer.classList.remove("text-neutral-400");
				ui.btnDrawer.classList.add("text-(--primary)");
				local.vs.drawerOpen = true;

				// Render playlist after drawer transition settles
				if (local.vs.playlist.length > 0) {
					requestAnimationFrame(() => {
						vsSetContainerHeight();
						vsCommitRange();
					});
				}
			}
		});

		// ── Playlist virtual scroll listener ──────────────────────
		ui.playlistContainer.addEventListener("scroll", () => {
			vsRequestUpdate();
		});

		// ── Lyrics user scroll detection ─────────────────────────
		function resetScrollTimeout() {
			clearTimeout(local.scrollTimeout);
			local.scrollTimeout = setTimeout(() => {
				local.isUserScrolling = false;
				scrollToLyric(lyricRow(local.currentLrcIndex), true);
			}, 3000);
		}

		function resetLyricScrolling() {
			clearTimeout(local.scrollTimeout);
			local.isUserScrolling = false;
			local.isTouchScrolling = false;
		}

		function startLyricTouch() {
			local.isUserScrolling = true;
			local.isTouchScrolling = true;
			clearTimeout(local.scrollTimeout);
		}

		function endLyricTouch(event) {
			if (
				!local.isTouchScrolling ||
				Array.from(event.touches).some((touch) =>
					ui.lrcContainer.contains(touch.target),
				)
			)
				return;
			local.isTouchScrolling = false;
			resetScrollTimeout();
		}

		ui.lrcContainer.addEventListener(
			"wheel",
			() => {
				local.isUserScrolling = true;
				if (!local.isTouchScrolling) resetScrollTimeout();
			},
			{ passive: true },
		);
		ui.lrcContainer.addEventListener("touchstart", startLyricTouch, {
			passive: true,
		});
		ui.lrcContainer.addEventListener("touchmove", startLyricTouch, {
			passive: true,
		});
		ui.lrcContainer.addEventListener("touchend", endLyricTouch);
		ui.lrcContainer.addEventListener("touchcancel", endLyricTouch);

		// ── Cover image events ───────────────────────────────────
		ui.cover.addEventListener("load", () => {
			ui.cover.classList.remove("opacity-0");
		});
		ui.cover.addEventListener("error", () => {
			ui.cover.classList.add("opacity-0");
		});

		// ── Cleanup on DOM removal ───────────────────────────────
		var observer = new MutationObserver(() => {
			if (widget.isConnected) return;
			Object.keys(handlers).forEach((name) => {
				window.removeEventListener(name, handlers[name]);
			});
			observer.disconnect();
			resetLyricScrolling();
			if (local.vs.scrollRaf) cancelAnimationFrame(local.vs.scrollRaf);
		});
		observer.observe(document.body, { childList: true, subtree: true });

		// ── Init: either sync existing state or trigger init ─────
		var currentState = mgr.getState();
		if (currentState.initialized) {
			// Manager already initialized (late mount) – sync all UI
			syncAll();
		} else {
			// First widget to mount – show loading and trigger init
			setLoading(true);
			scheduleInit();
		}
		return true;
	}

	// 导航栏 widget 保留标记，Swup 新换入的侧栏 widget 由页面事件初始化。
	function initAll() {
		var widgets = document.querySelectorAll(".music-player-widget");
		for (var i = 0; i < widgets.length; i++) {
			var w = widgets[i];
			if (w.dataset.musicInit === "1") continue;
			if (initWidget(w)) w.dataset.musicInit = "1";
		}
	}

	initAll();
	document.addEventListener("astro:page-load", initAll);
	document.addEventListener("swup:content:replace", initAll);
})();
