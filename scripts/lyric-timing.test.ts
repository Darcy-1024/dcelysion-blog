import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLRC, toAmllLyricLines } from "../src/utils/media-text";
import { assess, type Job } from "./audit-lyric-timing";
import { type Plan, rewriteTiming } from "./lyric-timing";

const stamp = (ms: number) => `00:${(ms / 1000).toFixed(3).padStart(6, "0")}`;

function fixture(skew: number) {
	const raw = Array.from({ length: 12 }, (_, i) => {
		const head = 2000 + i * 4000;
		const w = (n: number) => `<${stamp(head + n * 200 + skew)}>`;
		return `[${stamp(head + skew)}]${w(0)}A ${w(1)}B ${w(2)}C ${w(3)}D ${w(4)}E${w(5)}\r\n[${stamp(head + skew)}]译文 ${i}！`;
	}).join("\r\n");
	const rendered = toAmllLyricLines(parseLRC(raw), 55);
	const anchors = rendered.flatMap((l, line) =>
		l.words.map((w, word) => ({
			line,
			word,
			at: w.startTime,
			reference: w.startTime - skew,
		})),
	);
	const job: Job = {
		id: "track-1",
		mode: "global",
		lyrics: "",
		lyricsSha: "",
		audio: "",
		audioSha: "",
		durationMs: 55_000,
		mms: anchors,
		sofa: anchors,
		sofaEnds: [],
	};
	return { raw, job };
}

test("a stable shift passes held-out lines; aligned and single-source controls do not", () => {
	for (const skew of [-410, 410]) {
		const { raw, job } = fixture(skew);
		const result = assess(job, raw);
		assert.equal(result.status, "推荐");
		assert.equal(result.stats?.heldWords.before.p90, 410);
		assert.equal(result.stats?.heldWords.after.p90, 0);
		assert.match(result.output ?? "", /\r\n\[00:02.000\]译文 0！/);
		assert.equal(assess({ ...job, sofa: [] }, raw).output, undefined);
	}
	const aligned = fixture(0);
	assert.equal(assess(aligned.job, aligned.raw).output, undefined);
});

test("rejects a fit when untouched held-out lines disagree and rejects stale anchors", () => {
	const { raw, job } = fixture(420);
	const mms = job.mms.map((a) =>
		a.line % 3 === 1 ? { ...a, reference: a.at + 800 } : a,
	);
	assert.equal(assess({ ...job, mms }, raw).output, undefined);
	assert.throws(
		() => assess({ ...job, mms: [{ ...mms[0], at: 1 }] }, raw),
		/stale-anchor/,
	);
});

test("word-only rewrite preserves header, translation, punctuation and pause tags", () => {
	const raw =
		"\uFEFF[00:01.00]<00:02>Oh，<00:02.25> <00:02.65>yes!<00:03>\r\n[00:01.00]译文！";
	const plan: Plan = new Map([
		[0, { head: 0, intercept: 750, slope: 0, origin: 0 }],
	]);
	const { output, after } = rewriteTiming(raw, 5, plan);
	assert.equal(
		output,
		"\uFEFF[00:01.00]<00:01.250>Oh，<00:01.500> <00:01.900>yes!<00:02.250>\r\n[00:01.00]译文！",
	);
	assert.equal(after[0].words.at(-1)?.endTime, 2250);
	assert.equal(after[0].translatedLyric, "译文！");
});

test("TTML preserves XML grouping and retimes explicit word ends", () => {
	const raw =
		'<tt><body><p begin="2s" end="4s"><span begin="2s" end="2.5s">A, </span><span begin="3s" end="4s">B!</span><span role="x-translation">译文！</span></p></body></tt>';
	const plan: Plan = new Map([
		[0, { head: -230, intercept: -230, slope: 0, origin: 0 }],
	]);
	const { after } = rewriteTiming(raw, 8, plan);
	assert.deepEqual(
		after[0].words.map((word) => word.endTime),
		[2730, 4230],
	);
	assert.equal(after[0].translatedLyric, "译文！");
	assert.throws(
		() =>
			rewriteTiming(
				raw,
				8,
				new Map([[0, { head: 0, intercept: 230, slope: 0, origin: 0 }]]),
			),
		/unchanged/,
	);
});

test("TTML试听稿只移动独立主唱段，保留带背景声的原分组", () => {
	const raw = [
		'<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body>',
		'<p begin="1s" end="3s"><span begin="1s" end="1.5s">one </span><span begin="1.5s" end="2s">two</span><span begin="2s" end="2.8s" ttm:role="x-bg">hey</span></p>',
		'<p begin="5s" end="7s"><span begin="5s" end="6s">three </span><span begin="6s" end="7s">four</span></p>',
		"</body></tt>",
	].join("");
	const shift = { head: -300, intercept: -300, slope: 0, origin: 0 };
	const safe = new Map([[2, shift]]);
	assert.throws(() => rewriteTiming(raw, 10, safe), /unverified-group/);
	const { after } = rewriteTiming(raw, 10, safe, { allowTtmlLeadOnly: true });
	assert.equal(after[0].startTime, 1000);
	assert.equal(after[1].isBG, true);
	assert.equal(after[1].startTime, 2000);
	assert.equal(after[2].startTime, 5300);
	assert.throws(
		() =>
			rewriteTiming(raw, 10, new Map([[0, shift]]), {
				allowTtmlLeadOnly: true,
			}),
		/unverified-group/,
	);
});

test("句内插值保留行头和首词，并在最后锚点后保持延后量", () => {
	const raw = [
		"[00:01.000]<00:01.000>one <00:01.250>two <00:02.000>three<00:02.750>",
		"[00:04.000]<00:04.000>four <00:04.500>five<00:05.000>",
	].join("\n");
	const plan: Plan = new Map([
		[
			0,
			{
				head: 0,
				intercept: 0,
				slope: 0,
				origin: 1000,
				knots: [
					{ at: 1000, delay: 0 },
					{ at: 1500, delay: 100 },
					{ at: 2000, delay: 400 },
				],
			},
		],
	]);
	const { after } = rewriteTiming(raw, 8, plan);
	assert.deepEqual(
		after[0].words.map((word) => word.startTime),
		[1000, 1300, 2400],
	);
	assert.equal(after[0].endTime, 3150);
	assert.equal(after[1].startTime, 4000);
});
