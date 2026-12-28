import assert from "node:assert/strict";
import { test } from "node:test";
import { isInstrumentalLyrics, lyricIndexAt, parseLRC } from "./media-text";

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
