import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseLRC, toAmllLyricLines } from "../src/utils/media-text";
import {
	type Anchor,
	comparison,
	evaluate,
	type Mode,
	propose,
	proposeSegments,
	rewriteTiming,
	UnsafeLyricBoundary,
} from "./lyric-timing";

export interface Job {
	id: string;
	mode: Mode | "control" | "observe";
	lyrics: string;
	lyricsSha: string;
	audio: string;
	audioSha: string;
	durationMs: number;
	mms: Anchor[];
	sofa: Anchor[];
	sofaEnds: Anchor[];
}

export const digest = (bytes: string | Buffer): string =>
	createHash("sha256").update(bytes).digest("hex");
const sourceFile = new URL("../src/utils/media-text.ts", import.meta.url);

async function localFile(filename: string, windowsRoots: Set<string>) {
	if (typeof filename !== "string" || /^[\\/]{2}/.test(filename))
		throw new Error("unsafe-input");
	const absolute = path.resolve(filename);
	const root = path.parse(absolute).root;
	if (
		process.platform === "win32" &&
		(!windowsRoots.has(root.toUpperCase()) ||
			absolute.slice(root.length).includes(":"))
	)
		throw new Error("unsafe-input");
	let current = root;
	for (const part of path.relative(root, absolute).split(path.sep)) {
		current = path.join(current, part);
		if ((await lstat(current)).isSymbolicLink())
			throw new Error("unsafe-input");
	}
	if (!(await lstat(absolute)).isFile()) throw new Error("unsafe-input");
	return absolute;
}

function localWindowsRoots() {
	if (process.platform !== "win32") return new Set<string>();
	const driveInfo =
		"[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in 'Fixed','Removable' } | ForEach-Object { $_.Name }";
	return new Set(
		execFileSync(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", driveInfo],
			{ encoding: "utf8", windowsHide: true },
		)
			.trim()
			.toUpperCase()
			.split(/\r?\n/),
	);
}
async function fileDigest(filename: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(filename)) hash.update(chunk);
	return hash.digest("hex");
}

type Rendered = ReturnType<typeof toAmllLyricLines>;
function validateAnchors(
	anchors: Anchor[],
	lines: Rendered,
	durationMs: number,
	end = false,
) {
	const keys = new Set<string>();
	for (const a of anchors) {
		const word = lines[a.line]?.words[a.word];
		const key = `${a.line}:${a.word}`;
		if (
			keys.has(key) ||
			!word ||
			!Number.isFinite(a.reference) ||
			a.reference < 0 ||
			a.reference > durationMs + 20 ||
			(end ? word.endTime : word.startTime) !== a.at
		) {
			throw new Error("stale-anchor");
		}
		keys.add(key);
	}
}

const improves = (m: ReturnType<typeof comparison>, minimum: number) =>
	m.before.n >= minimum &&
	m.before.lines >= (minimum > 8 ? 4 : 1) &&
	m.before.p50 - m.after.p50 >= 65 &&
	m.before.p90 - m.after.p90 >= 55 &&
	m.worsened <= Math.floor(m.before.lines * 0.1);

type TimingComparison = ReturnType<typeof comparison>;
type Assessment = {
	status: string;
	baseline?: TimingComparison["before"];
	output?: string;
	stats?: {
		changedLines: number;
		heldAll: TimingComparison;
		heldWords: TimingComparison;
		heldFirst: TimingComparison;
		modelAll: TimingComparison;
		modelWords: TimingComparison;
		modelFirst: TimingComparison;
		ends: TimingComparison;
	};
};

export function assess(job: Job, raw: string): Assessment {
	const duration = job.durationMs / 1000;
	const before = toAmllLyricLines(parseLRC(raw), duration);
	validateAnchors(job.mms, before, job.durationMs);
	validateAnchors(job.sofa, before, job.durationMs);
	validateAnchors(job.sofaEnds, before, job.durationMs, true);
	if (job.mode === "observe")
		return { status: "观察", baseline: comparison(job.mms, before).before };
	const mode = job.mode === "control" ? "global" : job.mode;
	const proposal =
		mode === "segment"
			? {
					plan: proposeSegments(job.sofa),
					testing: job.mms.filter((a) => a.word % 2 === 1),
				}
			: propose(mode, job.mms, before);
	const { plan, testing } = proposal;
	if (!plan.size) return { status: "训练证据不足" };
	if (job.mode === "control") return { status: "对照触发，须复核" };
	if (mode === "body") {
		const outliers = new Map<number, number>();
		for (const anchor of job.sofa) {
			if (Math.abs(anchor.at - anchor.reference) < 3500) continue;
			outliers.set(anchor.line, (outliers.get(anchor.line) ?? 0) + 1);
		}
		for (const [line, count] of outliers) {
			if (count < 2) continue;
			plan.delete(line);
		}
		if (!plan.size) return { status: "主体含版本或重复段错配" };
	}
	if (mode === "split") {
		const sourceLines = parseLRC(raw).filter((line) => line.text.trim());
		for (const [index, shift] of plan) {
			if (sourceLines[index].time * 1000 < shift.head) plan.delete(index);
		}
		if (!plan.size) return { status: "句首移动超出时间轴" };
	}
	if (mode === "local" || mode === "segment") {
		for (const [line, shift] of plan) {
			const mms = job.mms.filter(
				(a) =>
					a.line === line &&
					(mode === "local" ? a.word % 4 === 3 : a.word % 2 === 0),
			);
			const sofa = job.sofa.filter((a) => a.line === line);
			const passes = (xs: Anchor[]) => {
				if (xs.length < 2) return false;
				const distances = xs.map((a) => {
					const original = a.at - a.reference;
					const corrected = evaluate(shift, a.at) - a.reference;
					return Math.abs(original) - Math.abs(corrected);
				});
				return (
					distances.every((x) => x >= -140) &&
					distances.filter((x) => x >= 100).length >=
						Math.ceil(xs.length * 0.65)
				);
			};
			if (!passes(mms) || (mode === "local" && !passes(sofa))) {
				plan.delete(line);
				continue;
			}
			try {
				rewriteTiming(raw, duration, new Map([[line, shift]]));
			} catch (error) {
				if (error instanceof UnsafeLyricBoundary) continue;
				plan.delete(line);
			}
		}
		if (!plan.size) return { status: "局部无交叉验证" };
	}
	let patched: ReturnType<typeof rewriteTiming> | undefined;
	while (plan.size > 0) {
		try {
			patched = rewriteTiming(raw, duration, plan);
			break;
		} catch (error) {
			if (
				!["local", "segment", "body", "split"].includes(mode) ||
				!(error instanceof UnsafeLyricBoundary) ||
				!plan.delete(error.line)
			)
				throw error;
		}
	}
	if (!patched) return { status: "相邻行边界冲突" };
	const onPlan = (a: Anchor) => plan.has(a.line);
	const held = testing.filter(onPlan);
	const sofa = job.sofa.filter(onPlan);
	const first = (a: Anchor) => a.word === 0;
	const interior = (a: Anchor) => a.word > 0;
	const key = mode === "local" ? () => true : interior;
	const { output, after } = patched;
	const check = (xs: Anchor[]) => comparison(xs, before, after);
	const heldAll = check(testing);
	const heldWords = check(held.filter(key));
	const heldFirst = check(held.filter(first));
	const modelAll = check(job.sofa);
	const modelWords = check(sofa.filter(key));
	const modelFirst = check(sofa.filter(first));
	const endTimeline = (rows: Rendered) =>
		rows.map((row) => ({
			...row,
			words: row.words.map((word) => ({ ...word, startTime: word.endTime })),
		}));
	const ends = comparison(
		job.sofaEnds.filter(onPlan),
		endTimeline(before),
		endTimeline(after),
	);
	const minimum = mode === "local" || mode === "segment" ? 4 : 14;
	const firstRegresses = [heldFirst, modelFirst, ends].some(
		(m) =>
			m.before.n >= 5 &&
			(m.after.p50 > m.before.p50 + 100 || m.after.p90 > m.before.p90 + 250),
	);
	const localRegression =
		heldAll.worsened > Math.floor(heldAll.before.lines * 0.1);
	const independent = mode === "segment";
	const cross =
		modelWords.before.n >= minimum &&
		modelWords.before.lines >= 4 &&
		Math.abs(modelWords.after.median) <= 100 &&
		modelWords.before.p50 - modelWords.after.p50 >= 65 &&
		modelWords.after.p90 <= modelWords.before.p90 + 250 &&
		modelWords.worsened <= Math.floor(modelWords.before.lines * 0.15);
	const passes =
		improves(heldWords, minimum) &&
		!firstRegresses &&
		!localRegression &&
		(independent || cross);
	const accuracy =
		Math.abs(heldWords.after.median) <= 80 &&
		heldWords.after.p90 <= 250 &&
		(heldWords.after.drift === null || Math.abs(heldWords.after.drift) <= 150);
	const scope =
		mode === "local" ||
		mode === "body" ||
		mode === "segment" ||
		mode === "split";
	const eligible = passes && accuracy;
	return {
		status: eligible
			? scope
				? "推荐局部"
				: "推荐"
			: passes
				? "量化有改善，精度未达标"
				: "留出或交叉门禁未过",
		output: eligible ? output : undefined,
		stats: {
			changedLines: plan.size,
			heldAll,
			heldWords,
			heldFirst,
			modelAll,
			modelWords,
			modelFirst,
			ends,
		},
	};
}

const safeReasons = new Set([
	"stale-anchor",
	"unsupported-format",
	"unverified-group",
	"ambiguous-head",
	"unsupported-ttml-time",
	"unsupported-offset",
	"timestamp-range",
	"multi-head-group",
	"unchanged",
	"content-or-group-change",
	"invalid-rendered-timeline",
	"start-projection-mismatch",
	"end-projection-mismatch",
	"head-projection-mismatch",
	"new-line-overlap",
	"unsafe-input",
]);

async function main(args: string[]) {
	const [jobFile, run, ...tracks] = args;
	if (
		!jobFile ||
		!/^[-a-z0-9]{1,64}$/.test(run ?? "") ||
		tracks.some((id) => !/^track-\d+$/.test(id))
	) {
		throw new Error("usage");
	}
	const tmp = await realpath(".tmp");
	const root = await realpath(".");
	if (path.relative(root, tmp) !== ".tmp") throw new Error("unsafe-output");
	const roots = localWindowsRoots();
	const { version, jobs } = JSON.parse(
		await readFile(await localFile(jobFile, roots), "utf8"),
	) as { version: number; jobs: Job[] };
	if (version !== 1 || !Array.isArray(jobs))
		throw new Error("unsupported-version");
	const ids = new Set<string>();
	for (const job of jobs) {
		if (
			typeof job.id !== "string" ||
			!/^track-\d+$/.test(job.id) ||
			ids.has(job.id) ||
			![
				"global",
				"body",
				"words",
				"drift",
				"local",
				"split",
				"segment",
				"control",
				"observe",
			].includes(job.mode) ||
			!Number.isInteger(job.durationMs) ||
			job.durationMs <= 0 ||
			![job.lyricsSha, job.audioSha].every((h) => /^[a-f0-9]{64}$/.test(h))
		)
			throw new Error("invalid-job");
		ids.add(job.id);
	}
	if (tracks.some((id) => !ids.has(id))) throw new Error("unknown-id");
	const outputDir = path.join(tmp, `lyric-timing-${run}`);
	await mkdir(outputDir);
	const results = [];
	for (const job of jobs) {
		if (tracks.length && !tracks.includes(job.id)) continue;
		try {
			const lyrics = await localFile(job.lyrics, roots);
			const bytes = await readFile(lyrics);
			if (digest(bytes) !== job.lyricsSha) {
				results.push({ id: job.id, status: "歌词版本已变化" });
				continue;
			}
			// Always check the complete audio digest before recommending a write.
			if (
				job.mode !== "observe" &&
				job.mode !== "control" &&
				(await fileDigest(await localFile(job.audio, roots))) !== job.audioSha
			) {
				results.push({ id: job.id, status: "音频版本已变化" });
				continue;
			}
			const raw = new TextDecoder("utf-8", {
				fatal: true,
				ignoreBOM: true,
			}).decode(bytes);
			const { output, ...result } = assess(job, raw) as ReturnType<
				typeof assess
			>;
			if (output !== undefined) {
				if (digest(await readFile(lyrics)) !== job.lyricsSha) {
					results.push({ id: job.id, status: "歌词在执行中变化" });
					continue;
				}
				await writeFile(
					path.join(
						outputDir,
						`${job.id}.${/<tt\b/i.test(output) ? "ttml" : "lrc"}`,
					),
					output,
					{ flag: "wx" },
				);
			}
			results.push({ id: job.id, mode: job.mode, ...result });
		} catch (error) {
			const reason =
				error instanceof Error && safeReasons.has(error.message)
					? error.message
					: "local-input-or-output-error";
			results.push({ id: job.id, status: reason });
		}
	}
	const parserSha = digest(await readFile(sourceFile));
	await writeFile(
		path.join(outputDir, "comparison.json"),
		JSON.stringify({ version, parserSha, results }, null, 2),
		{ flag: "wx" },
	);
	const counts: Record<string, number> = {};
	for (const { status } of results) counts[status] = (counts[status] ?? 0) + 1;
	console.log(JSON.stringify(counts));
}

if (
	process.argv[1] &&
	pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
	main(process.argv.slice(2)).catch(() => {
		console.error(
			"本地命令失败。检查输入格式、曲目 ID、运行名和输出目录是否已存在。",
		);
		process.exitCode = 1;
	});
}
