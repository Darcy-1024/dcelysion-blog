import assert from "node:assert/strict";
import test from "node:test";
import {
	changedPostUrls,
	notifyPublishedPosts,
	publicPostInventory,
} from "./indexnow.mjs";

const origin = "https://blog.dcelysion.cn";
const url = `${origin}/posts/public/`;
const key = "test-key-1234";
const revision = "a".repeat(40);
const version = {
	sourceRevision: revision,
	releaseId: `blog-${revision}`,
	deploymentEligible: true,
	buildProvenance: "github-actions",
};

test("only rendered public posts are eligible, and unchanged or withdrawn URLs are not sent", () => {
	const current = publicPostInventory(
		[
			{ id: "public", password: false },
			{ id: "nested/中文.mdx", password: false },
			{ id: "encrypted", password: true },
			{ id: "unknown" },
			{ id: "draft", password: false },
			{ id: "public/../private", password: false },
		],
		[
			{ path: "posts/public/index.html", sha256: "one" },
			{ path: "posts/nested/中文/index.html", sha256: "two" },
			{ path: "posts/encrypted/index.html", sha256: "three" },
			{ path: "posts/unknown/index.html", sha256: "four" },
			{ path: "posts/public/../private/index.html", sha256: "five" },
		],
	);
	const nested = `${origin}/posts/nested/%E4%B8%AD%E6%96%87/`;
	assert.deepEqual(current, { [url]: "one", [nested]: "two" });
	assert.deepEqual(
		changedPostUrls(current, {
			[url]: "one",
			[`${origin}/posts/withdrawn/`]: "old",
		}),
		[nested],
	);
});

test("a missing inventory establishes a baseline, while an empty inventory submits new posts", () => {
	const current = { [url]: "one" };
	assert.deepEqual(changedPostUrls(current, undefined), []);
	assert.deepEqual(changedPostUrls(current, {}), [url]);
});

test("waits for the exact production revision and proof before posting only canonical URLs", async () => {
	let checks = 0;
	let posted = 0;
	const statuses = await notifyPublishedPosts({
		key,
		revision,
		urls: [url],
		attempts: 3,
		wait: async () => {},
		fetcher: async (target, options) => {
			assert.equal(options.redirect, "error");
			if (target === `${origin}/__route/version.json`) {
				checks++;
				return Response.json(
					checks === 1 ? { ...version, sourceRevision: "old" } : version,
				);
			}
			if (target === `${origin}/indexnow.txt`)
				return new Response(checks === 2 ? "old key" : key);
			assert.equal(target, "https://api.indexnow.org/indexnow");
			assert.equal(checks, 3);
			assert.equal(options.method, "POST");
			assert.deepEqual(JSON.parse(options.body), {
				host: "blog.dcelysion.cn",
				key,
				keyLocation: `${origin}/indexnow.txt`,
				urlList: [url],
			});
			posted++;
			return new Response(null, { status: 202 });
		},
	});
	assert.deepEqual(statuses, [202]);
	assert.equal(posted, 1);
});

test("unavailable production proof prevents any submission; unchanged inventory sends no requests", async () => {
	await assert.rejects(
		notifyPublishedPosts({
			key,
			revision,
			urls: [url],
			attempts: 1,
			fetcher: async (target) => {
				assert.notEqual(target, "https://api.indexnow.org/indexnow");
				return new Response(null, { status: 404 });
			},
		}),
		/not available/,
	);
	assert.deepEqual(
		await notifyPublishedPosts({
			key,
			revision,
			urls: [],
			fetcher: assert.fail,
		}),
		[],
	);
});
