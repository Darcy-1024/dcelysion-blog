import assert from "node:assert/strict";
import { test } from "node:test";
import {
	canTrackDeskEvents,
	createReadVisit,
	deskLinkEvent,
	publicSearchTerms,
	searchEventData,
	stripTelemetryAddress,
} from "../../src/utils/desk-events-contract.js";

const domains = ["blog.example.test", "mirror.example.test"];
const base = "https://blog.example.test/posts/name/";

test("collector is restricted to public top-level HTTPS on a configured host", () => {
	const permitted = (href: string, embedded = false) =>
		canTrackDeskEvents(new URL(href), domains, embedded);
	assert.equal(permitted(base), true);
	assert.equal(
		permitted("https://mirror.example.test/search/?q=private"),
		true,
	);
	assert.equal(permitted(base, true), false);
	for (const href of [
		"http://blog.example.test/posts/name/",
		"https://blog.example.test:11775/posts/name/",
		"http://127.0.0.1:11775/posts/name/",
		"https://blog.example.test.preview.example.test/posts/name/",
		"https://blog.example.test/admin/",
		"https://blog.example.test/%61dmin/",
		"https://blog.example.test/__admin_media/file.avif",
		"https://blog.example.test/private/",
		"https://blog.example.test/preview/article",
		`${base}?__preview_token=private`,
	]) {
		assert.equal(permitted(href), false, href);
	}
});

test("a reading visit measures foreground activity, records reaching the end and settles once", () => {
	const read = createReadVisit(0, true);
	read.visibility(5000, false);
	read.reachEnd();
	read.activity(65_000);
	read.visibility(100_000, true);
	read.activity(105_000);
	read.reachEnd();
	assert.deepEqual(read.finish(170_999), { seconds: 70, complete: 1 });
	assert.equal(read.finish(171_000), undefined);

	const nextVisit = createReadVisit(200_000, true);
	nextVisit.visibility(200_890, false);
	nextVisit.reachEnd();
	assert.deepEqual(nextVisit.finish(240_000), { seconds: 0, complete: 0 });
});

test("search payloads only identify exactly matching public labels", () => {
	const longestAllowedLabel = "文".repeat(30);
	const terms = publicSearchTerms([
		longestAllowedLabel,
		longestAllowedLabel + "字",
		"文章1234",
		"文章12345",
		"文章１２３４５",
		"写作",
		"Astro",
		"a@example.test",
		"123456",
	]);
	assert.deepEqual(searchEventData("  ASTRO ", true, terms), {
		term: "Astro",
		empty: 1,
	});
	assert.deepEqual(searchEventData("写作", false, terms), {
		term: "写作",
		empty: 0,
	});
	for (const term of [longestAllowedLabel, "文章1234"]) {
		assert.deepEqual(searchEventData(term, false, terms), { term, empty: 0 });
	}
	for (const term of [
		"a@example.test",
		"123456",
		longestAllowedLabel + "字",
		"文章12345",
		"文章１２３４５",
		"private writing",
		"Astro docs",
	]) {
		assert.deepEqual(searchEventData(term, true, terms), { empty: 1 });
	}
});

test("friend and feed intent take precedence over general outbound tracking", () => {
	const classify = (href: string, friend = false, outbound = true) =>
		deskLinkEvent(href, base, friend, outbound, domains);
	assert.deepEqual(
		classify("https://FRIEND.EXAMPLE:8443/secret?q=private", true),
		{
			name: "dc-friend",
			data: { host: "friend.example" },
		},
	);
	assert.deepEqual(classify("https://friend.example/", true, false), {
		name: "dc-friend",
		data: { host: "friend.example" },
	});
	assert.deepEqual(classify("/rss/"), { name: "dc-rss" });
	assert.deepEqual(classify("https://mirror.example.test/rss.xml"), {
		name: "dc-rss",
	});
	assert.deepEqual(classify("https://third.example/page?token=1"), {
		name: "outbound-link-click",
		data: { url: "https://third.example" },
	});
	assert.equal(classify("https://third.example/page", false, false), undefined);
	assert.equal(classify("/atom.xml"), undefined);
	assert.equal(classify("mailto:user@example.test"), undefined);
	assert.equal(classify("https://u:secret@third.example"), undefined);
	assert.equal(classify("https://mirror.example.test/"), undefined);
});

test("page and event addresses shed query, credentials and fragments before transport", () => {
	assert.deepEqual(
		stripTelemetryAddress(
			{
				url: "/search/?q=person%40example.test#private-id",
				referrer: "https://friend.example/private/ref?token=secret",
				name: "dc-search",
				data: { empty: 1 },
			},
			base,
		),
		{
			url: "/search/",
			referrer: "https://friend.example",
			name: "dc-search",
			data: { empty: 1 },
		},
	);
	assert.deepEqual(
		stripTelemetryAddress(
			{ url: "/posts/name/#next", referrer: "https://u:pass@third.example/" },
			base,
		),
		{ url: "/posts/name/", referrer: "" },
	);
});
