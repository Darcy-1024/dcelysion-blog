import { fetchMedia } from "@/utils/media-client";
import {
	MUSIC_MOTION_CHANNELS,
	MUSIC_MOTION_HEADER_BYTES,
	MUSIC_MOTION_MAGIC,
	MUSIC_MOTION_SAMPLE_RATE,
	MUSIC_MOTION_VERSION,
	resolveMotionUrls,
} from "@/utils/music-motion-url";

type MusicManager = NonNullable<Window["__fireflyMusic"]>;

interface MotionData {
	frames: Uint8Array;
	flow: Float32Array;
	melody: Float32Array;
}

const [ENERGY, BASS, BODY, BRIGHTNESS, ONSET, FLOW] = [0, 1, 2, 3, 4, 5];
const BASELINE = "M0 14H320";
const PAUSE_FADE_MS = 350;
const SILENT_GAIN = 0.0005;
const CACHE_LIMIT = 24;
const POINTS = 56;
const MELODY_STEP = 320 / (POINTS - 1);
const MELODY_WINDOW = Array.from({ length: POINTS }, (_, i) =>
	i === 0 || i === POINTS - 1
		? 0
		: Math.sin(Math.PI * (i / (POINTS - 1))) ** 1.35,
);
const MELODY_X = Array.from({ length: POINTS }, (_, i) => ({
	x: (i * MELODY_STEP).toFixed(1),
	midX: ((i + 0.5) * MELODY_STEP).toFixed(1),
}));
const cache = new Map<string, MotionData>();

function isAudible(state: ReturnType<MusicManager["getState"]>) {
	return (
		state.isPlaying && !state.isBuffering && !state.isMuted && state.volume > 0
	);
}

function readMotion(buffer: ArrayBuffer): MotionData | undefined {
	if (buffer.byteLength < MUSIC_MOTION_HEADER_BYTES) return;
	const header = new DataView(buffer);
	const frameCount = header.getUint32(8, true);
	const durationMs = header.getUint32(12, true);
	if (
		String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !==
			MUSIC_MOTION_MAGIC ||
		header.getUint8(4) !== MUSIC_MOTION_VERSION ||
		header.getUint8(5) !== MUSIC_MOTION_CHANNELS ||
		header.getUint16(6, true) !== MUSIC_MOTION_SAMPLE_RATE ||
		!frameCount ||
		!durationMs ||
		Math.abs(frameCount - (durationMs * MUSIC_MOTION_SAMPLE_RATE) / 1000) >
			1.02 ||
		buffer.byteLength !==
			MUSIC_MOTION_HEADER_BYTES + frameCount * MUSIC_MOTION_CHANNELS
	) {
		return;
	}

	const frames = new Uint8Array(buffer, MUSIC_MOTION_HEADER_BYTES);
	const flow = new Float32Array(frameCount);
	const melody = new Float32Array(frameCount);
	const signal = new Float64Array(frameCount);
	const activity = new Float32Array(frameCount);
	for (let i = 0; i < frameCount; i++) {
		const offset = i * MUSIC_MOTION_CHANNELS;
		const energy = frames[offset + ENERGY] / 255;
		const bass = frames[offset + BASS] / 255;
		const body = frames[offset + BODY] / 255;
		const brightness = frames[offset + BRIGHTNESS] / 255;
		const onset = frames[offset + ONSET] / 255;
		signal[i] = 13 * body + 6 * onset + 4 * brightness + 3 * bass;
		const level = Math.max(energy, body, bass);
		const fade = Math.min(1, Math.max(0, (level - 0.02) / 0.08));
		activity[i] = fade * fade * (3 - 2 * fade);
	}

	const radius = MUSIC_MOTION_SAMPLE_RATE;
	const weight = (frame: number) => {
		const offset = frame * MUSIC_MOTION_CHANNELS;
		return (
			(0.65 * frames[offset + ENERGY] + 0.35 * frames[offset + BODY]) / 255
		);
	};
	const activeMagnitudes: number[] = [];
	let flowSum = 0;
	let signalSum = 0;
	let start = 0;
	let end = 0;
	for (let i = 0; i < frameCount; i++) {
		while (end < frameCount && end <= i + radius) {
			flowSum += weight(end);
			signalSum += signal[end];
			end++;
		}
		while (start < i - radius) {
			flowSum -= weight(start);
			signalSum -= signal[start];
			start++;
		}
		const windowLength = end - start;
		flow[i] = flowSum / windowLength;
		const detail = signal[i] - signalSum / windowLength;
		const gate = activity[i];
		melody[i] = gate === 0 ? 0 : detail * (0.45 + 0.55 * flow[i]) * gate;
		if (gate >= 0.5) activeMagnitudes.push(Math.abs(melody[i]));
	}

	let trackGain = 1;
	if (activeMagnitudes.length >= 8) {
		activeMagnitudes.sort((a, b) => a - b);
		const p90 = activeMagnitudes[Math.ceil(0.9 * activeMagnitudes.length) - 1];
		if (p90 >= 1e-4) {
			trackGain = Math.min(3.0, Math.max(1.45, 5.2 / Math.max(p90, 0.1)));
		}
	}
	for (let i = 0; i < frameCount; i++) {
		melody[i] = 12.5 * Math.tanh((melody[i] * trackGain) / 12.5);
	}
	return { frames, flow, melody };
}

async function loadMotion(url: string, signal: AbortSignal) {
	for (const candidate of resolveMotionUrls(url, import.meta.env.DEV)) {
		if (signal.aborted) return;
		try {
			const response = await fetchMedia(candidate, signal);
			const data = readMotion(await response.arrayBuffer());
			if (data) return data;
		} catch {
			// A missing or unreadable sidecar leaves the player on its CSS fallback.
		}
	}
}

function sample(data: MotionData, time: number, channel: number) {
	const position = Math.min(
		data.flow.length - 1,
		Math.max(0, time * MUSIC_MOTION_SAMPLE_RATE),
	);
	const index = Math.floor(position);
	const next = Math.min(index + 1, data.flow.length - 1);
	const mix = position - index;
	if (channel === FLOW)
		return data.flow[index] + (data.flow[next] - data.flow[index]) * mix;
	const left = data.frames[index * MUSIC_MOTION_CHANNELS + channel];
	const right = data.frames[next * MUSIC_MOTION_CHANNELS + channel];
	return (left + (right - left) * mix) / 255;
}

function melodyPath(data: MotionData, time: number, gain: number) {
	if (gain < 0.01) return BASELINE;
	const { melody } = data;
	const last = melody.length - 1;
	const points = [];
	for (let i = 0; i < POINTS; i++) {
		const ratio = i / (POINTS - 1);
		const t = time - 1.6 + ratio * 3.5;
		const position = Math.min(last, Math.max(0, t * MUSIC_MOTION_SAMPLE_RATE));
		const index = Math.floor(position);
		const displacement =
			melody[index] +
			(melody[Math.min(index + 1, last)] - melody[index]) * (position - index);
		points.push(14 - displacement * gain * MELODY_WINDOW[i]);
	}

	let path = "M0 14";
	for (let i = 1; i < POINTS - 1; i++) {
		const { x, midX } = MELODY_X[i];
		path += `Q${x} ${points[i].toFixed(2)} ${midX} ${((points[i] + points[i + 1]) / 2).toFixed(2)}`;
	}
	return `${path}T320 14`;
}

export interface MusicMotionController {
	setEnabled: (enabled: boolean) => void;
	destroy: () => void;
}

export function bindMusicMotion({
	root,
	deck,
	manager,
	reducedMotion,
	enabled = true,
	onEnergy,
}: {
	root: HTMLElement;
	deck: HTMLElement;
	manager: MusicManager;
	reducedMotion: MediaQueryList;
	enabled?: boolean;
	onEnergy?: (bass: number, flow: number, brightness: number) => void;
}): MusicMotionController {
	let isEnabled = enabled;
	const melody = root.querySelector<SVGPathElement>(".am-melody-wrap path");
	const melodyWrap = root.querySelector<HTMLElement>(".am-melody-wrap");
	const glow = root.querySelector<HTMLElement>(".am-artwork-glow");
	const progress = root.querySelector<HTMLElement>(
		"[data-vinyl-progress-wrap]",
	);
	const smallScreen = matchMedia("(max-width: 760px)");
	const listeners = new AbortController();
	const values = new Float32Array(6);
	const writtenValues = new WeakMap<HTMLElement, Map<string, string>>();
	const writtenActive = new WeakMap<HTMLElement, boolean>();
	let writtenPath: string | undefined;
	let eq: HTMLElement | null = null;
	let request: AbortController | undefined;
	let url: string | undefined;
	let index = -1;
	let data: MotionData | undefined;
	let frame = 0;
	let lastFrame = 0;
	let nextFrame = 0;
	let time: number | undefined;
	let gain = 0;
	let visualsActive = false;
	let wasPlaying = false;
	let pauseAt = Number.NEGATIVE_INFINITY;

	function setMotionValue(
		element: HTMLElement | null,
		property: string,
		value: number,
	) {
		if (!element) return;
		let properties = writtenValues.get(element);
		if (!properties) {
			properties = new Map();
			writtenValues.set(element, properties);
		}
		const serialized = value.toFixed(3);
		if (properties.get(property) === serialized) return;
		element.style.setProperty(property, serialized);
		properties.set(property, serialized);
	}

	function setMotionActive(element: HTMLElement | null, active: boolean) {
		if (!element || writtenActive.get(element) === active) return;
		if (active) element.dataset.motionActive = "true";
		else delete element.dataset.motionActive;
		writtenActive.set(element, active);
	}

	function writeVisuals(active: boolean, envelope = 1) {
		visualsActive = active;
		const outputGain = gain * envelope;
		const bass = values[BASS] * envelope;
		const brightness = values[BRIGHTNESS] * envelope;
		setMotionValue(glow, "--am-motion-energy", values[ENERGY] * envelope);
		setMotionValue(glow, "--am-motion-bass", bass);
		setMotionValue(glow, "--am-motion-onset", values[ONSET] * envelope);
		setMotionValue(eq, "--am-motion-bass", bass);
		setMotionValue(eq, "--am-motion-body", values[BODY] * envelope);
		setMotionValue(eq, "--am-motion-brightness", brightness);
		setMotionValue(melodyWrap, "--am-motion-presence", outputGain);
		if (melody) {
			const path =
				data && time !== undefined && outputGain >= 0.01
					? melodyPath(data, time, outputGain)
					: BASELINE;
			if (path !== writtenPath) {
				melody.setAttribute("d", path);
				writtenPath = path;
			}
		}
		setMotionActive(deck, active);
		setMotionActive(eq, active);
		onEnergy?.(
			active ? bass : 0,
			active ? values[FLOW] * envelope : 0,
			active ? brightness : 0,
		);
	}

	function reset(active = false) {
		time = undefined;
		gain = 0;
		values.fill(0);
		writeVisuals(active);
	}

	function stopFrame() {
		if (frame) cancelAnimationFrame(frame);
		frame = lastFrame = nextFrame = 0;
	}

	function schedule(audible: boolean) {
		if (
			!frame &&
			isEnabled &&
			data &&
			!document.hidden &&
			!reducedMotion.matches &&
			(audible || visualsActive)
		) {
			frame = requestAnimationFrame(render);
		}
	}

	function render(now: number) {
		frame = 0;
		if (!isEnabled || !data || document.hidden || reducedMotion.matches) return;
		const state = manager.getState();
		if (state.track?.url !== url || state.currentIndex !== index) {
			sync();
			return;
		}
		if (!state.isPlaying && now >= pauseAt + PAUSE_FADE_MS) {
			reset();
			stopFrame();
			return;
		}
		const audible = isAudible(state);
		if (now >= nextFrame - 0.1) {
			const interval = 1000 / (smallScreen.matches ? 24 : 30);
			const elapsed = lastFrame ? now - lastFrame : interval;
			nextFrame =
				nextFrame && now - nextFrame < interval
					? nextFrame + interval
					: now + interval;
			lastFrame = now;

			const scrubbing = progress?.dataset.scrubbing === "true";
			const currentTime = state.currentTime;
			if (
				audible &&
				Number.isFinite(currentTime) &&
				(!scrubbing || time === undefined)
			) {
				if (
					time !== undefined &&
					(currentTime < time - 0.02 ||
						currentTime - time > elapsed / 1000 + 0.18)
				) {
					values.fill(0);
					gain = 0;
				}
				time = currentTime;
			}

			const pauseGain = state.isPlaying
				? 1
				: Math.max(0, 1 - (now - pauseAt) / PAUSE_FADE_MS);
			if (state.isPlaying) {
				gain += ((audible ? 1 : 0) - gain) * (1 - Math.exp(-elapsed / 95));
				for (let channel = ENERGY; channel <= FLOW; channel++) {
					const target =
						audible && time !== undefined ? sample(data, time, channel) : 0;
					const smoothing =
						channel === FLOW ? 700 : channel === BRIGHTNESS ? 120 : 65;
					values[channel] +=
						(target - values[channel]) * (1 - Math.exp(-elapsed / smoothing));
				}
			}
			if (
				!audible &&
				gain * pauseGain < SILENT_GAIN &&
				values.every((value) => value * pauseGain < SILENT_GAIN)
			) {
				reset();
				stopFrame();
				return;
			}
			writeVisuals(true, pauseGain);
		}
		schedule(audible);
	}

	function sync() {
		const state = manager.getState();
		if (wasPlaying && !state.isPlaying) pauseAt = performance.now();
		wasPlaying = state.isPlaying;
		const nextUrl = state.track?.url;
		if (
			nextUrl !== url ||
			state.currentIndex !== index ||
			reducedMotion.matches ||
			!isEnabled
		) {
			request?.abort();
			request = undefined;
			stopFrame();
			reset();
			url = nextUrl;
			index = state.currentIndex;
			const nextEq = root.querySelector<HTMLElement>(
				`[data-vinyl-track-row][data-index="${index}"] .am-eq-bars`,
			);
			if (nextEq !== eq) {
				eq = nextEq;
				writeVisuals(false);
			}
			data = url ? cache.get(url) : undefined;
		}
		if (!isEnabled || reducedMotion.matches || document.hidden) return;
		if (url && !data && !request) {
			const trackUrl = url;
			const pending = new AbortController();
			request = pending;
			void loadMotion(trackUrl, pending.signal)
				.then((loaded) => {
					if (
						!loaded ||
						pending.signal.aborted ||
						manager.getState().track?.url !== trackUrl
					)
						return;
					cache.set(trackUrl, loaded);
					if (cache.size > CACHE_LIMIT) {
						const oldest = cache.keys().next();
						if (!oldest.done) cache.delete(oldest.value);
					}
					data = loaded;
					schedule(isAudible(manager.getState()));
				})
				.catch(() => {});
		}
		schedule(isAudible(state));
	}

	function onVisibility() {
		if (document.hidden) {
			stopFrame();
			reset();
		} else sync();
	}

	const { signal } = listeners;
	for (const event of [
		"fm:init",
		"fm:track",
		"fm:play-state",
		"fm:buffering",
		"fm:volume",
	]) {
		window.addEventListener(event, sync, { signal });
	}
	document.addEventListener("visibilitychange", onVisibility, { signal });
	reducedMotion.addEventListener("change", sync, { signal });
	sync();

	return {
		setEnabled(next: boolean) {
			if (isEnabled === next) return;
			isEnabled = next;
			if (!next) {
				request?.abort();
				request = undefined;
				stopFrame();
				reset();
			} else {
				sync();
			}
		},
		destroy() {
			listeners.abort();
			request?.abort();
			request = undefined;
			stopFrame();
			reset();
		},
	};
}
