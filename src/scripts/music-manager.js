// biome-ignore-all lint/correctness/noInnerDeclarations: Preserve var scoping in the existing player state machine during extraction.

import { trackDeskEvent } from "../utils/desk-events";
import {
	assignMedia,
	backupMedia,
	canSwitchMediaSource,
	fetchMedia,
	getMediaRetrySource,
	getMediaSource,
	managedMedia,
	markMediaPlayed,
	mediaRouter,
} from "../utils/media-client";
import {
	createSingingLyricIndex,
	formatTime,
	isInstrumentalLyrics,
	parseLRC,
} from "../utils/media-text";
import { setMusicThemeCover } from "../utils/music-theme";

const musicDataRequests = new Map();

export function loadMusicData(dataUrl) {
	let request = musicDataRequests.get(dataUrl);
	if (!request) {
		request = fetch(dataUrl, { signal: AbortSignal.timeout(15000) })
			.then(async (response) => {
				if (!response.ok) {
					throw new Error(`Music data request failed (${response.status})`);
				}
				const data = await response.json();
				if (
					!Array.isArray(data?.localPlaylist) ||
					!data.coverPalettes ||
					typeof data.coverPalettes !== "object" ||
					Array.isArray(data.coverPalettes)
				) {
					throw new Error("Invalid music data");
				}
				return data;
			})
			.catch((error) => {
				musicDataRequests.delete(dataUrl);
				throw error;
			});
		musicDataRequests.set(dataUrl, request);
	}
	return request;
}

export function ensureMusicManager() {
	// Singleton guard – only create once
	if (window.__fireflyMusic) return window.__fireflyMusic;

	var carrier = document.getElementById("firefly-music-config");
	if (!carrier?.dataset.config) return window.__fireflyMusic;
	var config = JSON.parse(carrier.dataset.config);
	const dataUrl =
		config.mode === "local" &&
		(config.localPlaylist == null || config.coverPalettes == null)
			? config.dataUrl
			: undefined;

	// ── Audio element (persistent, attached to body) ────────
	function initialVolume() {
		const fallback = config.volume ?? 0.7;
		try {
			const raw = localStorage.getItem("music-player-volume");
			const saved = raw?.trim() ? Number(raw) : fallback;
			return Number.isFinite(saved) && saved >= 0 && saved <= 1
				? saved
				: fallback;
		} catch {
			return fallback;
		}
	}

	var audio = document.createElement("audio");
	const supportsAlac = Boolean(audio.canPlayType('audio/mp4; codecs="alac"'));
	// Native playback can use cached audio responses without CORS headers.
	audio.style.display = "none";
	audio.preload = "none";
	document.body.appendChild(audio);
	audio.pause(); // 确保不自动播放

	// ── State ────────────────────────────────────────────────
	var loadVersion = 0;
	let playAfterInit = false;
	let trackIndexAfterInit;
	var widgetTrackLimit =
		Number.isInteger(config.widgetTrackLimit) && config.widgetTrackLimit > 0
			? config.widgetTrackLimit
			: 0;
	var state = {
		playlist: [],
		currentIndex: 0,
		scope: document.querySelector("[data-vinyl-page]") ? "full" : "widget",
		isPlaying: false,
		isBuffering: false,
		slowBuffering: false,
		playMode: 0, // 0: list, 1: one, 2: random
		volume: initialVolume(),
		isMuted: false,
		lyrics: [],
		lyricsStatus: "none",
		currentLrcIndex: -1,
		initialized: false,
		initializing: false,
		error: null,
		playlistFailed: false,
		playlistLoading: false,
	};

	const initialDataUrl =
		dataUrl && state.scope === "widget" && widgetTrackLimit
			? config.widgetDataUrl || dataUrl
			: dataUrl;
	let partial = initialDataUrl !== dataUrl;
	let expanding;
	let queuedTrack;
	let prefetchedFull;
	if (initialDataUrl) {
		const request = loadMusicData(initialDataUrl);
		if (!partial) prefetchedFull = request;
		void request.catch(() => {});
	}

	function setPlaylistRequest(loading, failed = state.playlistFailed) {
		state.playlistLoading = loading;
		state.playlistFailed = failed;
		emit("fm:playlist-status");
	}

	async function fetchFullPlaylist() {
		setPlaylistRequest(true);
		try {
			// Let the page observe a prefetch failure even if it mounts after it settles.
			const request = prefetchedFull ?? loadMusicData(dataUrl);
			prefetchedFull = undefined;
			const data = await request;
			setPlaylistRequest(false, false);
			return data;
		} catch (error) {
			setPlaylistRequest(false, true);
			if (state.scope === "full") emit("fm:playlist-error");
			throw error;
		}
	}

	function retryPlaylist() {
		if (state.initialized) expandPlaylist();
		else void init(true);
	}

	// Expand the existing manager in place. The first tracks have identical
	// indices in both assets, so a Swup visit need not reload the audio.
	function expandPlaylist() {
		if (!partial || expanding) return;
		expanding = fetchFullPlaylist()
			.then((data) => {
				partial = false;
				config.localPlaylist = state.playlist = data.localPlaylist;
				config.coverPalettes = data.coverPalettes;
				emit("fm:init", {
					playlist: state.playlist,
					playMode: state.playMode,
					volume: state.volume,
					isMuted: state.isMuted,
				});
				const pending = queuedTrack;
				if (pending) loadTrack(pending.index, pending.autoPlay);
			})
			.catch(() => {}) // The failed request is exposed separately from playback.
			.finally(() => {
				expanding = undefined;
			});
	}

	function setScope(scope) {
		if (scope === "widget" || scope === "full") {
			state.scope = scope;
			if (scope === "widget") queuedTrack = undefined;
			else if (state.initialized) expandPlaylist();
		}
	}

	function activePlaylistLength() {
		if (state.scope === "widget" && widgetTrackLimit > 0) {
			return Math.min(widgetTrackLimit, state.playlist.length);
		}
		return partial ? config.trackCount : state.playlist.length;
	}

	// Map config playMode string to number
	if (config.playMode === "random") state.playMode = 2;
	else if (config.playMode === "one") state.playMode = 1;
	else state.playMode = 0;

	// ── Event helpers ────────────────────────────────────────
	function emit(name, detail) {
		if (name === "fm:track") {
			setMusicThemeCover(detail.track.pic ?? "", config.coverPalettes);
		}
		window.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
	}

	function syncMediaPosition() {
		if (
			!navigator.mediaSession?.setPositionState ||
			!Number.isFinite(audio.duration) ||
			audio.duration <= 0
		)
			return;
		try {
			navigator.mediaSession.setPositionState({
				duration: audio.duration,
				position: Math.min(audio.duration, audio.currentTime),
				playbackRate: audio.playbackRate,
			});
		} catch {
			// Optional position updates must not interrupt playback events.
		}
	}

	function syncMediaTrack(track) {
		if (!navigator.mediaSession || typeof MediaMetadata !== "function") return;
		try {
			navigator.mediaSession.metadata = new MediaMetadata({
				title: track.name,
				artist: track.artist,
				artwork: track.pic ? [{ src: track.preview || track.pic }] : [],
			});
			navigator.mediaSession.setPositionState?.();
		} catch {
			// Optional metadata must not interrupt playback.
		}
	}

	function setPlaying(isPlaying) {
		if (navigator.mediaSession) {
			navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
		}
		if (state.isPlaying === isPlaying) return;
		state.isPlaying = isPlaying;
		if (isPlaying) state.error = null;
		emit("fm:play-state", { isPlaying });
		scheduleLyricIndex();
	}

	let slowBufferingTimer;
	function setBuffering(isBuffering) {
		if (!isBuffering) {
			clearTimeout(slowBufferingTimer);
			slowBufferingTimer = undefined;
			state.slowBuffering = false;
		} else if (playbackRequested && slowBufferingTimer === undefined) {
			slowBufferingTimer = setTimeout(() => {
				if (!playbackRequested || !state.isBuffering) return;
				state.slowBuffering = true;
				emit("fm:buffering", { isBuffering: true, slowBuffering: true });
				void recoverMedia(true);
			}, 10_000);
		}
		if (state.isBuffering === isBuffering) return;
		state.isBuffering = isBuffering;
		emit("fm:buffering", { isBuffering, slowBuffering: false });
		scheduleLyricIndex();
	}

	function registerMediaActions() {
		if (!navigator.mediaSession) return;
		const actions = {
			play: () => {
				if (audio.paused) togglePlay();
			},
			pause: () => {
				if (!audio.paused) togglePlay();
			},
			previoustrack: playPrev,
			nexttrack: () => playNext(false),
			seekto: ({ seekTime }) => {
				if (Number.isFinite(seekTime)) seekToTime(seekTime);
			},
			seekbackward: ({ seekOffset }) =>
				seekToTime(audio.currentTime - (seekOffset ?? 10)),
			seekforward: ({ seekOffset }) =>
				seekToTime(audio.currentTime + (seekOffset ?? 10)),
			stop: () => {
				if (!audio.paused) togglePlay();
				seekToTime(0);
			},
		};
		for (const [action, handler] of Object.entries(actions)) {
			try {
				navigator.mediaSession.setActionHandler(action, handler);
			} catch {
				// Not every browser supports every media action.
			}
		}
	}

	// ── Meting fetch ─────────────────────────────────────────
	async function fetchMetingData() {
		if (!config.meting) return;
		var m = config.meting;
		var apis = [m.api].concat(m.fallbackApis || []);

		for (var i = 0; i < apis.length; i++) {
			var baseApi = apis[i];
			if (!baseApi) continue;
			try {
				var fetchUrl = baseApi
					.replace(":server", m.server)
					.replace(":type", m.type)
					.replace(":id", m.id)
					.replace(":r", Math.random());
				if (m.auth) fetchUrl += `&auth=${m.auth}`;

				var res = await fetch(fetchUrl);
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				var data = await res.json();

				if (Array.isArray(data) && data.length > 0) {
					state.playlist = data.map((item) => ({
						name: item.title || item.name || "Unknown",
						artist: item.author || item.artist || "Unknown",
						url: item.url,
						pic: item.pic || item.cover || "",
						lrc: item.lrc,
					}));
					return;
				}
			} catch (e) {
				console.warn(`Meting API failed for ${baseApi}`, e);
			}
		}
		throw new Error("All Meting APIs failed");
	}

	// ── Lyrics ───────────────────────────────────────────────
	let lyricsRequest;
	let indexLyrics = () => -1;
	let indexDuration;
	let lyricFrame;

	function scheduleLyricIndex() {
		const active =
			state.isPlaying &&
			!state.isBuffering &&
			!document.hidden &&
			state.lyricsStatus === "loaded" &&
			!audio.seeking;
		if (active) {
			lyricFrame ??= requestAnimationFrame(() => {
				lyricFrame = undefined;
				if (!audio.seeking && pendingSeek === undefined) syncLyricIndex();
				scheduleLyricIndex();
			});
		} else if (lyricFrame !== undefined) {
			cancelAnimationFrame(lyricFrame);
			lyricFrame = undefined;
		}
	}

	document.addEventListener("visibilitychange", scheduleLyricIndex);

	function syncLyricIndex(time = audio.currentTime) {
		const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
		if (duration !== indexDuration) {
			indexDuration = duration;
			indexLyrics = createSingingLyricIndex(state.lyrics, duration);
		}
		const index = indexLyrics(time);
		if (index === state.currentLrcIndex) return;
		state.currentLrcIndex = index;
		emit("fm:lrc-index", { index });
	}

	function setLyrics(status, lyrics = []) {
		state.lyrics = lyrics;
		indexDuration = undefined;
		state.lyricsStatus = status;
		state.currentLrcIndex = -1;
		emit("fm:lyrics", { lyrics, status });
		scheduleLyricIndex();
	}

	function isLyricsUrl(source) {
		if (/^[^?#]*\.qrc(?:[?#]|$)/i.test(source)) return false;
		return (
			/^(https?:)?\//i.test(source) ||
			/^[^\s[\]]+\.(lrc|ttml|yrc|txt)([?#].*)?$/i.test(source)
		);
	}

	function applyLyricsText(text, time) {
		let lines;
		try {
			lines = parseLRC(text);
		} catch {
			return setLyrics("invalid");
		}
		if (!lines.length) return setLyrics("invalid");
		if (isInstrumentalLyrics(lines)) return setLyrics("instrumental");
		setLyrics("loaded", lines);
		syncLyricIndex(time);
	}

	function prepareLyrics(track) {
		lyricsRequest?.abort();
		lyricsRequest = undefined;
		const source = typeof track.lrc === "string" ? track.lrc.trim() : "";
		if (!source) return setLyrics("none");
		if (isLyricsUrl(source)) return setLyrics("idle");
		applyLyricsText(source, 0);
	}

	// URL lyrics are only needed for playback or an open lyrics panel.
	// Keep the deadline active through body consumption, including a stalled body.
	async function requestLyrics() {
		if (!["idle", "failed", "invalid"].includes(state.lyricsStatus)) return;
		const source = state.playlist[state.currentIndex]?.lrc?.trim();
		if (!source || !isLyricsUrl(source)) return;
		const controller = new AbortController();
		lyricsRequest = controller;
		const timer = setTimeout(() => controller.abort(), 10000);
		setLyrics("loading");
		try {
			const response = await fetchMedia(source, controller.signal);
			const text = await response.text();
			if (lyricsRequest !== controller) return;
			controller.signal.throwIfAborted();
			applyLyricsText(text);
		} catch {
			if (lyricsRequest === controller) setLyrics("failed");
		} finally {
			clearTimeout(timer);
			if (lyricsRequest === controller) lyricsRequest = undefined;
		}
	}

	var currentTrackUrls = [];
	var currentTrackUrlIndex = 0;
	var playbackRequested = false;
	let resumeAfterError = false;

	// A pause, source fallback or retry can invalidate a play promise even
	// within the same track. Never let that rejection settle a newer request.
	let playVersion = 0;
	let pendingSeek;
	let warming = false;

	function pause() {
		queuedTrack = undefined;
		playAfterInit = false;
		playVersion++;
		playbackRequested = false;
		resumeAfterError = false;
		audio.pause();
		setBuffering(false);
		setPlaying(false);
	}
	window.addEventListener("fm:request-pause", pause);

	const playbackChannelName = "dc-music-playback";
	const tabId =
		globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
	let playbackChannel;
	let latestPlayback;

	function receivePlayback(message) {
		if (
			message?.type !== "play" ||
			typeof message.tabId !== "string" ||
			message.tabId === tabId ||
			!Number.isFinite(message.ts)
		)
			return;
		// Share an ordering across both transports so late duplicates cannot
		// interrupt a newer request. Break same-millisecond ties by tab ID.
		if (
			latestPlayback &&
			(message.ts < latestPlayback.ts ||
				(message.ts === latestPlayback.ts &&
					message.tabId <= latestPlayback.tabId))
		)
			return;
		latestPlayback = message;
		if (
			playbackRequested ||
			state.isPlaying ||
			state.isBuffering ||
			(!audio.paused && !audio.ended)
		) {
			pause();
		}
	}

	try {
		playbackChannel = new BroadcastChannel(playbackChannelName);
		playbackChannel.addEventListener("message", (event) => {
			receivePlayback(event.data);
		});
	} catch {
		// Some browsers only support the storage transport.
	}
	window.addEventListener("storage", (event) => {
		if (event.key !== playbackChannelName || !event.newValue) return;
		let message;
		try {
			if (event.storageArea !== localStorage) return;
			message = JSON.parse(event.newValue);
		} catch {
			return;
		}
		receivePlayback(message);
	});

	function announcePlayback() {
		const message = { type: "play", tabId, ts: Date.now() };
		latestPlayback = message;
		try {
			playbackChannel?.postMessage(message);
		} catch {
			// The storage transport can still deliver the announcement.
		}
		try {
			// Send to tabs that only support the storage transport as well.
			localStorage.setItem(playbackChannelName, JSON.stringify(message));
		} catch {
			// Storage can be unavailable even when BroadcastChannel works.
		}
	}

	function reportError(message) {
		resumeAfterError = playbackRequested;
		playbackRequested = false;
		state.error = message;
		setBuffering(false);
		setPlaying(false);
		emit("fm:error", { message });
	}

	function requestPlayback() {
		warming = false;
		const version = ++playVersion;
		playbackRequested = true;
		resumeAfterError = false;
		state.error = null;
		announcePlayback();
		setBuffering(audio.seeking || audio.readyState < 3);
		// Keep play() in the user gesture. Never reselect the source on resume.
		audio.play().catch((error) => {
			// The native error event owns source fallback, including when it
			// arrives after NotSupportedError.
			if (version !== playVersion || audio.error) return;
			if (error.name === "AbortError") {
				playbackRequested = false;
				setBuffering(false);
				setPlaying(false);
				return;
			}
			reportError(config.i18n.error);
		});
		void requestLyrics();
	}

	function selectSourceNow() {
		const url = currentTrackUrls[currentTrackUrlIndex];
		if (!url) return;
		audio.preload = "metadata";
		assignMedia(audio, url);
		emit("fm:source");
	}

	function selectSource(options) {
		const url = currentTrackUrls[currentTrackUrlIndex];
		if (!url) return false;
		const playAfter = Boolean(options?.play);
		const allowAsync = options?.allowAsync !== false;
		const router = mediaRouter();
		if (
			allowAsync &&
			router.wantsTencent(url) &&
			!router.hasTencentCapacity &&
			!router.capacityUnavailable
		) {
			const ver = loadVersion;
			const reqVer = playAfter ? ++playVersion : playVersion;
			if (playAfter) {
				playbackRequested = true;
				setBuffering(true);
			}
			void router.refreshCapacity().then(() => {
				if (ver !== loadVersion) return;
				if (playAfter && (reqVer !== playVersion || !playbackRequested)) return;
				if (!playAfter && audio.hasAttribute("src")) return;
				selectSourceNow();
				if (
					playAfter &&
					ver === loadVersion &&
					reqVer === playVersion &&
					playbackRequested
				) {
					requestPlayback();
				}
			});
			return true;
		}
		selectSourceNow();
		return false;
	}

	async function switchSourceAndResume(requestedSource) {
		const url = currentTrackUrls[currentTrackUrlIndex];
		if (!url || !audio.hasAttribute("src")) return false;
		// An explicit retry can use a manifest that arrived after the failure.
		// Never restart a healthy track just because the preference changed.
		if (requestedSource ? !state.error : !canSwitchMediaSource(audio))
			return false;
		const source = getMediaSource(audio);
		const nextSource = requestedSource ?? (source === "r2" ? "tencent" : "r2");
		const intent = playbackRequested || resumeAfterError;
		const trackVersion = loadVersion;
		const requestVersion = playVersion;
		const router = mediaRouter();
		if (
			nextSource === "tencent" &&
			!router.hasTencentCapacity &&
			!(await router.refreshCapacity())
		)
			return false;
		if (
			trackVersion !== loadVersion ||
			requestVersion !== playVersion ||
			source !== getMediaSource(audio) ||
			!router.entry(url) ||
			(nextSource === "tencent" && !router.hasTencentCapacity)
		)
			return false;

		playVersion++;
		resumeAfterError = false;
		warming = false;
		state.error = null;
		// A seek may have been queued or applied while waiting for capacity.
		pendingSeek ??= { value: audio.currentTime, relative: false };
		setBuffering(false);
		setPlaying(false);
		assignMedia(audio, url, undefined, { forceSource: nextSource });
		emit("fm:source");
		if (intent) requestPlayback();
		return true;
	}

	// A hint, not a byte cap. Let the browser buffer the current track on
	// the persistent element. play() can then continue its existing ranges.
	function warmUp() {
		if (
			!state.initialized ||
			!currentTrackUrls.length ||
			audio.hasAttribute("src") ||
			playbackRequested ||
			document.visibilityState !== "visible" ||
			navigator.onLine === false
		)
			return;
		const network =
			navigator.connection ||
			navigator.mozConnection ||
			navigator.webkitConnection;
		if (
			network?.saveData ||
			["slow-2g", "2g", "3g"].includes(network?.effectiveType) ||
			network?.downlink < 1.5 ||
			network?.rtt >= 500
		)
			return;
		const url = currentTrackUrls[currentTrackUrlIndex];
		const router = mediaRouter();
		if (router.wantsTencent(url) && !router.hasTencentCapacity) return;
		warming = true;
		selectSource({ allowAsync: false });
	}

	// ── Track loading ────────────────────────────────────────
	function loadTrack(index, autoPlay) {
		if (!Number.isInteger(index) || index < 0) return;
		queuedTrack = undefined;
		if (!state.initialized) {
			trackIndexAfterInit = index;
			playAfterInit = Boolean(autoPlay);
			void init(true);
			return;
		}
		if (index >= state.playlist.length) {
			if (partial && index < config.trackCount) {
				queuedTrack = { index, autoPlay };
				expandPlaylist();
			}
			return;
		}
		state.currentIndex = index;
		var track = state.playlist[index];
		const ver = ++loadVersion;
		playVersion++;
		pendingSeek = undefined;
		warming = false;
		resumeAfterError = false;
		state.error = null;
		setBuffering(false);
		// An idle playlist should not start a media request, even on browsers
		// that ignore the preload hint. Release any previously selected source.
		if (!autoPlay) {
			pause();
			if (audio.hasAttribute("src")) {
				audio.removeAttribute("src");
				audio.load();
			}
		}
		playbackRequested = !!autoPlay;
		setBuffering(Boolean(autoPlay));

		const alacUrl = supportsAlac ? track.alacUrl : undefined;
		currentTrackUrls =
			alacUrl && alacUrl !== track.url ? [alacUrl, track.url] : [track.url];
		currentTrackUrlIndex = 0;

		var matchId = track.url.match(/[?&]id=([^&]+)/);
		var matchServer = track.url.match(/[?&]server=([^&]+)/);
		if (matchId && matchServer && config.meting?.fallbackApis) {
			config.meting.fallbackApis.forEach((fallback) => {
				var fallbackUrl = fallback
					.replace(":server", matchServer[1])
					.replace(":type", "url")
					.replace(":id", matchId[1]);
				if (currentTrackUrls.indexOf(fallbackUrl) === -1) {
					currentTrackUrls.push(fallbackUrl);
				}
			});
		}

		prepareLyrics(track);
		syncMediaTrack(track);

		emit("fm:track", { index: index, track: track, autoPlay: !!autoPlay });

		if (autoPlay && playbackRequested && ver === loadVersion) {
			if (
				!selectSource({ play: true }) &&
				playbackRequested &&
				ver === loadVersion
			) {
				requestPlayback();
			}
		}
	}

	// ── Playback controls ────────────────────────────────────
	function togglePlay() {
		queuedTrack = undefined;
		if (!state.initialized) {
			playAfterInit = !playAfterInit;
			void init(true);
			return;
		}
		if (state.playlist.length === 0) return;
		if (playbackRequested || (!audio.paused && !audio.error)) {
			pause();
			return;
		}
		if (audio.error || state.error) {
			loadTrack(state.currentIndex, true);
			return;
		}
		if (!audio.hasAttribute("src")) {
			if (selectSource({ play: true })) return;
		}
		requestPlayback();
	}

	function playNext(auto) {
		var len = activePlaylistLength();
		if (!len) return;
		if (state.playMode === 1 && auto) {
			seekToTime(0);
			requestPlayback();
			return;
		}
		var nextIndex;
		if (state.playMode === 2) {
			nextIndex = Math.floor(Math.random() * len);
		} else if (state.currentIndex >= len) {
			nextIndex = 0;
		} else {
			nextIndex = (state.currentIndex + 1) % len;
		}
		loadTrack(nextIndex, true);
	}

	function playPrev() {
		var len = activePlaylistLength();
		if (!len) return;
		var prevIndex;
		if (state.playMode === 2) {
			prevIndex = Math.floor(Math.random() * len);
		} else if (state.currentIndex >= len) {
			prevIndex = len - 1;
		} else {
			prevIndex = (state.currentIndex - 1 + len) % len;
		}
		loadTrack(prevIndex, true);
	}

	function setPlayMode(mode) {
		state.playMode = mode;
		emit("fm:mode", { playMode: mode });
	}

	function cyclePlayMode() {
		setPlayMode((state.playMode + 1) % 3);
	}

	function setVolume(val) {
		if (!Number.isFinite(val)) return;
		const volume = Math.max(0, Math.min(1, val));
		state.volume = volume;
		state.isMuted = false;
		audio.volume = volume;
		audio.muted = false;
		try {
			localStorage.setItem("music-player-volume", volume.toString());
		} catch {
			// Storage may be disabled. The current session still uses the volume.
		}
		emit("fm:volume", { volume, isMuted: false });
	}

	function toggleMute() {
		state.isMuted = !state.isMuted;
		audio.muted = state.isMuted;
		emit("fm:volume", { volume: state.volume, isMuted: state.isMuted });
	}

	function applySeek() {
		if (
			!pendingSeek ||
			audio.readyState < 1 ||
			!Number.isFinite(audio.duration)
		)
			return;
		const { value, relative } = pendingSeek;
		pendingSeek = undefined;
		const time = relative ? value * audio.duration : value;
		if (playbackRequested || (!audio.paused && !audio.ended)) {
			setBuffering(true);
		}
		audio.currentTime = Math.max(0, Math.min(time, audio.duration));
		syncLyricIndex();
		syncMediaPosition();
	}

	function queueSeek(value, relative) {
		if (!Number.isFinite(value) || !currentTrackUrls.length) return;
		warming = false;
		pendingSeek = { value, relative };
		if (!audio.hasAttribute("src")) {
			if (selectSource({ play: false })) return;
		}
		applySeek();
	}

	function seek(percent) {
		queueSeek(percent, true);
	}

	function seekToTime(time) {
		queueSeek(time, false);
	}

	function playTrackByIndex(index, scope) {
		if (scope) setScope(scope);
		if (!state.initialized) {
			loadTrack(index, index !== trackIndexAfterInit || !playAfterInit);
			return;
		}
		if (index === state.currentIndex) {
			togglePlay();
		} else {
			loadTrack(index, true);
		}
	}

	// ── Audio events → broadcast ─────────────────────────────
	function emitAudioTime() {
		if (
			audio.seeking ||
			!Number.isFinite(audio.duration) ||
			audio.duration <= 0
		)
			return;
		var ct = audio.currentTime;
		var dur = audio.duration;
		var pct = (ct / dur) * 100;

		emit("fm:time", {
			currentTime: ct,
			duration: dur,
			progress: pct,
			currentTimeStr: formatTime(ct),
			durationStr: formatTime(dur),
		});
	}

	audio.addEventListener("loadedmetadata", applySeek);
	mediaRouter().addEventListener("change", () => {
		const url = currentTrackUrls[currentTrackUrlIndex];
		if (
			!warming ||
			!url ||
			!audio.hasAttribute("src") ||
			!audio.paused ||
			playbackRequested ||
			audio.error ||
			audio.currentTime !== 0
		)
			return;
		const currentSource = getMediaSource(audio);
		const wantsTencent = mediaRouter().wantsTencent(url);
		if (
			(wantsTencent && currentSource !== "tencent") ||
			(!wantsTencent && currentSource === "tencent")
		) {
			warming = false;
			audio.removeAttribute("src");
			audio.load();
			emit("fm:source");
		}
	});
	audio.addEventListener("loadedmetadata", emitAudioTime);
	audio.addEventListener("loadedmetadata", syncMediaPosition);
	audio.addEventListener("play", () => {
		if (audio.paused || audio.error) return;
		playbackRequested = true;
		if (audio.readyState < 3) {
			setBuffering(true);
		}
		setPlaying(true);
	});
	audio.addEventListener("pause", () => {
		if (!playbackRequested || !audio.paused || audio.error || audio.ended)
			return;
		playbackRequested = false;
		playVersion++;
		setBuffering(false);
		setPlaying(false);
	});
	audio.addEventListener("waiting", () => {
		if (playbackRequested || !audio.paused) {
			setBuffering(true);
		}
	});
	audio.addEventListener("seeking", () => {
		if (playbackRequested || !audio.paused) {
			setBuffering(true);
		}
	});
	audio.addEventListener("seeked", () => {
		if (audio.seeking) return;
		emit("fm:seeked", {
			currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
			duration: Number.isFinite(audio.duration) ? audio.duration : 0,
		});
		if (!audio.seeking && (audio.paused || audio.readyState >= 3)) {
			setBuffering(false);
		}
		emitAudioTime();
		syncLyricIndex();
		scheduleLyricIndex();
		syncMediaPosition();
	});
	audio.addEventListener("canplay", () => {
		if (!audio.seeking) {
			setBuffering(false);
		}
	});

	audio.addEventListener("timeupdate", () => {
		if (
			audio.seeking ||
			pendingSeek !== undefined ||
			!Number.isFinite(audio.duration) ||
			audio.duration <= 0
		)
			return;
		emitAudioTime();
		syncLyricIndex();
	});

	let measuredTrackVersion;
	audio.addEventListener("ended", () => {
		if (!audio.ended || !playbackRequested) return;
		measuredTrackVersion = undefined;
		setBuffering(false);
		setPlaying(false);
		playNext(true);
	});

	audio.addEventListener("playing", () => {
		if (audio.paused || audio.error) return;
		announcePlayback();
		if (!audio.seeking) setBuffering(false);
		syncLyricIndex();
		emit("fm:playing", {
			currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
		});
		markMediaPlayed(audio);
		const song = state.playlist[state.currentIndex]?.name?.trim();
		if (
			config.mode === "local" &&
			song &&
			measuredTrackVersion !== loadVersion
		) {
			measuredTrackVersion = loadVersion;
			trackDeskEvent("dc-music", { song: song.slice(0, 128) });
		}
	});
	let expiredPlayVersion;
	async function recoverMedia(stalled = false) {
		// WebViews can leave the first request pending without an error event.
		// Limit this recovery to a first load with no metadata.
		const stillFailed = () =>
			stalled
				? playbackRequested &&
					state.slowBuffering &&
					audio.readyState === 0 &&
					!audio.error
				: Boolean(audio.error);
		if (
			playVersion === expiredPlayVersion ||
			!audio.hasAttribute("src") ||
			!stillFailed()
		)
			return;
		const version = stalled ? playVersion : ++playVersion;
		const managed = managedMedia(audio);
		const track = state.playlist[state.currentIndex];
		const canFallBackToOriginal =
			track?.alacUrl &&
			currentTrackUrls[currentTrackUrlIndex] === track.alacUrl &&
			currentTrackUrls[currentTrackUrlIndex + 1] === track.url;
		// The short-lived permit often expires while browsing the queue.
		// Only wait for it on a real, not-yet-started playback attempt.
		if (
			playbackRequested &&
			getMediaRetrySource(audio) === "tencent" &&
			!mediaRouter().hasTencentCapacity
		) {
			setBuffering(true);
			await mediaRouter().refreshCapacity();
			if (version !== playVersion || !stillFailed()) return;
		}
		const resumeTime = audio.currentTime;
		const backedUp = managed && backupMedia(audio);
		const hasNextCandidate =
			canFallBackToOriginal ||
			(!managed && currentTrackUrlIndex < currentTrackUrls.length - 1);
		if (backedUp || hasNextCandidate) {
			playVersion++;
			setBuffering(false);
			if (resumeTime > 0) {
				pendingSeek ??= { value: resumeTime, relative: false };
			}
			if (backedUp) {
				emit("fm:source");
			} else {
				currentTrackUrlIndex++;
				selectSource({ allowAsync: false });
			}
			if (playbackRequested) requestPlayback();
			return;
		}
		// A speculative failure must not report a playback failure or skip.
		// Keep audio.error so the next gesture starts a fresh routed attempt.
		if (warming) return;
		// A network or decoder failure can affect the entire playlist. Leave
		// the failed song selected for retry; only a natural end advances it.
		if (stalled) {
			// Ignore a late error from the request we already marked as failed.
			expiredPlayVersion = ++playVersion;
			audio.pause();
		}
		reportError(config.i18n.error);
	}
	audio.addEventListener("error", () => void recoverMedia());

	// ── Init (idempotent) ────────────────────────────────────
	async function init(retry = false) {
		if (
			state.initialized ||
			state.initializing ||
			// Idle widget init can run after the full page has shown its failure.
			(!retry && state.scope === "full" && state.playlistFailed)
		)
			return;
		state.initializing = true;

		try {
			if (config.mode === "meting" && config.meting) {
				await fetchMetingData();
			} else if (config.mode === "local") {
				if (dataUrl) {
					const requestedUrl =
						state.scope === "full" ? dataUrl : initialDataUrl;
					let data =
						requestedUrl === dataUrl
							? await fetchFullPlaylist()
							: await loadMusicData(requestedUrl);
					partial = requestedUrl !== dataUrl;
					// A link to a full-list track may have arrived during widget init.
					if (
						partial &&
						(state.scope === "full" || trackIndexAfterInit >= widgetTrackLimit)
					) {
						const full = await fetchFullPlaylist().catch(() => undefined);
						if (full) {
							data = full;
							partial = false;
						}
					}
					config.localPlaylist ??= data.localPlaylist;
					config.coverPalettes ??= data.coverPalettes;
				}
				state.playlist = config.localPlaylist || [];
			}

			if (state.playlist.length > 0) {
				// Apply volume
				audio.volume = state.volume;
				registerMediaActions();

				var startIndex = 0;
				var poolLen = activePlaylistLength();
				if (state.playMode === 2 && poolLen > 0) {
					startIndex = Math.floor(Math.random() * poolLen);
				}
				const validRequestedTrack =
					trackIndexAfterInit !== undefined &&
					trackIndexAfterInit < state.playlist.length;
				if (validRequestedTrack) startIndex = trackIndexAfterInit;

				state.initialized = true;

				setMusicThemeCover(
					state.playlist[startIndex].pic ?? "",
					config.coverPalettes,
				);
				emit("fm:init", {
					playlist: state.playlist,
					playMode: state.playMode,
					volume: state.volume,
					isMuted: state.isMuted,
				});

				if (loadVersion === 0) {
					loadTrack(
						startIndex,
						playAfterInit &&
							(trackIndexAfterInit === undefined || validRequestedTrack),
					);
					if (
						partial &&
						state.scope === "full" &&
						!validRequestedTrack &&
						trackIndexAfterInit !== undefined &&
						trackIndexAfterInit < config.trackCount
					) {
						queuedTrack = {
							index: trackIndexAfterInit,
							autoPlay: playAfterInit,
						};
					}
				}
			} else {
				state.initialized = true;
				emit("fm:init", {
					playlist: [],
					playMode: state.playMode,
					volume: state.volume,
					isMuted: state.isMuted,
				});
				reportError(config.i18n.noSongs);
			}
		} catch (e) {
			console.error("Music Manager init error:", e);
			if (dataUrl && !state.initialized) {
				if (!state.playlistFailed) reportError(config.i18n.error);
				return;
			}
			state.initialized = true;
			emit("fm:init", {
				playlist: [],
				playMode: state.playMode,
				volume: state.volume,
				isMuted: state.isMuted,
			});
			reportError(config.i18n.error);
		} finally {
			if (state.initialized || !state.playlistFailed) {
				playAfterInit = false;
				trackIndexAfterInit = undefined;
			}
			state.initializing = false;
		}
	}

	// ── Public API ───────────────────────────────────────────
	window.__fireflyMusic = {
		supportsAlac,
		init: init,
		warmUp,
		requestLyrics,
		retryPlaylist,
		switchSourceAndResume,
		getPlaybackTime: () => {
			const time = audio.currentTime;
			return Number.isFinite(time) ? time : 0;
		},
		getState: () => {
			var track = state.playlist[state.currentIndex] || null;
			return {
				playlist: state.playlist,
				currentIndex: state.currentIndex,
				track: track,
				isPlaying: state.isPlaying,
				isBuffering: state.isBuffering,
				slowBuffering: state.slowBuffering,
				activeSource: audio.hasAttribute("src")
					? getMediaSource(audio)
					: undefined,
				canSwitchSource:
					audio.hasAttribute("src") && canSwitchMediaSource(audio),
				playMode: state.playMode,
				volume: state.volume,
				isMuted: state.isMuted,
				currentTime: audio.currentTime,
				duration: audio.duration || 0,
				progress: audio.duration
					? (audio.currentTime / audio.duration) * 100
					: 0,
				currentTimeStr: formatTime(audio.currentTime),
				durationStr: formatTime(audio.duration),
				lyrics: state.lyrics,
				lyricsStatus: state.lyricsStatus,
				currentLrcIndex: state.currentLrcIndex,
				initialized: state.initialized,
				error: state.error,
				playlistFailed: state.playlistFailed,
				playlistLoading: state.playlistLoading,
				scope: state.scope,
				widgetTrackLimit: widgetTrackLimit,
				config: config,
			};
		},
		setScope: setScope,
		togglePlay: togglePlay,
		playNext: () => {
			playNext(false);
		},
		playPrev: playPrev,
		cyclePlayMode: cyclePlayMode,
		setVolume: setVolume,
		toggleMute: toggleMute,
		seek: seek,
		seekToTime: seekToTime,
		playTrackByIndex: playTrackByIndex,
		loadTrack: loadTrack,
	};
	emit("fm:ready");
	return window.__fireflyMusic;
}
