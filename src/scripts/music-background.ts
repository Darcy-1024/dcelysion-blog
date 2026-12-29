import {
	type BackgroundField,
	blendBackgroundFields,
	buildBackgroundField,
	easeBackgroundMix,
} from "../utils/music-background-field";
import type { MusicThemeState } from "../utils/music-theme";
import { createMusicBackgroundRenderer } from "./music-background-renderer";

interface MusicBackgroundOptions {
	stage: HTMLElement;
	canvas: HTMLCanvasElement;
	reducedMotion: MediaQueryList;
	themeEnabled: boolean;
	motionEnabled: boolean;
}

export interface MusicBackgroundController {
	setTheme(theme: MusicThemeState): void;
	setThemeEnabled(enabled: boolean): void;
	setMotionEnabled(enabled: boolean): void;
	setPlayback(playing: boolean, buffering: boolean): void;
	setAudioEnergy?(bass: number, flow: number, brightness?: number): void;
	destroy(): void;
}

const FULL_TURN = 2 * Math.PI;
const clampEnergy = (value: number) => (value > 0 ? Math.min(value, 1) : 0);

export function createMusicBackground({
	stage,
	canvas,
	reducedMotion,
	themeEnabled,
	motionEnabled,
}: MusicBackgroundOptions): MusicBackgroundController {
	const listeners = new AbortController();
	const mobile = matchMedia("(max-width: 760px)");
	let destroyed = false;
	let sized = false;
	let playing = false;
	let buffering = false;
	let phaseA = 0;
	let phaseB = 0;
	let phaseC = 0;
	let velocity = 0;
	let bassTarget = 0;
	let flowTarget = 0;
	let brightnessTarget = 0;
	let bassSlow = 0;
	let flowLevel = 0;
	let brightnessLevel = 0;
	let audioUpdatedAt = Number.NEGATIVE_INFINITY;
	let frame: number | undefined;
	let previousTime: number | undefined;
	let nextDrawTime: number | undefined;
	let dirty = true;
	let needsDraw = true;
	let current: BackgroundField | undefined;
	let target: BackgroundField | undefined;
	let scratch: BackgroundField | undefined;
	let currentDark = 0;
	let targetDark = 0;
	let elapsed = 0;
	let duration = 0;
	let transitionStart = 0;
	let transitionStagger = 0;
	let mix = 1;
	let theme: MusicThemeState | undefined;
	let pending: AbortController | undefined;
	let version = 0;
	let requested: { key: string; mode: MusicThemeState["mode"] } | undefined;
	const renderer = createMusicBackgroundRenderer(canvas, onAvailability);
	let observer: ResizeObserver | undefined;

	function resetClock() {
		previousTime = undefined;
		nextDrawTime = undefined;
	}

	function resetAudioEnergy() {
		bassTarget =
			flowTarget =
			brightnessTarget =
			bassSlow =
			flowLevel =
			brightnessLevel =
				0;
		audioUpdatedAt = Number.NEGATIVE_INFINITY;
	}

	function cancelFrame() {
		if (frame !== undefined) cancelAnimationFrame(frame);
		frame = undefined;
		resetClock();
	}

	function showFallback() {
		delete stage.dataset.bgWebgl;
		cancelFrame();
	}

	function onAvailability(available: boolean) {
		if (!available) {
			showFallback();
			return;
		}
		dirty = needsDraw = true;
		schedule();
	}

	function motionAllowed() {
		return motionEnabled && !reducedMotion.matches;
	}

	function speedTarget() {
		return motionAllowed() && playing && !buffering ? 1 : 0;
	}

	function schedule() {
		if (
			destroyed ||
			frame !== undefined ||
			document.hidden ||
			!renderer?.available ||
			!sized ||
			!target ||
			!(needsDraw || mix < 1 || velocity > 0 || speedTarget() > 0)
		)
			return;
		frame = requestAnimationFrame(render);
	}

	function render(now: number) {
		frame = undefined;
		if (!renderer?.available || document.hidden || !target || !current) {
			resetClock();
			return;
		}
		if (!motionAllowed()) {
			velocity = 0;
			if (!needsDraw && mix === 1) {
				resetClock();
				return;
			}
		}
		const interval = 1000 / (mobile.matches ? 24 : 30);
		const deadline = nextDrawTime ?? now;
		if (now < deadline) {
			schedule();
			return;
		}
		// Carry the late fraction forward instead of restarting at each RAF.
		nextDrawTime = now + interval - ((now - deadline) % interval);
		const delta =
			previousTime === undefined ? 0 : Math.max(0, now - previousTime);
		previousTime = now;
		const dt = Math.min(0.05, delta / 1000);
		const speed = speedTarget();
		const tau = speed > velocity ? 0.45 : 0.65;
		velocity += (speed - velocity) * (1 - Math.exp(-dt / tau));
		if (!speed && velocity < 0.002) velocity = 0;
		if (!speed || now - audioUpdatedAt > 400) {
			bassTarget = flowTarget = brightnessTarget = 0;
		}
		const bassTau = bassTarget > bassSlow ? 0.22 : 0.65;
		bassSlow += (bassTarget - bassSlow) * (1 - Math.exp(-dt / bassTau));
		const brightTau = brightnessTarget > brightnessLevel ? 0.18 : 0.55;
		brightnessLevel +=
			(brightnessTarget - brightnessLevel) * (1 - Math.exp(-dt / brightTau));
		flowLevel = flowTarget || flowLevel * Math.exp(-dt / 0.1);
		const energy = 0.4 * bassSlow + 0.6 * flowLevel;
		const motionSpeed = velocity * (1 + 0.3 * energy);
		const relax = motionAllowed() ? 1 - velocity : 0;
		const audioZoom = velocity * Math.max(0, (bassSlow - 0.12) / 0.88);
		const audioColor = velocity * Math.max(0, (brightnessLevel - 0.1) / 0.9);
		phaseA = (phaseA + (motionSpeed * dt * FULL_TURN) / 36) % FULL_TURN;
		phaseB = (phaseB + (motionSpeed * dt * FULL_TURN) / 21) % FULL_TURN;
		phaseC = (phaseC + (motionSpeed * dt * FULL_TURN) / 60) % FULL_TURN;
		if (mix < 1) {
			const transitionDelta = Math.min(
				120,
				delta,
				Math.max(0, now - transitionStart),
			);
			elapsed = Math.min(duration, elapsed + transitionDelta);
			mix = elapsed / duration;
		}
		if (dirty && !renderer.setFields(current, target)) {
			showFallback();
			return;
		}
		dirty = false;
		const dark =
			currentDark + (targetDark - currentDark) * easeBackgroundMix(mix);
		if (
			!renderer.draw(
				phaseA,
				phaseB,
				phaseC,
				mix,
				dark,
				mix < 1 ? transitionStagger : 0,
				relax,
				audioZoom,
				audioColor,
			)
		) {
			showFallback();
			return;
		}
		needsDraw = false;
		if (stage.dataset.bgWebgl !== "ready") stage.dataset.bgWebgl = "ready";
		schedule();
		if (frame === undefined) resetClock();
	}

	function snapTo(field: BackgroundField, dark: number) {
		current = target = field;
		currentDark = targetDark = dark;
		mix = 1;
		dirty = needsDraw = true;
	}

	function transitionTo(
		field: BackgroundField,
		dark: number,
		modeChanged: boolean,
	) {
		if (!modeChanged) resetAudioEnergy();
		if (reducedMotion.matches) {
			velocity = 0;
			cancelFrame();
			snapTo(field, dark);
			schedule();
			return;
		}
		if (!target || !current) {
			snapTo(field, dark);
			schedule();
			return;
		}
		if (mix < 1) {
			scratch = blendBackgroundFields(
				current,
				target,
				mix,
				scratch,
				transitionStagger,
			);
			current = scratch;
		} else {
			current = target;
		}
		currentDark += (targetDark - currentDark) * easeBackgroundMix(mix);
		target = field;
		targetDark = dark;
		duration = modeChanged ? 420 : 1000;
		transitionStagger = modeChanged ? 0 : 0.13;
		elapsed = 0;
		transitionStart = performance.now();
		mix = 0;
		dirty = needsDraw = true;
		schedule();
	}

	function requestField() {
		if (!renderer || destroyed || !theme) return;
		const key = themeEnabled ? theme.key : "";
		const mode = theme.mode;
		if (themeEnabled && theme.pending) {
			if (pending && (requested?.key !== key || requested.mode !== mode)) {
				pending.abort();
				pending = undefined;
				requested = undefined;
				version++;
			}
			return;
		}
		if (requested?.key === key && requested.mode === mode) return;
		pending?.abort();
		const controller = new AbortController();
		pending = controller;
		const request = ++version;
		requested = { key, mode };
		const neutral =
			!themeEnabled || !theme.palette
				? getComputedStyle(stage).backgroundColor
				: undefined;
		const dark = mode === "dark" ? 1 : 0;
		void buildBackgroundField(
			theme,
			themeEnabled,
			controller.signal,
			neutral,
		).then((field) => {
			if (destroyed || request !== version) return;
			pending = undefined;
			if (field)
				transitionTo(field, dark, Boolean(target && dark !== targetDark));
		});
	}

	function onMotionChange() {
		if (!motionAllowed()) {
			resetAudioEnergy();
			velocity = 0;
			if (reducedMotion.matches && mix < 1 && target) {
				cancelFrame();
				snapTo(target, targetDark);
			}
		}
		needsDraw = true;
		schedule();
	}

	if (renderer) {
		observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			const wasSized = sized;
			sized = width > 0 && height > 0;
			if (!sized) {
				showFallback();
				return;
			}
			if (!wasSized) needsDraw = true;
			const limit = mobile.matches ? 400_000 : 1_000_000;
			const scale = Math.min(
				devicePixelRatio,
				Math.sqrt(limit / (width * height)),
			);
			const w = Math.max(1, Math.floor(width * scale));
			const h = Math.max(1, Math.floor(height * scale));
			if (canvas.width !== w || canvas.height !== h) {
				canvas.width = w;
				canvas.height = h;
				needsDraw = true;
			}
			schedule();
		});
		observer.observe(canvas);
		reducedMotion.addEventListener("change", onMotionChange, {
			signal: listeners.signal,
		});
		document.addEventListener(
			"visibilitychange",
			() => {
				if (document.hidden) {
					resetAudioEnergy();
					cancelFrame();
				} else {
					needsDraw = true;
					schedule();
				}
			},
			{ signal: listeners.signal },
		);
	}

	return {
		setTheme(next) {
			if (next.key !== theme?.key) resetAudioEnergy();
			theme = next;
			requestField();
		},
		setThemeEnabled(enabled) {
			if (themeEnabled === enabled) return;
			themeEnabled = enabled;
			// A track without a cover and the site default can share an empty key.
			requested = undefined;
			requestField();
		},
		setMotionEnabled(enabled) {
			if (motionEnabled === enabled) return;
			motionEnabled = enabled;
			onMotionChange();
		},
		setPlayback(nextPlaying, nextBuffering) {
			playing = nextPlaying;
			buffering = nextBuffering;
			if (!playing || buffering) bassTarget = flowTarget = brightnessTarget = 0;
			schedule();
		},
		setAudioEnergy(bass, flow, brightness = 0) {
			if (destroyed || document.hidden || !speedTarget()) return;
			bassTarget = clampEnergy(bass);
			flowTarget = clampEnergy(flow);
			brightnessTarget = clampEnergy(brightness);
			audioUpdatedAt = performance.now();
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			resetAudioEnergy();
			pending?.abort();
			showFallback();
			listeners.abort();
			observer?.disconnect();
			renderer?.destroy();
		},
	};
}
