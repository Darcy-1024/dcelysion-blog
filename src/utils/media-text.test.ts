import assert from "node:assert/strict";
import { test } from "node:test";
import {
	createSingingLyricIndex,
	isInstrumentalLyrics,
	lyricDisplayWords,
	lyricIndexAt,
	lyricLeadTime,
	lyricLongWordGlow,
	lyricLongWordIntensity,
	lyricSpringFrequency,
	lyricWordFloat,
	lyricWordSweep,
	parseLRC,
	toAmllLyricLines,
	wordProgressAt,
} from "./media-text";

test("converts enhanced LRC words and translation with inferred final timing", () => {
	const lines = parseLRC(
		"[00:01.00]<00:01.20>Hello <00:01.60>there\n[00:01.00]你好\n[00:01.85]",
	);
	assert.deepEqual(toAmllLyricLines(lines, 20), [
		{
			words: [
				{ word: "Hello ", startTime: 1200, endTime: 1600, obscene: false },
				{ word: "there", startTime: 1600, endTime: 1850, obscene: false },
			],
			startTime: 1200,
			endTime: 1850,
			translatedLyric: "你好",
			romanLyric: "",
			isBG: false,
			isDuet: false,
		},
	]);
	assert.equal(lines[0].words?.at(-1)?.endMs, undefined);
});

test("keeps explicit enhanced LRC end timestamps", () => {
	const lines = parseLRC("[00:01]<00:01>One <00:02>two<00:03>\n[00:09]Next");
	const converted = toAmllLyricLines(lines, 12);
	assert.equal(converted[0].endTime, 3000);
	assert.equal(converted[1].startTime, 9000);
	assert.equal(converted[1].endTime, 12000);
	assert.deepEqual(converted[1].words, [
		{ word: "Next", startTime: 9000, endTime: 9001, obscene: false },
	]);
});

test("uses the next timestamp, including blank markers, for ordinary LRC", () => {
	const lines = parseLRC("[00:01]First\n[00:03]Second\n[00:05]\n[00:12]Last");
	const converted = toAmllLyricLines(lines, 15.25);
	assert.deepEqual(
		converted.map(({ startTime, endTime, words }) => [
			startTime,
			endTime,
			words[0].word,
		]),
		[
			[1000, 3000, "First"],
			[3000, 5000, "Second"],
			[12000, 15250, "Last"],
		],
	);
	assert.deepEqual(converted[1].words, [
		{ word: "Second", startTime: 3000, endTime: 5000, obscene: false },
	]);
	assert.equal(converted[1].translatedLyric, "");
	assert.equal(toAmllLyricLines(lines, 0).at(-1)?.endTime, 16000);
});

test("estimates the final word from the median sung duration without mutating LRC", () => {
	const words = [
		{ text: "a", startMs: 0, endMs: 300 },
		{ text: "b", startMs: 300, endMs: 750 },
		{ text: "!", startMs: 750, endMs: 770 },
		{ text: "c", startMs: 770 },
	];
	const display = lyricDisplayWords(words, 1500, 2000);
	assert.deepEqual(display.at(-1), { text: "c", startMs: 770, endMs: 1145 });
	assert.deepEqual(wordProgressAt(display, 957.5), {
		state: "active",
		index: 3,
		progress: 0.5,
	});
	assert.deepEqual(words.at(-1), { text: "c", startMs: 770 });
	assert.equal(lyricDisplayWords(words, 900, 2000).at(-1)?.endMs, 900);
	assert.equal(lyricDisplayWords(words, 1500, 850).at(-1)?.endMs, 850);
	assert.equal(lyricDisplayWords(words, 760, 850).at(-1)?.endMs, 770);
	assert.equal(lyricDisplayWords(display, 1500, 2000), display);
});

test("lyric spring frequency blends continuously across phrase lengths", () => {
	assert.equal(lyricSpringFrequency(0.15), 16);
	assert.ok(lyricSpringFrequency(0.38) > 14.5);
	assert.equal(lyricSpringFrequency(0.85), 13);
	assert.equal(lyricSpringFrequency(1.225), 12);
	assert.equal(lyricSpringFrequency(1.6), 11);
	assert.equal(lyricSpringFrequency(Number.POSITIVE_INFINITY), 11);
	for (const boundary of [0.15, 0.85, 1.6]) {
		assert.ok(
			lyricSpringFrequency(boundary - 0.001) >
				lyricSpringFrequency(boundary + 0.001),
		);
		assert.ok(
			lyricSpringFrequency(boundary - 0.001) -
				lyricSpringFrequency(boundary + 0.001) <
				0.001,
		);
	}
});

test("lyric prediction shortens for quick phrases and allows a longer entrance after silence", () => {
	assert.equal(lyricLeadTime(0.2, false), 0.12);
	assert.equal(lyricLeadTime(0.5, false), 0.16);
	assert.equal(lyricLeadTime(0.69, false), 0.22);
	assert.equal(lyricLeadTime(1.5, false), 0.32);
	assert.equal(lyricLeadTime(1.5, true), 0.4);
	assert.equal(lyricLeadTime(4, false), 0.4);
});

test("the sweep overlaps neighboring words only across a short gap", () => {
	const words = [
		{ text: "a", startMs: 0, endMs: 150 },
		{ text: "b", startMs: 180, endMs: 330 },
		{ text: "c", startMs: 381, endMs: 531 },
	];
	assert.equal(lyricWordSweep(words, 1, 116), "idle");
	assert.deepEqual(lyricWordSweep(words, 1, 150), {
		position: 0,
		feather: 0.5,
	});
	assert.deepEqual(lyricWordSweep(words, 1, 180), {
		position: 0,
		feather: 0.5,
	});
	assert.deepEqual(lyricWordSweep(words, 0, 215), {
		position: 1,
		feather: 0.75,
	});
	assert.equal(lyricWordSweep(words, 0, 250), "done");
	assert.equal(lyricWordSweep(words, 1, 330), "done");
	assert.equal(lyricWordSweep(words, 2, 380), "idle");
});

test("short words finish their sweep before lift, while long notes fade after their explicit end", () => {
	assert.equal(lyricWordFloat(0, 150), 0);
	assert.ok(lyricWordFloat(150, 150) < lyricWordFloat(500, 150));
	assert.ok(lyricWordFloat(900, 150) < 1);
	assert.equal(lyricWordFloat(950, 150), 1);
	assert.ok(lyricWordFloat(950, 2600) < 1);
	assert.equal(lyricWordFloat(1500, 2600), 1);
	assert.equal(lyricLongWordIntensity({ text: "a", startMs: 0 }), 0);
	assert.equal(
		lyricLongWordIntensity({ text: "!", startMs: 0, endMs: 2500 }),
		0,
	);
	assert.equal(
		lyricLongWordIntensity({ text: "a", startMs: 0, endMs: 900 }),
		0,
	);
	assert.equal(
		lyricLongWordIntensity({ text: "a", startMs: 0, endMs: 1700 }),
		0.5,
	);
	assert.equal(
		lyricLongWordIntensity({ text: "a", startMs: 0, endMs: 2500 }),
		1,
	);
	assert.equal(lyricLongWordGlow(0, 2500), 0);
	assert.equal(lyricLongWordGlow(1000, 2500), 1);
	assert.equal(lyricLongWordGlow(2500, 2500), 0.35);
	assert.ok(lyricLongWordGlow(2640, 2500) > 0);
	assert.equal(lyricLongWordGlow(2780, 2500), 0);
});

test("parses standard LRC, metadata, BOM, mixed newlines and timestamp precision", () => {
	assert.deepEqual(
		parseLRC(
			"\uFEFF[ti:Title]\r\n[ar:Artist]\r[al:Album]\n[by:Author]\n" +
				"[100:05.12]Long\r\n[0:12]No fraction\n[01:23.4][02:00.00]Repeat\r" +
				"[01:23.45]Hundredths\n[01:23.456]Milliseconds",
		),
		[
			{ time: 12, text: "No fraction" },
			{ time: 83.4, text: "Repeat" },
			{ time: 83.45, text: "Hundredths" },
			{ time: 83.456, text: "Milliseconds" },
			{ time: 120, text: "Repeat" },
			{ time: 6005.12, text: "Long" },
		],
	);
});

test("positive offset advances lyrics and clamps early timestamps at zero", () => {
	const lines = parseLRC(
		"[00:00.1]A\n[00:00.2]B\r[00:01.001]C\r\n[offset:+500]",
	);
	assert.deepEqual(lines, [
		{ time: 0, text: "A" },
		{ time: 0, text: "B" },
		{ time: 0.501, text: "C" },
	]);
	assert.equal(lyricIndexAt(lines, 0), 1);
});

test("negative offset delays lyrics", () => {
	assert.deepEqual(parseLRC("[offset:-250]\n[00:01]Text"), [
		{ time: 1.25, text: "Text" },
	]);
});

test("merges distinct lines in file order and deduplicates repeated text", () => {
	assert.deepEqual(
		parseLRC(
			"[00:02.0][00:01]Original (aside)\n[00:02.00]Original (aside)\n" +
				"[00:02.000]译文\n[00:01.000]译文\n[00:02]译文\n[00:02]Third line\n[00:01]",
		),
		[
			{ time: 1, text: "Original (aside)", translation: "译文" },
			{ time: 2, text: "Original (aside)", translation: "译文" },
		],
	);
});

test("only explicit pure instrumental lyrics qualify", () => {
	for (const marker of ["纯音乐", "純音樂", "纯音乐，请欣赏", "Instrumental"]) {
		assert.equal(
			isInstrumentalLyrics(parseLRC(`[00:00.00]${marker}\n[00:12]`)),
			true,
		);
	}
	assert.equal(
		isInstrumentalLyrics(parseLRC("[00:00]纯音乐\n[00:02]Verse")),
		false,
	);
	assert.equal(
		isInstrumentalLyrics(parseLRC("[00:00]Instrumental\n[00:00]A verse")),
		false,
	);
	assert.equal(isInstrumentalLyrics([]), false);
});

test("rejects empty, malformed, replacement-only and HTML error documents", () => {
	for (const input of [
		"",
		"[00:00]\n[01:02]",
		"[ar:Artist]\nNo timestamps",
		"[01:60.1]Bad seconds\n[1234:01]Bad minutes\n[0:01.1234]Bad fraction",
		"[0:01]���",
		"<!DOCTYPE html>\n<html>\n[00:12]Not lyrics\n</html>",
	]) {
		assert.deepEqual(parseLRC(input), [], input);
	}
	assert.deepEqual(parseLRC("[01:60][00:02]Keep valid timestamp"), [
		{ time: 2, text: "Keep valid timestamp" },
	]);
});

test("lyric lookup follows exact boundaries, clears the screen and handles backwards seeks", () => {
	const lines = parseLRC("[00:05]C\n[00:01]A\n[00:03.00]  ");
	assert.deepEqual(lines, [
		{ time: 1, text: "A" },
		{ time: 3, text: "" },
		{ time: 5, text: "C" },
	]);
	assert.equal(lyricIndexAt([], 0), -1);
	assert.deepEqual(
		[0, 1, 2.99, 3, 4.99, 5, 12, 3.1, 1.1, 0].map((t) =>
			lyricIndexAt(lines, t),
		),
		[-1, 0, 0, 1, 1, 2, 2, 1, 0, -1],
	);
});

test("lyric lookup keeps the latest active lead and clears timed gaps", () => {
	const lines = [
		{ time: 1, endTime: 6 },
		{ time: 2, endTime: 4 },
		{ time: 3, endTime: 8, isBG: true },
		{ time: 9, endTime: 10 },
	];
	assert.deepEqual(
		[0, 1, 2, 3, 4, 4.001, 6, 6.001, 8, 9, 10, 10.001].map((time) =>
			lyricIndexAt(lines, time),
		),
		[-1, 0, 1, 1, 1, 0, 0, -1, -1, 3, 3, -1],
	);
});

test("lyric lookup keeps open-ended LRC lines active through background vocals", () => {
	const lines = [
		{ time: 1, isBG: true },
		{ time: 2 },
		{ time: 3, isBG: true },
		{ time: 4 },
	];
	assert.deepEqual(
		[1, 2, 3, 4, 60, 3].map((time) => lyricIndexAt(lines, time)),
		[-1, 1, 1, 3, 3, 1],
	);
});

test("parses Enhanced LRC punctuation, literal angles, rests and an open tail", () => {
	const [line] = parseLRC(
		"[00:01]<0:01.1>Hello, <00:01.25><00:01.500><Love>  <00:01.8>world! <3",
	);
	assert.deepEqual(line, {
		time: 1,
		text: "Hello, <Love>  world! <3",
		words: [
			{ text: "Hello, ", startMs: 1100, endMs: 1250 },
			{ text: "<Love>  ", startMs: 1500, endMs: 1800 },
			{ text: "world! <3", startMs: 1800 },
		],
	});
	assert.equal(line.words?.map(({ text }) => text).join(""), line.text);
});

test("Enhanced LRC uses the last offset once for both lines and words", () => {
	const input = "[00:00.1]<00:00.1> A<00:00.2>B <00:00.501>";
	assert.deepEqual(parseLRC(`[offset:-250]\n${input}\n[offset:+300]`), [
		{
			time: 0,
			text: "AB",
			words: [
				{ text: "A", startMs: 0, endMs: 0 },
				{ text: "B", startMs: 0, endMs: 201 },
			],
		},
	]);
	assert.deepEqual(parseLRC(`[offset:-250]\n${input}`)[0].words, [
		{ text: "A", startMs: 350, endMs: 450 },
		{ text: "B", startMs: 450, endMs: 751 },
	]);
});

test("falls back per line without leaking valid word tags or reordering text", () => {
	for (const [source, expected] of [
		["[00:01]<00:01>Only one<00:02>", [{ time: 1, text: "Only one" }]],
		["[00:01]<00:02>A<00:01>B", [{ time: 1, text: "AB" }]],
		["[00:01]<00:01>A<-00:02>B<00:03>C", [{ time: 1, text: "A<-00:02>BC" }]],
		[
			"[00:01]<00:01>A<00:60.000>B<00:03>C",
			[{ time: 1, text: "A<00:60.000>BC" }],
		],
		[
			"[00:01][00:04]<00:01>A<00:02>B",
			[
				{ time: 1, text: "AB" },
				{ time: 4, text: "AB" },
			],
		],
	] as const)
		assert.deepEqual(parseLRC(source), expected);
});

test("chooses the word-synced primary and deduplicates by its clean text", () => {
	const [line] = parseLRC(
		"[00:01]Translation\n[00:01]A B\n[00:01]<00:01>A <00:02>B<00:03>\n[00:01]Extra",
	);
	assert.equal(line.text, "A B");
	assert.equal(line.translation, "Translation");
	assert.equal(line.words?.length, 2);
});

test("word progress distinguishes pauses, completion, and backwards seeks", () => {
	const words = [
		{ text: "A ", startMs: 1000, endMs: 1200 },
		{ text: "B", startMs: 1300, endMs: 1500 },
	];
	assert.deepEqual(
		[999, 1000, 1100, 1200, 1300, 1500, 1100, 0].map((ms) =>
			wordProgressAt(words, ms),
		),
		[
			{ state: "upcoming", index: -1 },
			{ state: "active", index: 0, progress: 0 },
			{ state: "active", index: 0, progress: 0.5 },
			{ state: "pause", index: 0, progress: 1 },
			{ state: "active", index: 1, progress: 0 },
			{ state: "complete", index: 1, progress: 1 },
			{ state: "active", index: 0, progress: 0.5 },
			{ state: "upcoming", index: -1 },
		],
	);
	assert.deepEqual(wordProgressAt([{ text: "A", startMs: 1000 }], 1000), {
		state: "active",
		index: 0,
	});
});

test("parses TTML with word timing, duet agents, background vocals, translation and romanization", () => {
	const ttml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <body>
    <div>
      <p begin="00:01.000" end="00:04.200" ttm:agent="v1">
        <span begin="00:01.000" end="00:02.000">夜を</span><span begin="00:02.000" end="00:03.200">越えて</span>
        <span ttm:role="x-roman">yoru wo koete</span>
        <span ttm:role="x-translation">跨越黑夜</span>
        <span ttm:role="x-bg" begin="00:03.200" end="00:04.200"><span begin="00:03.200" end="00:03.700">oh </span><span begin="00:03.700" end="00:04.200">yeah</span></span>
      </p>
      <p begin="00:05.000" end="00:07.500" ttm:agent="v2">
        <span begin="00:05.000" end="00:06.200">答えて</span><span begin="00:06.200" end="00:07.500">よ</span>
        <span ttm:role="x-translation">回应我吧</span>
      </p>
    </div>
  </body>
</tt>`;
	const lines = parseLRC(ttml);
	assert.equal(lines.length, 3);
	const amll = toAmllLyricLines(lines, 20);
	assert.equal(amll.length, 3);
	assert.equal(amll[0].isBG, false);
	assert.equal(amll[0].isDuet, false);
	assert.equal(amll[0].romanLyric, "yoru wo koete");
	assert.equal(amll[0].translatedLyric, "跨越黑夜");
	assert.equal(amll[0].words.length, 2);
	assert.equal(amll[1].isBG, true);
	assert.equal(amll[1].isDuet, false);
	assert.equal(amll[1].words.length, 2);
	assert.equal(amll[2].isBG, false);
	assert.equal(amll[2].isDuet, true);
	assert.equal(amll[2].translatedLyric, "回应我吧");
});

test("TTML prefers nonempty Chinese inline translations for lead and background vocals", () => {
	const lines = parseLRC(`<tt>
		<p begin="1s">Lead
			<span ttm:role="x-translation" xml:lang="en">Lead English</span>
			<span ttm:role="x-translation" xml:lang="zh-CN"> </span>
			<span ttm:role="x-translation" xml:lang="zh-Hans">主唱</span>
			<span ttm:role="x-bg" begin="2s">Backing
				<span ttm:role="x-translation" lang="en">Backing English</span>
				<span ttm:role="x-translation" lang="zh-TW"/>
				<span ttm:role="x-translation" lang="zh-Hant"><span>和聲</span></span>
			</span>
		</p>
		<p begin="3s">Next
			<span ttm:role="x-translation" lang="ja"> </span>
			<span ttm:role="x-translation" lang="en">First nonempty</span>
			<span ttm:role="x-translation" lang="fr">Second nonempty</span>
		</p>
	</tt>`);
	assert.deepEqual(lines, [
		{ time: 1, text: "Lead", translation: "主唱" },
		{ time: 2, text: "Backing", translation: "和聲", isBG: true },
		{ time: 3, text: "Next", translation: "First nonempty" },
	]);
});

test("TTML associates iTunesMetadata translations and romanization by lyric key", () => {
	const lines =
		parseLRC(`<tt xmlns:itunes="http://music.apple.com/lyric-ttml-internal">
		<head><metadata><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal">
			<translations>
				<translation xml:lang="en">
					<text for="L3">Fallback</text>
					<text for="L1">First in English</text>
					<text for="L2">Second in English</text>
				</translation>
				<translation lang="zh-HK">
					<text for="L1"><span>月</span>&amp;星</text>
					<text for="L2">第二句</text>
					<text for="L3"/>
				</translation>
			</translations>
			<transliterations>
				<transliteration xml:lang="ja-Latn">
					<text for="L2">metadata second</text>
					<text for="L1">tsuki to hoshi</text>
					<text for="unused">unused</text>
				</transliteration>
			</transliterations>
		</iTunesMetadata></metadata></head>
		<body><div>
			<p begin="1s" itunes:key="L1">月と星<span ttm:role="x-roman"> </span></p>
			<p begin="2s" itunes:key="L2">次
				<span ttm:role="x-translation" xml:lang="en">Inline translation</span>
				<span ttm:role="x-roman">inline second</span>
			</p>
			<p begin="3s" itunes:key="L3">続く</p>
			<p begin="4s" itunes:key="unknown">終わり</p>
		</div></body>
	</tt>`);
	assert.deepEqual(lines, [
		{
			time: 1,
			text: "月と星",
			translation: "月&星",
			romanization: "tsuki to hoshi",
		},
		{
			time: 2,
			text: "次",
			translation: "Inline translation",
			romanization: "inline second",
		},
		{ time: 3, text: "続く", translation: "Fallback" },
		{ time: 4, text: "終わり" },
	]);
});

test("TTML collapses tts:ruby containers to base text with timing and strips rt/rp", () => {
	const lines =
		parseLRC(`<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
		<body><div>
			<p begin="24.931" end="26.331">
				<span tts:ruby="container"><span tts:ruby="base">転</span><span tts:ruby="textContainer"><span tts:ruby="text" begin="24.931" end="25.301">てん</span></span></span><span tts:ruby="container"><span tts:ruby="base">換</span><span tts:ruby="textContainer"><span tts:ruby="text" begin="25.301" end="25.701">かん</span></span></span><span begin="25.701" end="26.331">点<rp>(</rp><rt>てん</rt><rp>)</rp></span>
			</p>
		</div></body>
	</tt>`);
	assert.equal(lines.length, 1);
	assert.equal(lines[0].text, "転換点");
	assert.deepEqual(lines[0].words, [
		{ text: "転", startMs: 24931, endMs: 25301 },
		{ text: "換", startMs: 25301, endMs: 25701 },
		{ text: "点", startMs: 25701, endMs: 26331 },
	]);
});

test("parses YRC word-synced lyrics and preserves explicit line duration", () => {
	const yrc =
		"[1000,2500](1000,1200,0)Hello (2200,1300,0)world\n[4000,2000](4000,1000,0)Good (5000,1000,0)night";
	const lines = parseLRC(yrc);
	assert.equal(lines.length, 2);
	const amll = toAmllLyricLines(lines, 20);
	assert.deepEqual(amll[0].words, [
		{ word: "Hello ", startTime: 1000, endTime: 2200, obscene: false },
		{ word: "world", startTime: 2200, endTime: 3500, obscene: false },
	]);
	assert.equal(amll[0].endTime, 3500);
	assert.equal(amll[1].startTime, 4000);
	assert.equal(amll[1].endTime, 6000);
});

test("extracts romanization and translation when LRC has three tracks at one timestamp", () => {
	const [line] = parseLRC(
		"[00:02.00]光の中へ\n[00:02.00]hikari no naka e\n[00:02.00]走向光芒之中",
	);
	assert.equal(line.text, "光の中へ");
	assert.equal(line.romanization, "hikari no naka e");
	assert.equal(line.translation, "走向光芒之中");
	const [amll] = toAmllLyricLines([line], 10);
	assert.equal(amll.romanLyric, "hikari no naka e");
	assert.equal(amll.translatedLyric, "走向光芒之中");
});

test("preserves invalid XML entities and decodes valid Unicode scalars", () => {
	const [line] = parseLRC(
		'<tt><p begin="1s">&#x110000; &#1114112; &#xD800; &#57343; &#x10FFFF; &#128512;</p></tt>',
	);
	assert.equal(
		line.text,
		"&#x110000; &#1114112; &#xD800; &#57343; \u{10FFFF} \u{1F600}",
	);
});

test("retains untimed TTML text and infers a missing non-final word end", () => {
	const [line] = parseLRC(
		'<tt><p begin="1s" end="4s">Lead <span begin="1s">one</span> and <span begin="2s">two</span><span> now</span><span begin="3s" end="4s"> three</span>!</p></tt>',
	);
	assert.equal(line.text, "Lead one and two now three!");
	assert.deepEqual(line.words, [
		{ text: "Lead one and ", startMs: 1000, endMs: 2000 },
		{ text: "two now", startMs: 2000, endMs: 3000 },
		{ text: " three!", startMs: 3000, endMs: 4000 },
	]);
});

test("bounds a main lyric by the next main line and retains a single timed backing word", () => {
	const lines = parseLRC(
		'<tt><p begin="1s">Lead<span ttm:role="x-bg"><span begin="1s" end="1.6s">Echo</span></span></p><p begin="3s">Next</p></tt>',
	);
	const [lead, backing] = toAmllLyricLines(lines, 10);
	assert.equal(lead.startTime, 1000);
	assert.equal(lead.endTime, 3000);
	assert.equal(lines[1].time, 1);
	assert.equal(lines[1].endTime, 1.6);
	assert.deepEqual(lines[1].words, [
		{ text: "Echo", startMs: 1000, endMs: 1600 },
	]);
	assert.equal(backing.isBG, true);
	assert.equal(backing.startTime, 1000);
	assert.equal(backing.endTime, 1600);
});

test("extracts a translation before romanization at the same LRC timestamp", () => {
	const [line] = parseLRC(
		"[00:02.00]光の中へ\n[00:02.00]走向光芒之中\n[00:02.00]hikari no naka e",
	);
	assert.equal(line.text, "光の中へ");
	assert.equal(line.translation, "走向光芒之中");
	assert.equal(line.romanization, "hikari no naka e");
});

test("preserves ordinary parentheses inside YRC words", () => {
	const [line] = parseLRC(
		"[1000,2000](1000,1000,0)Hello (again) (2000,1000,0)world (live)",
	);
	assert.equal(line.text, "Hello (again) world (live)");
	assert.deepEqual(line.words, [
		{ text: "Hello (again) ", startMs: 1000, endMs: 2000 },
		{ text: "world (live)", startMs: 2000, endMs: 3000 },
	]);
});

test("singing lookup shares rendered first words and clears pauses after a seek", () => {
	const lines = parseLRC(
		[
			"[00:01.000]<00:04.000>One <00:04.400>two<00:05.000>",
			"[00:02.000]<00:02.000>Three <00:02.300>four<00:03.000>",
			"[00:07.000]Five",
			"[00:08.000]",
		].join("\n"),
	);
	const index = createSingingLyricIndex(lines, 10);
	assert.deepEqual(
		[1, 2, 2.999, 3, 4, 5, 7, 8, 2].map(index),
		[-1, 1, 1, -1, 0, -1, 2, -1, 1],
	);
});
