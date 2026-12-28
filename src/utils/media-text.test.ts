import assert from "node:assert/strict";
import { test } from "node:test";
import {
	isInstrumentalLyrics,
	lyricIndexAt,
	parseLRC,
	wordProgressAt,
} from "./media-text";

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
