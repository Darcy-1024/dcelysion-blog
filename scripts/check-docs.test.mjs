import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkDocs } from "./check-docs.mjs";

const requirements = "Requires **Node.js ≥ 22.23.4** and **pnpm 11.22.0**.\n";
const manifest = {
	engines: { node: ">=22.23.4" },
	packageManager: "pnpm@11.22.0",
	scripts: { "check:docs": "node scripts/check-docs.mjs" },
};

async function fixture(t, overrides) {
	const root = await mkdtemp(path.join(tmpdir(), "check-docs-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	execFileSync("git", ["init", "--quiet"], { cwd: root });
	const files = {
		"package.json": JSON.stringify(manifest),
		"README.md": requirements,
		"README.en.md": requirements,
		...overrides,
	};
	for (const [file, source] of Object.entries(files)) {
		const target = path.join(root, file);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, source);
	}
	return root;
}

test("checks untracked engineering Markdown and resolves relative references", async (t) => {
	const root = await fixture(t, {
		".gitignore": "ignored/\n",
		"README.md": `${requirements}
[Relative](docs/Guide.MD?mode=full#%E9%83%A8%E7%BD%B2-1) and [reference][guide].
[HTML](docs/page.html#section) and [source lines](scripts/example.js#L1-L2).

[guide]: docs/Guide.MD#legacy

<picture>
  <source srcset="docs/figure.png 1x, docs/figure%20large.png 2x">
  <img src="docs/figure.png">
</picture>

\`[literal](does-not-exist.md)\` and \`corepack pnpm check:docs\`.

\`\`\`markdown
[example](C:/Users/example/private.md)
<img src="not-a-file.png">
pnpm nonexistent-script
\`\`\`

    [indented example](not-a-file.md)

<!-- [comment](not-a-file.md) -->

[Site route](/archive/) and [external](https://example.test/not-a-file).
`,
		"docs/Guide.MD": '# 部署\n\n# 部署\n\n<a name="legacy"></a>\n',
		"docs/page.html": '<html><main id="section"></main></html>\n',
		"docs/figure.png": "",
		"docs/figure large.png": "",
		"scripts/example.js": "// first\n// second\n",
		"ignored/notes.md": "[missing](nonexistent.md)\n",
		"src/content/posts/private.md": "[missing](nonexistent.md)\n",
	});
	const { files, diagnostics } = await checkDocs(root);
	assert.deepEqual(files, ["README.en.md", "README.md", "docs/Guide.MD"]);
	assert.deepEqual(diagnostics, []);
});

test("reports incorrect references and README versions while warning about archive links and unknown scripts", async (t) => {
	const root = await fixture(t, {
		"README.md": [
			"Node.js ≥ 22.1.0 and pnpm 11.1.0.",
			"",
			"[directory case](Docs/Guide.md)",
			"[file case](docs/guide.md)",
			"[missing anchor](docs/Guide.md#absent)",
			"[developer file](C:/Users/example/private.md)",
			'<a href="/home/example/private.md">developer file</a>',
			"[invalid escape](docs/%z.md)",
			"[outside repo](../elsewhere.md)",
			"[source range](docs/script.js#L2-L4)",
			"`pnpm run absent-script`",
			"",
		].join("\n"),
		"docs/Guide.md": "# Heading\n",
		"docs/script.js": "// first\n// second\n",
		"docs/archive/Old.md": "[historical location](old.md)\n",
	});
	const { diagnostics } = await checkDocs(root);
	assert.deepEqual(
		diagnostics.map(({ file, line, severity }) => [file, line, severity]),
		[
			["docs/archive/Old.md", 1, "warning"],
			["README.md", 1, "error"],
			["README.md", 1, "error"],
			["README.md", 3, "error"],
			["README.md", 4, "error"],
			["README.md", 5, "error"],
			["README.md", 6, "error"],
			["README.md", 7, "error"],
			["README.md", 8, "error"],
			["README.md", 9, "error"],
			["README.md", 10, "error"],
			["README.md", 11, "warning"],
		],
	);
	const messages = diagnostics.map(({ message }) => message).join("\n");
	assert.match(messages, /Node\.js declaration should match package\.json/);
	assert.match(messages, /pnpm declaration should match package\.json/);
	assert.match(messages, /path case mismatch \(Docs should be docs\)/);
	assert.match(
		messages,
		/path case mismatch \(guide\.md should be Guide\.md\)/,
	);
	assert.match(messages, /anchor #absent does not exist/);
	assert.match(messages, /local absolute path/);
	assert.match(messages, /invalid URL encoding/);
	assert.match(messages, /path leaves the repository/);
	assert.match(messages, /line anchor outside the target's 2 lines/);
	assert.match(messages, /pnpm script "absent-script" is absent/);
});

test("CLI reports scanned files and fails when an active link breaks", async (t) => {
	const root = await fixture(t, {
		"docs/archive/Old.md": "[historical location](old.md)\n",
	});
	let cli = fileURLToPath(new URL("./check-docs.mjs", import.meta.url));
	if (process.platform === "win32") {
		const directory = path.dirname(cli);
		cli = path.join(
			path.dirname(directory),
			path.basename(directory).toUpperCase(),
			path.basename(cli),
		);
	}
	const run = () =>
		spawnSync(process.execPath, [cli], { cwd: root, encoding: "utf8" });
	const success = run();
	assert.equal(success.status, 0, success.stderr);
	assert.match(
		success.stdout,
		/Checked 3 engineering Markdown files\. 0 errors, 1 warnings\./,
	);
	await writeFile(
		path.join(root, "README.md"),
		`${requirements}\n[broken](missing.md)\n`,
	);
	const failure = run();
	assert.equal(failure.status, 1, failure.stderr);
	assert.match(failure.stdout, /README\.md:3: error: target does not exist/);
	await rm(path.join(root, "README.en.md"));
	const missing = run();
	assert.equal(missing.status, 1, missing.stderr);
	assert.match(
		missing.stdout,
		/README\.en\.md:1: error: required README is missing/,
	);
});
