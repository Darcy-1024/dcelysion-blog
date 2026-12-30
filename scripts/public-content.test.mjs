import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseArgs } from "node:util";
import vm from "node:vm";
import sanitizeHtml from "sanitize-html";
import ts from "typescript";
import * as registry from "../src/config/pageRegistry";
import * as dateUtils from "../src/utils/date-utils";
import * as creationMeta from "../src/utils/post-creation-meta";
import * as recommendations from "../src/utils/post-recommendations";

function readSource(path) {
	return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

async function loadModule(path, modules, { prod = false } = {}) {
	const { outputText } = ts.transpileModule(
		readSource(path).replaceAll("import.meta.env.PROD", String(prod)),
		{
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
				esModuleInterop: true,
			},
		},
	);
	const exports = {};
	const run = vm.runInThisContext(
		`(async (exports, require, process) => {
		${outputText}
	})`,
		{ filename: path },
	);
	await run(
		exports,
		(id) => {
			assert.ok(Object.hasOwn(modules, id), `Missing test dependency ${id}`);
			return modules[id];
		},
		{ env: {} },
	);
	return exports;
}

const i18n = { i18n: (key) => key };
const labels = {
	default: { passwordProtectedRss: "Protected" },
	__esModule: true,
};
const urls = { url: (path) => path, getPostUrlBySlug: (id) => `/posts/${id}/` };
const site = new URL("https://example.test");
const siteConfig = {
	title: "Blog",
	site_url: site.href,
	pages: registry.resolvePageFlags({}, { dynamic: false }),
};

function post(id, data = {}, body = `Body for ${id}`) {
	return {
		id,
		body,
		data: {
			title: id,
			published: new Date("2026-01-01"),
			description: "",
			...data,
		},
	};
}

test("public projections keep draft previews local and redact protected entries", async () => {
	const posts = [
		post(
			"public",
			{ description: "Public description" },
			"Public body\n<llm-exclude>Hidden section</llm-exclude>",
		),
		post("index-only", { llmExclude: true }),
		post("draft", { draft: true, description: "Draft description" }),
		post("protected", {
			encrypted: true,
			password: "Private password",
			passwordHint: "Private hint",
			description: "Private description",
			summary: "Private summary",
			related: ["Private relation"],
		}),
	];
	const deps = {
		"astro:content": {
			getCollection: async (_name, filter) => posts.filter(filter),
			render: async ({ id }) => {
				assert.ok(id === "public" || id === "index-only");
				return { Content: `<p>Rendered ${id}</p>` };
			},
		},
		"@i18n/i18nKey": labels,
		"@i18n/translation": i18n,
		"@utils/post-creation-meta": creationMeta,
		"@utils/post-recommendations": recommendations,
		"@utils/url-utils": urls,
		"@/config": { siteConfig },
		"@/config/pageRegistry": registry,
	};
	const contentPath = "src/utils/content-utils.ts";
	const content = await loadModule(contentPath, deps);
	const production = await loadModule(contentPath, deps, { prod: true });
	const list = await content.getSortedPostsList();
	const ids = (entries) => entries.map(({ id }) => id);
	assert.deepEqual(ids(list), ["draft", "index-only", "protected", "public"]);
	assert.deepEqual(ids(await production.getSortedPostsList()), [
		"index-only",
		"protected",
		"public",
	]);
	assert.deepEqual(ids(list.filter(content.hasPublicPostContent)), [
		"index-only",
		"public",
	]);
	assert.equal(
		content.getPublicPostDescription(
			{ encrypted: true, description: "Private" },
			"Private excerpt",
		),
		"",
	);
	const protectedEntry = list.find(({ id }) => id === "protected");
	assert.equal(protectedEntry.data.description, "");
	assert.doesNotMatch(
		JSON.stringify(protectedEntry),
		/Private|\bbody\b|passwordHint|"password"/,
	);

	const meta = await loadModule("src/pages/api/allPostMeta.json.ts", {
		"@/utils/content-utils": content,
		"@/utils/date-utils": dateUtils,
	});
	const metadata = await (await meta.GET()).json();
	assert.deepEqual(ids(metadata), ["index-only", "protected", "public"]);
	assert.equal(metadata[1].password, true);
	assert.equal(metadata[1].description, "");

	const llmDeps = { ...deps, "@utils/content-utils": content, typescript: ts };
	const index = await loadModule("src/pages/llms.txt.ts", llmDeps);
	const full = await loadModule("src/pages/llms-full.txt.ts", llmDeps);
	const indexText = await (await index.GET({ site })).text();
	const fullText = await (await full.GET({ site })).text();
	assert.match(indexText, /\/posts\/index-only\//);
	assert.match(indexText, /Public description/);
	assert.doesNotMatch(indexText, /\/posts\/(?:draft|protected)\//);
	assert.match(fullText, /Public body/);
	assert.doesNotMatch(
		fullText,
		/Hidden section|\/posts\/(?:draft|protected|index-only)\//,
	);

	const feed = await loadModule("src/utils/feed-utils.ts", {
		...llmDeps,
		"astro:container": { loadRenderers: async () => [] },
		"astro/container": {
			experimental_AstroContainer: {
				create: async () => ({ renderToString: async (body) => body }),
			},
		},
		"@astrojs/mdx/container-renderer": { getContainerRenderer: () => ({}) },
		"@astrojs/svelte/container-renderer": { getContainerRenderer: () => ({}) },
		"@/utils/dynamic-server": {},
		"sanitize-html": sanitizeHtml,
	});
	const entries = await feed.renderFeedEntries(posts, { site });
	assert.deepEqual(
		entries.map(({ title }) => title),
		["public", "index-only", "protected"],
	);
	assert.equal(entries[2].description, "");
	assert.equal(entries[2].content, "Protected");
	assert.equal(entries[2].isPasswordProtected, true);
	for (const includeContent of [true, false]) {
		const atom = feed.buildAtomFeed({
			site,
			title: "Blog",
			subtitle: "",
			authorName: "Author",
			generator: "Test",
			entries: await feed.renderFeedEntries(posts, { site, includeContent }),
			includeContent,
		});
		assert.match(atom, /<summary type="text">Public description<\/summary>/);
		const protectedXml = atom
			.match(/<entry>[\s\S]*?<\/entry>/g)
			.find((entry) => entry.includes("/posts/protected/"));
		assert.doesNotMatch(protectedXml, /<summary|Private/);
		assert.match(protectedXml, /<content [^>]+>.*Protected.*<\/content>/);
	}
});

test("dynamic JSON follows the page switch before reading local entries", async () => {
	let reads = 0;
	const config = { pages: registry.resolvePageFlags({}, { dynamic: false }) };
	const { GET } = await loadModule("src/pages/api/dynamic.json.ts", {
		"@/config/pageRegistry": registry,
		"@/config/siteConfig": { siteConfig: config },
		"@/utils/dynamic-server": {
			getLocalDynamicEntries: async () => {
				reads++;
				return [{ id: "local" }];
			},
		},
	});
	const response = await GET();
	assert.equal(response.status, 200);
	assert.equal(
		response.headers.get("Content-Type"),
		"application/json; charset=utf-8",
	);
	assert.deepEqual(await response.json(), []);
	assert.equal(reads, 0);
	config.pages.dynamic = true;
	assert.deepEqual(await (await GET()).json(), [{ id: "local" }]);
	assert.equal(reads, 1);
});

test("disabled series skips lookup and retains chronological post navigation", async () => {
	const source = readSource("src/pages/posts/[...slug].astro");
	const navigation = source.slice(
		source.indexOf("const seriesData"),
		source.indexOf("const navigationIds"),
	);
	const run = vm.runInThisContext(`(async ({
		siteConfig, getSeriesPosts, isRouteEnabled, pageRegistry, entry, neighbors
	}) => {
		${navigation}
		return { seriesData, showPostNavigation };
	})`);
	const config = {
		pages: registry.resolvePageFlags({}, { series: false }),
		post: { postNavigation: true },
	};
	let reads = 0;
	const input = {
		...registry,
		siteConfig: config,
		entry: {},
		neighbors: { nextSlug: "next" },
		getSeriesPosts: async () => {
			reads++;
			return { seriesName: "Series" };
		},
	};
	assert.deepEqual(await run(input), {
		seriesData: null,
		showPostNavigation: true,
	});
	assert.equal(reads, 0);
	config.pages.series = true;
	assert.deepEqual(await run(input), {
		seriesData: { seriesName: "Series" },
		showPostNavigation: false,
	});
	assert.equal(reads, 1);
});

test("external sync defaults to desk page flags and accepts explicit sources", async () => {
	const synced = [];
	const args = [];
	const deps = {
		"node:util": { parseArgs: (options) => parseArgs({ ...options, args }) },
		"../src/config/externalSources": {
			externalSources: { bangumi: {}, bilibili: {} },
			isExternalSource: (source) => ["bangumi", "bilibili"].includes(source),
			externalAccount: () => "test",
		},
		"../src/config/manifest-adapters": {
			desk: { pages: { bangumi: false, bilibili: true } },
		},
		"../src/config/pageRegistry": registry,
		"./external/sync": {
			syncExternalSource: async (source) => {
				synced.push(source);
				return `Synced test fixture ${source}`;
			},
		},
	};
	await loadModule("scripts/sync-external.ts", deps);
	assert.deepEqual(synced, ["bilibili"]);
	args.push("bangumi");
	await loadModule("scripts/sync-external.ts", deps);
	assert.deepEqual(synced, ["bilibili", "bangumi"]);
});
