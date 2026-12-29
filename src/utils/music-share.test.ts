import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildTrackShareUrl,
	cleanSharedTrackUrl,
	resolveSharedTrackIndex,
} from "./music-share";

const musicUrl = "https://example.test/blog/music/";

test("track links keep the page path and encode only the track ID", () => {
	const href = buildTrackShareUrl(`${musicUrl}?source=old#queue`, "曲目+&");
	assert.equal(href, `${musicUrl}?track=%E6%9B%B2%E7%9B%AE%2B%26`);
});

test("shared tracks match exact IDs and distinguish absent and unknown IDs", () => {
	const tracks = [{}, { id: "first" }, { id: "曲目+&" }];
	assert.equal(
		resolveSharedTrackIndex(
			tracks,
			new URL(buildTrackShareUrl(musicUrl, "曲目+&")),
		),
		2,
	);
	assert.equal(resolveSharedTrackIndex(tracks, new URL(musicUrl)), null);
	assert.equal(
		resolveSharedTrackIndex(tracks, new URL("?track=", musicUrl)),
		null,
	);
	assert.equal(
		resolveSharedTrackIndex(tracks, new URL("?track=First", musicUrl)),
		-1,
	);
});

test("cleaning a track link keeps other parameters and the hash", () => {
	assert.equal(
		cleanSharedTrackUrl(
			`${musicUrl}?track=first&source=queue&track=second#queue`,
		),
		`${musicUrl}?source=queue#queue`,
	);
	assert.equal(cleanSharedTrackUrl(`${musicUrl}?track=first`), musicUrl);
});
