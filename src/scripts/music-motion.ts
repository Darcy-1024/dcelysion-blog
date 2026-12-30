import { fetchMedia } from "@/utils/media-client";
import {
	MUSIC_MOTION_CHANNELS,
	MUSIC_MOTION_HEADER_BYTES,
	MUSIC_MOTION_LEGACY_VERSION,
	MUSIC_MOTION_MAGIC,
	MUSIC_MOTION_SAMPLE_RATE,
	MUSIC_MOTION_VERSION,
	resolveMotionUrls,
} from "@/utils/music-motion-url";

type MusicManager = NonNullable<Window["__fireflyMusic"]>;

interface MotionData {
	sampleRate: number;
	frames: Uint8Array;
	flow: Float32Array;
	melody: Float32Array;
}

const [ENERGY, BASS, BODY, BRIGHTNESS, ONSET, FLOW] = [0, 1, 2, 3, 4, 5];
const PAUSE_FADE_MS = 350;
const SILENT_GAIN = 0.0005;
const CACHE_LIMIT = 24;
const POINTS = 96;
const COLOR_REFRESH_MS = 120;
const COMPACT_PANEL_QUERY =
	"(max-width: 760px) and (min-height: 501px), (max-width: 559px)";
const SLOW_FRAME_LIMIT = 6;
const FRAME_RECOVERY_MS = 500;
const MELODY_WINDOW = Float32Array.from({ length: POINTS }, (_, i) =>
	i === 0 || i === POINTS - 1
		? 0
		: Math.sin(Math.PI * (i / (POINTS - 1))) ** 1.35,
);
const MELODY_Y = new Float32Array(POINTS);
const cache = new Map<string, MotionData>();

function isAudible(state: ReturnType<MusicManager["getState"]>) {
	return (
		state.isPlaying && !state.isBuffering && !state.isMuted && state.volume > 0
	);
}

function readMotion(
	buffer: ArrayBuffer,
	expectedVersion: number,
): MotionData | undefined {
	if (buffer.byteLength < MUSIC_MOTION_HEADER_BYTES) return;
	const header = new DataView(buffer);
	const version = header.getUint8(4);
	const sampleRate = header.getUint16(6, true);
	const frameCount = header.getUint32(8, true);
	const durationMs = header.getUint32(12, true);
	if (
		String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !==
			MUSIC_MOTION_MAGIC ||
		version !== expectedVersion ||
		header.getUint8(5) !== MUSIC_MOTION_CHANNELS ||
		sampleRate !==
			(version === MUSIC_MOTION_VERSION ? MUSIC_MOTION_SAMPLE_RATE : 20) ||
		!frameCount ||
		!durationMs ||
		Math.abs(frameCount - (durationMs * sampleRate) / 1000) >
			Math.max(1.02, sampleRate * 0.02) ||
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

	const radius = sampleRate;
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
	return { sampleRate, frames, flow, melody };
}

async function loadMotion(url: string, signal: AbortSignal) {
	for (const candidate of resolveMotionUrls(url, import.meta.env.DEV)) {
		if (signal.aborted) return;
		try {
			const response = await fetchMedia(candidate, signal);
			const expectedVersion = candidate.endsWith(
				`.v${MUSIC_MOTION_VERSION}.bin`,
			)
				? MUSIC_MOTION_VERSION
				: MUSIC_MOTION_LEGACY_VERSION;
			const data = readMotion(await response.arrayBuffer(), expectedVersion);
			if (data) return data;
		} catch {
			// A missing or unreadable sidecar leaves the player on its CSS fallback.
		}
	}
}

function sample(data: MotionData, time: number, channel: number) {
	const position = Math.min(
		data.flow.length - 1,
		Math.max(0, time * data.sampleRate),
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

function sampleMelodyCubic(melody: Float32Array, position: number) {
	const last = melody.length - 1;
	const i1 = Math.floor(position);
	const t = position - i1;
	const p0 = melody[Math.max(0, i1 - 1)];
	const p1 = melody[i1];
	const p2 = melody[Math.min(last, i1 + 1)];
	const p3 = melody[Math.min(last, i1 + 2)];
	const t2 = t * t;
	const t3 = t2 * t;
	return (
		0.5 *
		(2 * p1 +
			(-p0 + p2) * t +
			(2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
			(-p0 + 3 * p1 - 3 * p2 + p3) * t3)
	);
}

function createMelodyCanvas(
	wrap: HTMLElement | null,
	canvas: HTMLCanvasElement | null,
) {
	const ctx = canvas?.getContext("2d");
	if (!wrap || !canvas || !ctx) return null;

	let width = 0;
	let height = 0;
	let dpr = 1;
	let fadeMask: CanvasGradient | null = null;
	let strokeColor = "";
	let lastColorCheck = Number.NEGATIVE_INFINITY;
	let lastWasBaseline = false;
	let wasVisible = false;

	const refreshColor = (next: string, now: number) => {
		lastColorCheck = now;
		if (next && next !== strokeColor) {
			strokeColor = next;
			lastWasBaseline = false;
		}
	};

	const resize = (nextW: number, nextH: number) => {
		const nextDpr = Math.min(window.devicePixelRatio || 1, 3);
		if (width === nextW && height === nextH && dpr === nextDpr) return false;
		width = nextW;
		height = nextH;
		dpr = nextDpr;
		const pxW = Math.max(1, Math.round(width * dpr));
		const pxH = Math.max(1, Math.round(height * dpr));
		if (canvas.width !== pxW) canvas.width = pxW;
		if (canvas.height !== pxH) canvas.height = pxH;
		fadeMask = ctx.createLinearGradient(0, 0, width, 0);
		fadeMask.addColorStop(0, "rgba(0, 0, 0, 0)");
		fadeMask.addColorStop(0.32, "rgba(0, 0, 0, 0.64)");
		fadeMask.addColorStop(0.52, "rgba(0, 0, 0, 1)");
		fadeMask.addColorStop(0.72, "rgba(0, 0, 0, 0.64)");
		fadeMask.addColorStop(1, "rgba(0, 0, 0, 0)");
		return true;
	};

	const draw = (
		data: MotionData | undefined,
		time: number | undefined,
		gain: number,
		hidden: boolean,
		defer: boolean,
		forceColor: boolean,
	) => {
		if (hidden) {
			wasVisible = false;
			return false;
		}
		const isBaseline = !data || time === undefined || gain < 0.01;
		const needImmediateRedraw =
			!wasVisible || forceColor || isBaseline !== lastWasBaseline;
		if (defer && !needImmediateRedraw) return true;

		const style = getComputedStyle(wrap);
		if (style.display === "none" || style.visibility !== "visible") {
			wasVisible = false;
			return false;
		}
		const rect = wrap.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) {
			wasVisible = false;
			return false;
		}
		const resized = resize(rect.width, rect.height);
		if (!fadeMask) return false;
		const force = !wasVisible || resized || forceColor;
		wasVisible = true;

		const now = performance.now();
		if (force || !strokeColor || now - lastColorCheck >= COLOR_REFRESH_MS) {
			refreshColor(style.color, now);
		}
		if (isBaseline && lastWasBaseline && !force) return true;
		lastWasBaseline = isBaseline;

		ctx.save();
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, width, height);

		const midY = height / 2;
		const scaleY = height / 28;
		ctx.beginPath();
		if (isBaseline) {
			ctx.moveTo(0, midY);
			ctx.lineTo(width, midY);
		} else {
			const { melody, sampleRate } = data;
			const last = melody.length - 1;
			const stepX = width / (POINTS - 1);
			for (let i = 0; i < POINTS; i++) {
				const ratio = i / (POINTS - 1);
				const t = time - 1.6 + ratio * 3.5;
				const position = Math.min(last, Math.max(0, t * sampleRate));
				const displacement = sampleMelodyCubic(melody, position);
				MELODY_Y[i] = midY - displacement * gain * MELODY_WINDOW[i] * scaleY;
			}
			ctx.moveTo(0, midY);
			for (let i = 1; i < POINTS - 1; i++) {
				const x = i * stepX;
				const midX = (i + 0.5) * stepX;
				ctx.quadraticCurveTo(
					x,
					MELODY_Y[i],
					midX,
					(MELODY_Y[i] + MELODY_Y[i + 1]) / 2,
				);
			}
			ctx.lineTo(width, midY);
		}

		ctx.strokeStyle = strokeColor || "#ffffff";
		ctx.lineWidth = 1.35;
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		ctx.stroke();

		ctx.globalCompositeOperation = "destination-in";
		ctx.fillStyle = fadeMask;
		ctx.fillRect(0, 0, width, height);
		ctx.restore();
		return true;
	};

	return draw;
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
	const melodyWrap = root.querySelector<HTMLElement>(".am-melody-wrap");
	const melodyCanvasEl = root.querySelector<HTMLCanvasElement>(
		"[data-melody-canvas]",
	);
	const glow = root.querySelector<HTMLElement>(".am-artwork-glow");
	const progress = root.querySelector<HTMLElement>(
		"[data-vinyl-progress-wrap]",
	);
	const listeners = new AbortController();
	const compactPanel = matchMedia(COMPACT_PANEL_QUERY);
	const drawMelody = createMelodyCanvas(melodyWrap, melodyCanvasEl);
	const values = new Float32Array(6);
	const writtenValues = new WeakMap<HTMLElement, Map<string, string>>();
	const writtenActive = new WeakMap<HTMLElement, boolean>();
	let eq: HTMLElement | null = null;
	let activeEq: HTMLElement | null = null;
	let request: AbortController | undefined;
	let url: string | undefined;
	let index = -1;
	let data: MotionData | undefined;
	let frame = 0;
	let lastFrame: number | undefined;
	let frameBudget = 1000 / 60;
	let lastInterval = 0;
	let lastRenderCost = 0;
	let slowFrames = 0;
	let stableSlowFrames = 0;
	let healthySince: number | undefined;
	let underLoad = false;
	let deferredWave = false;
	let time: number | undefined;
	let clockRaw = Number.NaN;
	let clockAnchor = 0;
	let clockPerf = 0;
	let clockLast = Number.NaN;
	let gain = 0;
	let visualsActive = false;
	let visualEnvelope = 1;
	let wasPlaying = false;
	let pauseAt = Number.NEGATIVE_INFINITY;

	function resetClock() {
		clockRaw = Number.NaN;
		clockAnchor = 0;
		clockPerf = 0;
		clockLast = Number.NaN;
	}

	function sampleMotionClock(raw: number, now: number) {
		if (Number.isNaN(clockRaw)) {
			clockRaw = raw;
			clockAnchor = raw;
			clockPerf = now;
			clockLast = raw;
			return raw;
		}
		if (raw !== clockRaw) {
			const predicted = clockAnchor + (now - clockPerf) / 1000;
			const drift = raw - predicted;
			clockRaw = raw;
			clockAnchor = Math.abs(drift) > 0.15 ? raw : predicted + drift * 0.35;
			clockPerf = now;
		}
		const estimated = Math.min(
			clockAnchor + (now - clockPerf) / 1000,
			clockRaw + 0.15,
		);
		const monotonic = Number.isNaN(clockLast)
			? estimated
			: Math.max(clockLast, estimated);
		clockLast = monotonic;
		return monotonic;
	}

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

	function refreshDecorations(deferWave = false, forceColor = false) {
		const tab = deck.dataset.activeTab;
		const panelCoversArtwork =
			compactPanel.matches && (tab === "queue" || tab === "lyrics");
		const outputGain = gain * visualEnvelope;
		const melodyVisible = drawMelody?.(
			data,
			time,
			outputGain,
			document.hidden || panelCoversArtwork || !isEnabled,
			deferWave,
			forceColor,
		);
		if (document.hidden) return;
		if (melodyVisible) {
			setMotionValue(melodyWrap, "--am-motion-presence", outputGain);
		}
		const bass = values[BASS] * visualEnvelope;
		if (!panelCoversArtwork) {
			setMotionValue(
				glow,
				"--am-motion-energy",
				values[ENERGY] * visualEnvelope,
			);
			setMotionValue(glow, "--am-motion-bass", bass);
			setMotionValue(glow, "--am-motion-onset", values[ONSET] * visualEnvelope);
		}
		if (tab === "queue") {
			if (activeEq !== eq) setMotionActive(activeEq, false);
			setMotionValue(eq, "--am-motion-bass", bass);
			setMotionValue(eq, "--am-motion-body", values[BODY] * visualEnvelope);
			setMotionValue(
				eq,
				"--am-motion-brightness",
				values[BRIGHTNESS] * visualEnvelope,
			);
			setMotionActive(eq, visualsActive);
			activeEq = visualsActive ? eq : null;
		}
		setMotionActive(deck, visualsActive);
	}

	function writeVisuals(active: boolean, envelope = 1, deferWave = false) {
		visualsActive = active;
		visualEnvelope = envelope;
		refreshDecorations(deferWave);
		onEnergy?.(
			active ? values[BASS] * envelope : 0,
			active ? values[FLOW] * envelope : 0,
			active ? values[BRIGHTNESS] * envelope : 0,
		);
	}

	function reset(active = false) {
		time = undefined;
		resetClock();
		gain = 0;
		values.fill(0);
		writeVisuals(active);
	}

	function stopFrame() {
		if (frame) cancelAnimationFrame(frame);
		frame = 0;
		lastFrame = undefined;
		frameBudget = 1000 / 60;
		lastInterval = lastRenderCost = slowFrames = stableSlowFrames = 0;
		healthySince = undefined;
		underLoad = deferredWave = false;
		resetClock();
		watchIdleMelody();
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
			idleMelodyObserver.disconnect();
			frame = requestAnimationFrame(render);
		}
	}

	function shouldDeferWave(now: number, interval: number) {
		if (interval <= 0 || interval > 250) {
			// A suspended frame provides no information about the display cadence.
			lastInterval = slowFrames = stableSlowFrames = 0;
			healthySince = undefined;
		} else if (interval > Math.max(frameBudget * 1.55, frameBudget + 2)) {
			healthySince = undefined;
			slowFrames++;
			// A regular lower cadence with spare render time can be a refresh switch.
			const cadenceChanged =
				interval < 45 &&
				lastRenderCost < frameBudget * 0.55 &&
				Math.abs(interval - lastInterval) < Math.max(1, interval * 0.12);
			stableSlowFrames = cadenceChanged ? stableSlowFrames + 1 : 0;
			if (stableSlowFrames >= 3) {
				frameBudget = interval;
				slowFrames = stableSlowFrames = 0;
			} else if (slowFrames >= SLOW_FRAME_LIMIT) {
				underLoad = true;
			}
			lastInterval = interval;
		} else {
			const weight = interval < frameBudget ? 0.35 : 0.08;
			frameBudget = Math.max(
				1000 / 240,
				frameBudget + (interval - frameBudget) * weight,
			);
			lastInterval = interval;
			slowFrames = stableSlowFrames = 0;
			healthySince ??= now;
			if (now - healthySince >= FRAME_RECOVERY_MS) underLoad = false;
		}
		deferredWave = underLoad && !deferredWave;
		return deferredWave;
	}

	function render(now: number) {
		frame = 0;
		if (!isEnabled || !data || document.hidden || reducedMotion.matches) return;
		const renderStarted = performance.now();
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
		const elapsed = Math.max(0, now - (lastFrame ?? now));
		const deferWave = shouldDeferWave(now, elapsed);
		lastFrame = now;

		const scrubbing = progress?.dataset.scrubbing === "true";
		const currentTime = state.currentTime;
		if (
			audible &&
			Number.isFinite(currentTime) &&
			(!scrubbing || time === undefined)
		) {
			const jumped =
				Number.isFinite(clockRaw) &&
				(currentTime < clockRaw - 0.05 ||
					currentTime - clockRaw >
						Math.max(0.25, (now - clockPerf) / 1000 + 0.18));
			if (jumped) {
				values.fill(0);
				gain = 0;
				resetClock();
			}
			time = sampleMotionClock(currentTime, now);
		} else {
			resetClock();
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
		writeVisuals(true, pauseGain, deferWave);
		lastRenderCost = performance.now() - renderStarted;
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
				.catch(() => {})
				.finally(() => {
					if (request === pending) request = undefined;
				});
		}
		schedule(isAudible(state));
	}

	function onVisibility() {
		if (document.hidden) {
			stopFrame();
			reset();
		} else {
			sync();
			refreshDecorations();
		}
	}

	function watchIdleMelody() {
		if (!melodyWrap || listeners.signal.aborted) return;
		idleMelodyObserver.observe(melodyWrap, {
			attributeFilter: ["class", "hidden", "style"],
		});
	}

	const idleMelodyObserver = new MutationObserver(() => refreshDecorations());
	const tabObserver = new MutationObserver(() => refreshDecorations());
	tabObserver.observe(deck, { attributeFilter: ["data-active-tab"] });
	const resizeObserver =
		melodyWrap && typeof ResizeObserver !== "undefined"
			? new ResizeObserver(() => {
					if (!frame) refreshDecorations();
				})
			: null;
	if (melodyWrap) resizeObserver?.observe(melodyWrap);

	const { signal } = listeners;
	if (drawMelody) {
		const themeObserver = new MutationObserver(() =>
			refreshDecorations(false, true),
		);
		themeObserver.observe(deck, {
			attributeFilter: ["style", "data-theme-enabled"],
		});
		themeObserver.observe(document.documentElement, {
			attributeFilter: ["class"],
		});
		signal.addEventListener("abort", () => themeObserver.disconnect(), {
			once: true,
		});
	}
	compactPanel.addEventListener("change", () => refreshDecorations(), {
		signal,
	});
	window.addEventListener(
		"resize",
		() => {
			if (!frame) refreshDecorations();
		},
		{ signal },
	);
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
	watchIdleMelody();
	sync();
	refreshDecorations();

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
				refreshDecorations();
			}
		},
		destroy() {
			listeners.abort();
			idleMelodyObserver.disconnect();
			tabObserver.disconnect();
			resizeObserver?.disconnect();
			request?.abort();
			request = undefined;
			stopFrame();
			reset();
		},
	};
}
