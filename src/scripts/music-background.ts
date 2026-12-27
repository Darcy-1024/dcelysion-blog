import {
	type BackgroundField,
	blendBackgroundFields,
	buildBackgroundField,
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
	destroy(): void;
}

const FULL_TURN = 2 * Math.PI;
const smootherstep = (t: number) => t * t * t * (t * (6 * t - 15) + 10);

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
	let velocity = 0;
	let frame: number | undefined;
	let previousTime: number | undefined;
	let dirty = true;
	let needsDraw = true;
	let current: BackgroundField | undefined;
	let target: BackgroundField | undefined;
	let scratch: BackgroundField | undefined;
	let currentDark = 0;
	let targetDark = 0;
	let elapsed = 0;
	let duration = 0;
	let mix = 1;
	let theme: MusicThemeState | undefined;
	let pending: AbortController | undefined;
	let version = 0;
	let requested: { key: string; mode: MusicThemeState["mode"] } | undefined;
	const renderer = createMusicBackgroundRenderer(canvas, onAvailability);
	let observer: ResizeObserver | undefined;

	function cancelFrame() {
		if (frame !== undefined) cancelAnimationFrame(frame);
		frame = undefined;
		previousTime = undefined;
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
			previousTime = undefined;
			return;
		}
		if (!motionAllowed()) {
			velocity = 0;
			if (!needsDraw && mix === 1) {
				previousTime = undefined;
				return;
			}
		}
		const delta =
			previousTime === undefined ? 0 : Math.max(0, now - previousTime);
		previousTime = now;
		const dt = Math.min(0.05, delta / 1000);
		const speed = speedTarget();
		const tau = speed > velocity ? 0.45 : 0.65;
		velocity += (speed - velocity) * (1 - Math.exp(-dt / tau));
		if (!speed && velocity < 0.002) velocity = 0;
		phaseA = (phaseA + (velocity * dt * FULL_TURN) / 36) % FULL_TURN;
		phaseB = (phaseB + (velocity * dt * FULL_TURN) / 21) % FULL_TURN;
		if (mix < 1) {
			elapsed = Math.min(duration, elapsed + delta);
			mix = smootherstep(elapsed / duration);
		}
		if (dirty && !renderer.setFields(current, target)) {
			showFallback();
			return;
		}
		dirty = false;
		const dark = currentDark + (targetDark - currentDark) * mix;
		if (!renderer.draw(phaseA, phaseB, mix, dark)) {
			showFallback();
			return;
		}
		needsDraw = false;
		if (stage.dataset.bgWebgl !== "ready") stage.dataset.bgWebgl = "ready";
		schedule();
		if (frame === undefined) previousTime = undefined;
	}

	function transitionTo(
		field: BackgroundField,
		dark: number,
		modeChanged: boolean,
	) {
		if (target && current) {
			if (mix < 1) {
				scratch = blendBackgroundFields(current, target, mix, scratch);
				current = scratch;
			} else {
				current = target;
			}
			currentDark += (targetDark - currentDark) * mix;
			duration = modeChanged ? 420 : 1000;
			elapsed = 0;
			mix = 0;
		} else {
			current = field;
			currentDark = dark;
		}
		target = field;
		targetDark = dark;
		dirty = needsDraw = true;
		previousTime = undefined;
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
			velocity = 0;
			if (!needsDraw && mix === 1) cancelFrame();
		}
		schedule();
	}

	if (renderer) {
		observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			sized = width > 0 && height > 0;
			if (!sized) {
				showFallback();
				return;
			}
			const limit = mobile.matches ? 550_000 : 1_600_000;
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
				if (document.hidden) cancelFrame();
				else schedule();
			},
			{ signal: listeners.signal },
		);
	}

	return {
		setTheme(next) {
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
			schedule();
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			pending?.abort();
			showFallback();
			listeners.abort();
			observer?.disconnect();
			renderer?.destroy();
		},
	};
}
