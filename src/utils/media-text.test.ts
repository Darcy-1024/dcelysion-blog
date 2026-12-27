import assert from "node:assert/strict";
import { test } from "node:test";
import { lyricIndexAt, parseLRC } from "./media-text";

test("lyric lookup follows sorted timestamps, ties and backwards seeks", () => {
	const lines = parseLRC("[00:05.00]C\n[00:01.00]A\n[00:01.000]B");
	assert.equal(lyricIndexAt([], 0), -1);
	assert.deepEqual(
		[0, 1, 4.99, 5, 12, 1.1, 0].map((t) => lyricIndexAt(lines, t)),
		[-1, 1, 1, 2, 2, 1, -1],
	);
});
