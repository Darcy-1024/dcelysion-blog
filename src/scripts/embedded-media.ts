import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import { formatTime, parseLRC } from "@/utils/media-text";

function setButtonState(
	button: HTMLButtonElement,
	active: boolean,
	label: I18nKey,
	alternateLabel: I18nKey,
): void {
	const [icon, alternate] = button.querySelectorAll<HTMLElement>("[data-icon]");
	icon.hidden = active;
	alternate.hidden = !active;
	button.setAttribute("aria-label", i18n(active ? alternateLabel : label));
}

export function setupEmbeddedMedia(): void {
	const bound = new Map<
		HTMLElement,
		{ media: HTMLMediaElement; controller: AbortController }
	>();

	function scan(): void {
		for (const root of document.querySelectorAll<HTMLElement>(
			"#swup-container [data-embed-media]",
		)) {
			if (bound.has(root)) continue;

			const controller = new AbortController();
			const { signal } = controller;
			const options = { signal };
			// Required elements are emitted by the Markdown media components.
			const media = root.querySelector("audio, video") as HTMLMediaElement;
			bound.set(root, { media, controller });

			const controls = root.querySelector(
				".embed-media__controls",
			) as HTMLElement;
			const play = controls.querySelector(
				'[data-action="play"]',
			) as HTMLButtonElement;
			const seek = controls.querySelector(
				'[data-role="seek"]',
			) as HTMLInputElement;
			const current = controls.querySelector(
				'[data-role="current"]',
			) as HTMLElement;
			const duration = controls.querySelector(
				'[data-role="duration"]',
			) as HTMLElement;
			const overlay = root.querySelector<HTMLButtonElement>(
				'[data-action="overlay-play"]',
			);
			const lyric = root.querySelector<HTMLElement>(".embed-media__lyric");
			const lrc = root.dataset.lrc;
			let lines: ReturnType<typeof parseLRC> = [];
			let activeLine = -1;

			function syncPlayback(): void {
				const playing = !media.paused && !media.ended;
				root.classList.toggle("is-playing", playing);
				setButtonState(play, playing, I18nKey.musicPlay, I18nKey.musicPause);
				if (overlay) overlay.hidden = playing;
			}

			function syncLyric(): void {
				if (!lyric || !lines.length) return;
				let index = lines.length - 1;
				while (index >= 0 && lines[index].time > media.currentTime) index--;
				if (index === activeLine) return;
				activeLine = index;
				lyric.textContent = index < 0 ? "" : lines[index].text;
			}

			async function loadLyrics(
				url: string,
				element: HTMLElement,
			): Promise<void> {
				let text: string;
				try {
					const response = await fetch(url, options);
					if (!response.ok) return;
					text = await response.text();
				} catch {
					return;
				}
				if (signal.aborted) return;
				lines = parseLRC(text);
				if (!lines.length) return;
				syncLyric();
				root.classList.add("has-lrc");
				element.hidden = false;
			}

			function syncTime(): void {
				const hasDuration = Number.isFinite(media.duration);
				seek.disabled = !hasDuration;
				seek.max = hasDuration ? String(media.duration) : "0";
				seek.valueAsNumber = hasDuration ? media.currentTime : 0;
				current.textContent = hasDuration
					? formatTime(media.currentTime)
					: "--:--";
				duration.textContent = formatTime(media.duration);
				syncLyric();
			}

			function togglePlayback(): void {
				if (media.paused || media.ended) {
					void media.play().catch(console.error);
				} else {
					media.pause();
				}
			}

			play.addEventListener("click", togglePlayback, options);
			overlay?.addEventListener("click", togglePlayback, options);
			seek.addEventListener(
				"input",
				() => {
					media.currentTime = seek.valueAsNumber;
				},
				options,
			);

			media.addEventListener(
				"play",
				() => {
					syncPlayback();
					if (media.paused || media.ended) return;
					for (const card of bound.values()) {
						if (card.media !== media) card.media.pause();
					}
					window.dispatchEvent(new CustomEvent("fm:request-pause"));
				},
				options,
			);
			if (lrc && lyric) {
				media.addEventListener("play", () => void loadLyrics(lrc, lyric), {
					signal,
					once: true,
				});
			}
			media.addEventListener("pause", syncPlayback, options);
			media.addEventListener("ended", syncPlayback, options);
			media.addEventListener("loadedmetadata", syncTime, options);
			media.addEventListener("timeupdate", syncTime, options);
			media.addEventListener("seeked", syncTime, options);

			if (media instanceof HTMLVideoElement) {
				const mute = controls.querySelector(
					'[data-action="mute"]',
				) as HTMLButtonElement;
				const fullscreen = controls.querySelector(
					'[data-action="fullscreen"]',
				) as HTMLButtonElement;
				const syncMute = () => {
					const muted = media.muted;
					root.classList.toggle("is-muted", muted);
					setButtonState(mute, muted, I18nKey.mediaMute, I18nKey.mediaUnmute);
				};
				const syncFullscreen = () => {
					const active = document.fullscreenElement === root;
					root.classList.toggle("is-fullscreen", active);
					setButtonState(
						fullscreen,
						active,
						I18nKey.mediaEnterFullscreen,
						I18nKey.mediaExitFullscreen,
					);
				};
				mute.addEventListener(
					"click",
					() => {
						media.muted = !media.muted;
					},
					options,
				);
				fullscreen.disabled = !document.fullscreenEnabled;
				fullscreen.addEventListener(
					"click",
					() => {
						const transition =
							document.fullscreenElement === root
								? document.exitFullscreen()
								: root.requestFullscreen();
						void transition.catch(console.error);
					},
					options,
				);
				media.addEventListener("volumechange", syncMute, options);
				document.addEventListener("fullscreenchange", syncFullscreen, options);
				syncMute();
				syncFullscreen();

				if (root.dataset.portrait === "auto") {
					const syncPortrait = () =>
						root.classList.toggle(
							"is-portrait",
							media.videoHeight > media.videoWidth,
						);
					media.addEventListener("loadedmetadata", syncPortrait, options);
					if (media.readyState >= 1) syncPortrait();
				}
			}

			syncPlayback();
			syncTime();
			media.controls = false;
			controls.hidden = false;
			root.classList.add("is-enhanced");
		}
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", scan, { once: true });
	} else {
		scan();
	}
	document.addEventListener("astro:page-load", scan);
	document.addEventListener("password:decrypted", scan);
	document.addEventListener("astro:before-swap", () => {
		for (const { media, controller } of bound.values()) {
			media.pause();
			controller.abort();
		}
		bound.clear();
	});
	window.addEventListener("fm:play-state", (event) => {
		if (
			(event as CustomEvent<{ isPlaying: boolean }>).detail?.isPlaying !== true
		)
			return;
		for (const { media } of bound.values()) media.pause();
	});
}
