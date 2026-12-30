import { spawn } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { musicManifestSchema } from "../src/config/contracts/manifests";
import {
	MUSIC_MOTION_CHANNELS,
	MUSIC_MOTION_HEADER_BYTES,
	MUSIC_MOTION_MAGIC,
	MUSIC_MOTION_SAMPLE_RATE,
	MUSIC_MOTION_VERSION,
	motionFilenameFromTrackUrl,
} from "../src/utils/music-motion-url";

const ANALYSIS_SAMPLE_RATE = 22050;
const FFT_SIZE = 2048;
const HOP_SIZE = 256;
const HALF_FFT = FFT_SIZE >> 1;
const BIN_HZ = ANALYSIS_SAMPLE_RATE / FFT_SIZE;

const manifestPath = fileURLToPath(
	new URL("../src/config/manifests/music.json", import.meta.url),
);
const defaultOutDir = fileURLToPath(
	new URL("../public/assets/music/motion", import.meta.url),
);

interface CliOptions {
	force: boolean;
	concurrency: number;
	outDir: string;
	limit: number | null;
}

function parseArgs(argv: string[]): CliOptions {
	let force = false;
	let concurrency = Math.max(1, Math.min(4, cpus().length));
	let outDir = defaultOutDir;
	let limit: number | null = null;

	for (const arg of argv) {
		if (arg === "--force") {
			force = true;
		} else if (arg.startsWith("--concurrency=")) {
			const val = Number.parseInt(arg.slice("--concurrency=".length), 10);
			if (Number.isFinite(val) && val > 0) concurrency = val;
		} else if (arg.startsWith("--out=")) {
			outDir = resolve(arg.slice("--out=".length));
		} else if (arg.startsWith("--limit=")) {
			const val = Number.parseInt(arg.slice("--limit=".length), 10);
			if (Number.isFinite(val) && val > 0) limit = val;
		}
	}

	return { force, concurrency, outDir, limit };
}

// ── Precomputed Radix-2 FFT tables ──────────────────────────────────────────

const HANN_WINDOW = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
	HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
}

const BIT_REV = new Uint32Array(FFT_SIZE);
{
	const bits = Math.log2(FFT_SIZE);
	for (let i = 0; i < FFT_SIZE; i++) {
		let x = i;
		let rev = 0;
		for (let b = 0; b < bits; b++) {
			rev = (rev << 1) | (x & 1);
			x >>= 1;
		}
		BIT_REV[i] = rev;
	}
}

const COS_TABLE = new Float32Array(HALF_FFT);
const SIN_TABLE = new Float32Array(HALF_FFT);
for (let i = 0; i < HALF_FFT; i++) {
	const angle = (-2 * Math.PI * i) / FFT_SIZE;
	COS_TABLE[i] = Math.cos(angle);
	SIN_TABLE[i] = Math.sin(angle);
}

const LOG2_FREQ = new Float32Array(HALF_FFT + 1);
for (let k = 1; k <= HALF_FFT; k++) {
	LOG2_FREQ[k] = Math.log2(k * BIN_HZ);
}

function fftInPlace(re: Float32Array, im: Float32Array): void {
	for (let i = 0; i < FFT_SIZE; i++) {
		const j = BIT_REV[i];
		if (j > i) {
			const tr = re[i];
			re[i] = re[j];
			re[j] = tr;
			const ti = im[i];
			im[i] = im[j];
			im[j] = ti;
		}
	}

	for (let len = 2; len <= FFT_SIZE; len <<= 1) {
		const half = len >> 1;
		const step = FFT_SIZE / len;
		for (let start = 0; start < FFT_SIZE; start += len) {
			let twiddle = 0;
			for (let k = 0; k < half; k++) {
				const wr = COS_TABLE[twiddle];
				const wi = SIN_TABLE[twiddle];
				const i1 = start + k;
				const i2 = i1 + half;
				const tr = wr * re[i2] - wi * im[i2];
				const ti = wr * im[i2] + wi * re[i2];
				re[i2] = re[i1] - tr;
				im[i2] = im[i1] - ti;
				re[i1] += tr;
				im[i1] += ti;
				twiddle += step;
			}
		}
	}
}

// ── Decode audio via ffmpeg to mono 22050Hz float32 PCM ─────────────────────

async function decodeToMonoPcm(source: string): Promise<Float32Array> {
	return new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(
			"ffmpeg",
			[
				"-v",
				"error",
				"-nostdin",
				"-i",
				source,
				"-ac",
				"1",
				"-ar",
				String(ANALYSIS_SAMPLE_RATE),
				"-f",
				"f32le",
				"-",
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);

		const chunks: Buffer[] = [];
		const errChunks: Buffer[] = [];

		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
		child.on("error", (err) => rejectPromise(err));
		child.on("close", (code) => {
			if (code !== 0) {
				const msg = Buffer.concat(errChunks).toString("utf8").trim();
				rejectPromise(
					new Error(`ffmpeg exited with code ${code}: ${msg || source}`),
				);
				return;
			}
			const raw = Buffer.concat(chunks);
			const sampleCount = Math.floor(raw.byteLength / 4);
			const pcm = new Float32Array(sampleCount);
			for (let i = 0; i < sampleCount; i++) {
				pcm[i] = raw.readFloatLE(i * 4);
			}
			resolvePromise(pcm);
		});
	});
}

// ── Signal processing helpers ───────────────────────────────────────────────

function clamp01(v: number): number {
	return Math.max(0, Math.min(1, v));
}

function percentile(values: number[], p: number): number {
	if (values.length === 0) return 0;
	const sorted = values.slice().sort((a, b) => a - b);
	const idx = clamp01(p) * (sorted.length - 1);
	const lo = Math.floor(idx);
	const hi = Math.min(sorted.length - 1, lo + 1);
	const t = idx - lo;
	return sorted[lo] * (1 - t) + sorted[hi] * t;
}

function normalizeByQuantiles(
	arr: Float32Array,
	activeMask: Uint8Array,
	pLow: number,
	pHigh: number,
	minSpan: number,
): Float32Array {
	const activeValues: number[] = [];
	for (let i = 0; i < arr.length; i++) {
		if (activeMask[i]) activeValues.push(arr[i]);
	}
	const out = new Float32Array(arr.length);
	if (activeValues.length === 0) return out;

	const lo = percentile(activeValues, pLow);
	const hi = percentile(activeValues, pHigh);
	const span = Math.max(minSpan, hi - lo);
	for (let i = 0; i < arr.length; i++) {
		out[i] = clamp01((arr[i] - lo) / span);
	}
	return out;
}

function asymmetricSmooth(
	arr: Float32Array,
	frameRate: number,
	attackMs: number,
	releaseMs: number,
): Float32Array {
	const out = new Float32Array(arr.length);
	if (arr.length === 0) return out;
	const dtMs = 1000 / frameRate;
	const aAtk = 1 - Math.exp(-dtMs / Math.max(1, attackMs));
	const aRel = 1 - Math.exp(-dtMs / Math.max(1, releaseMs));
	let prev = arr[0];
	out[0] = prev;
	for (let i = 1; i < arr.length; i++) {
		const target = arr[i];
		const alpha = target >= prev ? aAtk : aRel;
		prev += alpha * (target - prev);
		out[i] = prev;
	}
	return out;
}

function medianFilterSubtract(
	arr: Float32Array,
	halfWindow: number,
): Float32Array {
	const n = arr.length;
	const out = new Float32Array(n);
	const buf: number[] = [];
	for (let i = 0; i < n; i++) {
		const lo = Math.max(0, i - halfWindow);
		const hi = Math.min(n - 1, i + halfWindow);
		buf.length = 0;
		for (let j = lo; j <= hi; j++) buf.push(arr[j]);
		buf.sort((a, b) => a - b);
		const med = buf[buf.length >> 1];
		out[i] = Math.max(0, arr[i] - med);
	}
	return out;
}

// ── Feature extraction pipeline ─────────────────────────────────────────────

interface ExtractedMotion {
	durationMs: number;
	frameCount: number;
	payload: Uint8Array;
	stats: {
		avgEnergy: number;
		avgBody: number;
		avgOnset: number;
		activeRatio: number;
	};
}

function extractMotionFeatures(pcm: Float32Array): ExtractedMotion {
	const durationSec = pcm.length / ANALYSIS_SAMPLE_RATE;
	const durationMs = Math.round(durationSec * 1000);
	const stftFrames = Math.max(
		1,
		Math.floor((Math.max(pcm.length, FFT_SIZE) - FFT_SIZE) / HOP_SIZE) + 1,
	);
	const stftRate = ANALYSIS_SAMPLE_RATE / HOP_SIZE;

	const rawRmsDb = new Float32Array(stftFrames);
	const rawBassDb = new Float32Array(stftFrames);
	const rawBodyDb = new Float32Array(stftFrames);
	const rawBrightness = new Float32Array(stftFrames);
	const rawFlux = new Float32Array(stftFrames);

	const re = new Float32Array(FFT_SIZE);
	const im = new Float32Array(FFT_SIZE);
	const prevLogMag = new Float32Array(HALF_FFT + 1);

	const bassStart = Math.max(1, Math.round(35 / BIN_HZ));
	const bassEnd = Math.round(180 / BIN_HZ);
	const bodyStart = bassEnd;
	const bodyEnd = Math.round(2000 / BIN_HZ);
	const brightStart = Math.round(200 / BIN_HZ);
	const brightEnd = Math.min(HALF_FFT, Math.round(9000 / BIN_HZ));
	const fluxStart = bassStart;
	const fluxEnd = Math.min(HALF_FFT, Math.round(4800 / BIN_HZ));
	const logBrightMin = LOG2_FREQ[brightStart];
	const logBrightSpan = Math.max(1e-6, LOG2_FREQ[brightEnd] - logBrightMin);

	let peakRmsDb = -120;

	for (let f = 0; f < stftFrames; f++) {
		const offset = f * HOP_SIZE;
		let sumSq = 0;
		for (let i = 0; i < FFT_SIZE; i++) {
			const sample = offset + i < pcm.length ? pcm[offset + i] : 0;
			sumSq += sample * sample;
			re[i] = sample * HANN_WINDOW[i];
			im[i] = 0;
		}
		const rms = Math.sqrt(sumSq / FFT_SIZE);
		const rmsDb = 20 * Math.log10(rms + 1e-6);
		rawRmsDb[f] = rmsDb;
		if (rmsDb > peakRmsDb) peakRmsDb = rmsDb;

		fftInPlace(re, im);

		let bassPow = 0;
		for (let k = bassStart; k < bassEnd; k++) {
			bassPow += re[k] * re[k] + im[k] * im[k];
		}
		rawBassDb[f] =
			10 * Math.log10(bassPow / Math.max(1, bassEnd - bassStart) + 1e-10);

		let bodyPow = 0;
		for (let k = bodyStart; k < bodyEnd; k++) {
			bodyPow += re[k] * re[k] + im[k] * im[k];
		}
		rawBodyDb[f] =
			10 * Math.log10(bodyPow / Math.max(1, bodyEnd - bodyStart) + 1e-10);

		let brightNum = 0;
		let brightDen = 0;
		for (let k = brightStart; k <= brightEnd; k++) {
			const mag = Math.hypot(re[k], im[k]);
			brightNum += mag * LOG2_FREQ[k];
			brightDen += mag;
		}
		rawBrightness[f] =
			brightDen > 1e-5
				? clamp01((brightNum / brightDen - logBrightMin) / logBrightSpan)
				: 0;

		let flux = 0;
		for (let k = fluxStart; k <= fluxEnd; k++) {
			const mag = Math.hypot(re[k], im[k]);
			const logMag = Math.log1p(12 * mag);
			if (f > 0) {
				const diff = logMag - prevLogMag[k];
				if (diff > 0) flux += diff;
			}
			prevLogMag[k] = logMag;
		}
		rawFlux[f] = flux;
	}

	// Silence gate mask & smooth gate envelope
	const silenceFloor = Math.max(-62, peakRmsDb - 48);
	const gateOpen = silenceFloor + 12;
	const activeMask = new Uint8Array(stftFrames);
	const gateWeight = new Float32Array(stftFrames);
	let activeCount = 0;

	for (let f = 0; f < stftFrames; f++) {
		const w = clamp01((rawRmsDb[f] - silenceFloor) / (gateOpen - silenceFloor));
		// Smoothstep
		gateWeight[f] = w * w * (3 - 2 * w);
		if (rawRmsDb[f] >= silenceFloor + 3) {
			activeMask[f] = 1;
			activeCount++;
		}
	}

	const onsetAdaptive = medianFilterSubtract(
		rawFlux,
		Math.max(1, Math.round(0.16 * stftRate)),
	);

	const normEnergy = normalizeByQuantiles(rawRmsDb, activeMask, 0.1, 0.95, 10);
	const normBass = normalizeByQuantiles(rawBassDb, activeMask, 0.1, 0.95, 12);
	const normBody = normalizeByQuantiles(rawBodyDb, activeMask, 0.1, 0.95, 12);
	const normBright = normalizeByQuantiles(
		rawBrightness,
		activeMask,
		0.1,
		0.95,
		0.18,
	);
	const normOnset = normalizeByQuantiles(
		onsetAdaptive,
		activeMask,
		0.2,
		0.985,
		0.15,
	);

	// Apply silence gate so quiet intros/outros decay cleanly to zero
	for (let f = 0; f < stftFrames; f++) {
		const g = gateWeight[f];
		normEnergy[f] *= g;
		normBass[f] *= g;
		normBody[f] *= g;
		normBright[f] *= g;
		normOnset[f] *= g;
	}

	const smoothEnergy = asymmetricSmooth(normEnergy, stftRate, 65, 300);
	const smoothBass = asymmetricSmooth(normBass, stftRate, 35, 200);
	const smoothBody = asymmetricSmooth(normBody, stftRate, 75, 340);
	const smoothBright = asymmetricSmooth(normBright, stftRate, 100, 420);
	const smoothOnset = asymmetricSmooth(normOnset, stftRate, 8, 120);

	// Downsample to MUSIC_MOTION_SAMPLE_RATE (60Hz) and quantize to uint8
	const outFrames = Math.max(
		1,
		Math.ceil(durationSec * MUSIC_MOTION_SAMPLE_RATE),
	);
	const payload = new Uint8Array(outFrames * MUSIC_MOTION_CHANNELS);

	let sumEnergy = 0;
	let sumBody = 0;
	let sumOnset = 0;

	for (let o = 0; o < outFrames; o++) {
		const tStart = o / MUSIC_MOTION_SAMPLE_RATE;
		const tEnd = (o + 1) / MUSIC_MOTION_SAMPLE_RATE;
		const fStart = Math.min(stftFrames - 1, Math.floor(tStart * stftRate));
		const fEnd = Math.min(
			stftFrames,
			Math.max(fStart + 1, Math.ceil(tEnd * stftRate)),
		);
		const count = Math.max(1, fEnd - fStart);

		let e = 0;
		let ba = 0;
		let bo = 0;
		let br = 0;
		let onPeak = 0;
		for (let f = fStart; f < fEnd; f++) {
			e += smoothEnergy[f];
			ba += smoothBass[f];
			bo += smoothBody[f];
			br += smoothBright[f];
			if (smoothOnset[f] > onPeak) onPeak = smoothOnset[f];
		}

		e /= count;
		ba /= count;
		bo /= count;
		br /= count;

		sumEnergy += e;
		sumBody += bo;
		sumOnset += onPeak;

		const base = o * MUSIC_MOTION_CHANNELS;
		payload[base] = Math.round(clamp01(e) * 255);
		payload[base + 1] = Math.round(clamp01(ba) * 255);
		payload[base + 2] = Math.round(clamp01(bo) * 255);
		payload[base + 3] = Math.round(clamp01(br) * 255);
		payload[base + 4] = Math.round(clamp01(onPeak) * 255);
	}

	return {
		durationMs,
		frameCount: outFrames,
		payload,
		stats: {
			avgEnergy: sumEnergy / outFrames,
			avgBody: sumBody / outFrames,
			avgOnset: sumOnset / outFrames,
			activeRatio: activeCount / stftFrames,
		},
	};
}

function encodeMotionBinary(extracted: ExtractedMotion): Buffer {
	const buf = Buffer.allocUnsafe(
		MUSIC_MOTION_HEADER_BYTES + extracted.payload.byteLength,
	);
	buf.write(MUSIC_MOTION_MAGIC, 0, 4, "ascii");
	buf.writeUInt8(MUSIC_MOTION_VERSION, 4);
	buf.writeUInt8(MUSIC_MOTION_CHANNELS, 5);
	buf.writeUInt16LE(MUSIC_MOTION_SAMPLE_RATE, 6);
	buf.writeUInt32LE(extracted.frameCount, 8);
	buf.writeUInt32LE(extracted.durationMs, 12);
	buf.writeUInt32LE(0, 16);
	Buffer.from(
		extracted.payload.buffer,
		extracted.payload.byteOffset,
		extracted.payload.byteLength,
	).copy(buf, MUSIC_MOTION_HEADER_BYTES);
	return buf;
}

async function fileExists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

async function main() {
	const options = parseArgs(process.argv.slice(2));
	const rawManifest = await readFile(manifestPath, "utf8");
	const manifest = musicManifestSchema.parse(JSON.parse(rawManifest));

	const tracks = manifest.tracks.filter(
		(track) => !("removed" in track && track.removed === true),
	);
	const targets = options.limit ? tracks.slice(0, options.limit) : tracks;

	await mkdir(options.outDir, { recursive: true });

	let generated = 0;
	let skipped = 0;
	let failed = 0;
	let cursor = 0;

	const worker = async () => {
		for (;;) {
			const idx = cursor++;
			if (idx >= targets.length) return;
			const track = targets[idx];
			const filename = motionFilenameFromTrackUrl(track.url);
			if (!filename) {
				console.warn(`[skip] Unable to derive filename for ${track.name}`);
				skipped++;
				continue;
			}
			const outPath = resolve(options.outDir, filename);
			if (!options.force && (await fileExists(outPath))) {
				console.log(`[cached] ${track.name} -> ${filename}`);
				skipped++;
				continue;
			}

			const started = Date.now();
			try {
				let pcm: Float32Array;
				try {
					pcm = await decodeToMonoPcm(track.url);
				} catch (firstError) {
					const msg =
						firstError instanceof Error
							? firstError.message
							: String(firstError);
					if (
						/^https?:\/\//i.test(track.url) &&
						msg.includes("404 Not Found")
					) {
						const sep = track.url.includes("?") ? "&" : "?";
						pcm = await decodeToMonoPcm(`${track.url}${sep}cb=${Date.now()}`);
					} else {
						throw firstError;
					}
				}
				const extracted = extractMotionFeatures(pcm);
				const binary = encodeMotionBinary(extracted);
				await writeFile(outPath, binary);
				const elapsed = ((Date.now() - started) / 1000).toFixed(2);
				console.log(
					`[ok] ${track.name} -> ${filename} (${(binary.byteLength / 1024).toFixed(1)} KB, ${(extracted.durationMs / 1000).toFixed(1)}s, avgE=${extracted.stats.avgEnergy.toFixed(2)}, avgBody=${extracted.stats.avgBody.toFixed(2)}, avgOnset=${extracted.stats.avgOnset.toFixed(2)}, ${elapsed}s)`,
				);
				generated++;
			} catch (error) {
				console.error(`[fail] ${track.name} (${track.url}):`, error);
				failed++;
			}
		}
	};

	await Promise.all(
		Array.from({ length: Math.min(options.concurrency, targets.length) }, () =>
			worker(),
		),
	);

	console.log(
		`Done: generated=${generated}, cached=${skipped}, failed=${failed}, outDir=${options.outDir}`,
	);
	if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
