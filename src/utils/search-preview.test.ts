import assert from "node:assert/strict";
import { test } from "node:test";
import { searchArticles, searchPreview } from "./search-preview";

test("quick search distinguishes an unavailable index from no hits", async (t) => {
	const browser: Partial<Window> = {};
	Reflect.set(globalThis, "window", browser);
	t.after(() => {
		Reflect.deleteProperty(globalThis, "window");
	});
	await assert.rejects(
		searchPreview("a", () => true),
		/unavailable/,
	);
	browser.pagefind = { search: async () => ({ results: [] }) };
	assert.deepEqual(await searchPreview("a", () => true), {
		items: [],
		total: 0,
	});
});

test("outdated queries stop before fetching fragments, current queries read at most five", async (t) => {
	let reads = 0;
	const results = Array.from({ length: 30 }, (_, i) => ({
		data: async () => {
			reads++;
			return { url: `/${i}`, meta: { title: String(i) }, excerpt: "" };
		},
	}));
	let current = true;
	const browser: Partial<Window> = {
		pagefind: {
			search: async (term) => {
				if (term === "old") current = false;
				return { results };
			},
		},
	};
	Reflect.set(globalThis, "window", browser);
	t.after(() => {
		Reflect.deleteProperty(globalThis, "window");
	});
	assert.equal(await searchPreview("old", () => current), undefined);
	assert.equal(reads, 0);
	current = true;
	const preview = await searchPreview("new", () => current);
	assert.equal(preview?.total, 30);
	assert.equal(preview?.items.length, 5);
	assert.equal(reads, 5);
});

test("single and multi-word searches include all 26 matches and show five previews", async (t) => {
	const matches = Array.from({ length: 26 }, (_, i) => ({
		url: `/article/${i}`,
		meta: { title: `Astro Swup ${i}` },
		excerpt: "",
	}));
	const falsePositive = {
		url: "/unrelated/",
		meta: { title: "Unrelated" },
		excerpt: "",
	};
	const browser: Partial<Window> = {
		pagefind: {
			search: async (query) => ({
				results: (query === "astro"
					? matches
					: [...matches, falsePositive]
				).map((item) => ({ data: async () => item })),
			}),
		},
	};
	Reflect.set(globalThis, "window", browser);
	t.after(() => {
		Reflect.deleteProperty(globalThis, "window");
	});
	for (const query of ["astro", "astro swup"]) {
		assert.deepEqual(await searchArticles(query, () => true), matches);
		assert.deepEqual(await searchPreview(query, () => true), {
			items: matches.slice(0, 5),
			total: 26,
		});
	}
});
