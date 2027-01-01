import { execFileSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import GithubSlugger from "github-slugger";
import { fromHtml } from "hast-util-from-html";
import { toString as markdownText } from "mdast-util-to-string";
import { SKIP, visit } from "unist-util-visit";

const ROOT_READMES = ["README.md", "README.en.md"];
const MARKDOWN = /\.md$/i;
const HTML = /\.html?$/i;
const CONTENT_DIR = "src/content";
const SOURCE_LINES = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/;
const PNPM_BUILT_INS = new Set(
	"add audit bin c cache config create deploy dlx env exec fetch help i import init install install-test link list ln ls outdated pack patch patch-commit patch-remove prune publish rebuild remove restart rm root run self-update server setup stage start stop store t test unlink unpublish up update view why".split(
		" ",
	),
);

async function createMarkdownParser() {
	const processor = await createMarkdownProcessor({
		gfm: true,
		smartypants: false,
		syntaxHighlight: false,
		remarkPlugins: [
			() => (tree, file) => {
				file.data.astro.frontmatter.tree = tree;
			},
		],
	});
	return async (source) => {
		const frontmatter = {};
		await processor.render(source, { frontmatter });
		return frontmatter.tree;
	};
}

// Read the URL of each srcset candidate, allowing commas within data URLs.
function* srcsetUrls(srcset) {
	let remaining = srcset.trimStart();
	while (remaining) {
		const match = /^[,\s]*([^\s]+)/.exec(remaining);
		if (!match) break;
		const url = match[1];
		yield url.replace(/,+$/, "");
		remaining = remaining.slice(match[0].length);
		if (!url.endsWith(",")) {
			const separator = remaining.indexOf(",");
			if (separator === -1) break;
			remaining = remaining.slice(separator + 1);
		}
		remaining = remaining.trimStart();
	}
}

function collectHtml(source, firstLine, anchors, links) {
	const tree = fromHtml(source, { fragment: true });
	visit(tree, "element", (node) => {
		const { tagName, properties } = node;
		if (["pre", "code", "script", "style", "template"].includes(tagName)) {
			return SKIP;
		}
		if (typeof properties.id === "string") anchors.add(properties.id);
		if (tagName === "a" && typeof properties.name === "string") {
			anchors.add(properties.name);
		}
		const line = firstLine + (node.position?.start.line ?? 1) - 1;
		if (
			["a", "area", "link"].includes(tagName) &&
			typeof properties.href === "string"
		) {
			links.push({ url: properties.href, line });
		}
		if (tagName === "img" || tagName === "source") {
			if (typeof properties.src === "string") {
				links.push({ url: properties.src, line });
			}
			if (typeof properties.srcSet === "string") {
				for (const url of srcsetUrls(properties.srcSet))
					links.push({ url, line });
			}
		}
	});
}

async function inspectMarkdown(parse, source) {
	const tree = await parse(source);
	const headings = new GithubSlugger();
	const anchors = new Set();
	const links = [];
	const definitions = new Map();
	const commands = [];
	const paragraphs = [];
	visit(tree, "definition", (node) => {
		if (!definitions.has(node.identifier)) {
			definitions.set(node.identifier, node.url);
		}
	});
	visit(tree, (node) => {
		const line = node.position?.start.line ?? 1;
		switch (node.type) {
			case "heading":
				anchors.add(
					headings.slug(markdownText(node, { includeHtml: false }).trim()),
				);
				break;
			case "link":
			case "image":
				links.push({ url: node.url, line });
				break;
			case "linkReference":
			case "imageReference": {
				const url = definitions.get(node.identifier);
				if (url !== undefined) links.push({ url, line });
				break;
			}
			case "html":
				collectHtml(node.value, line, anchors, links);
				break;
			case "inlineCode": {
				const command =
					/^(?:corepack\s+)?pnpm\s+(?:(run)\s+)?([\w:-]+)(?=\s|$)/.exec(
						node.value.trim(),
					);
				if (
					command &&
					!command[2].startsWith("-") &&
					(command[1] || !PNPM_BUILT_INS.has(command[2]))
				) {
					commands.push({ name: command[2], line });
				}
				break;
			}
			case "paragraph":
				paragraphs.push({
					text: markdownText(node, {
						includeHtml: false,
						includeImageAlt: false,
					}),
					line,
				});
				break;
		}
	});
	return { anchors, links, commands, paragraphs };
}

function isLocalAbsolute(value) {
	return /^(?:file:|[a-z]:[\\/]|\\|\/(?:Users|home|mnt|tmp|var|opt|srv|private|Volumes|usr|etc|root|workspaces?)(?:\/|$))/i.test(
		value,
	);
}

async function linkIssue(file, destination, findTarget, loadDoc, loadText) {
	const url = destination.trim();
	if (isLocalAbsolute(url)) return "local absolute path";
	if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) return;
	let [pathname, fragment = ""] = url.split(/#(.*)/s, 2);
	try {
		pathname = decodeURIComponent(pathname.split("?", 1)[0]);
		fragment = decodeURIComponent(fragment);
	} catch {
		return "invalid URL encoding";
	}
	if (isLocalAbsolute(pathname)) return "local absolute path";
	if (pathname.startsWith("/")) return; // Site-root URLs are outside the relative link check.
	const target = pathname
		? path.posix.normalize(
				path.posix.join(
					path.posix.dirname(file),
					pathname.replaceAll("\\", "/"),
				),
			)
		: file;
	if (target === ".." || target.startsWith("../"))
		return "path leaves the repository";
	if (pathname) {
		const result = await findTarget(target.replace(/\/$/, ""));
		if (result.issue) return result.issue;
		if (pathname.endsWith("/") && !result.isDirectory)
			return "expected a directory";
		if (result.isDirectory) return;
	}
	if (!fragment || target.toLowerCase().startsWith(`${CONTENT_DIR}/`)) return;
	if (MARKDOWN.test(target)) {
		const { anchors } = await loadDoc(target);
		if (anchors.has(fragment)) return;
	} else if (HTML.test(target)) {
		const anchors = new Set();
		collectHtml(await loadText(target), 1, anchors, []);
		if (anchors.has(fragment)) return;
	}
	const lines = SOURCE_LINES.exec(fragment);
	if (lines) {
		const first = Number(lines[1]);
		const last = Number(lines[2] ?? lines[1]);
		const lineCount = (await loadText(target))
			.replace(/\r?\n$/, "")
			.split(/\r?\n/).length;
		if (first > last || last > lineCount)
			return `line anchor outside the target's ${lineCount} lines`;
	} else if (MARKDOWN.test(target) || HTML.test(target)) {
		return `anchor #${fragment} does not exist`;
	}
}

function versionIssues(paragraphs, manifest) {
	const issues = [];
	for (const [name, declaration, expected] of [
		[
			"Node.js",
			/\bNode\.js\s*(>=|≥|=|>|<=|≤|<|\^|~)?\s*v?(\d+\.\d+\.\d+)(?![\w-]|\.\d)/gi,
			manifest.engines.node,
		],
		[
			"pnpm",
			/\bpnpm\s*(>=|≥|=|>|<=|≤|<|\^|~|@)?\s*v?(\d+\.\d+\.\d+)(?![\w-]|\.\d)/gi,
			manifest.packageManager.slice("pnpm@".length).split("+", 1)[0],
		],
	]) {
		let found = false;
		for (const { text, line } of paragraphs) {
			for (const match of text.matchAll(declaration)) {
				found = true;
				const operator =
					{ "≥": ">=", "≤": "<=", "=": "", "@": "" }[match[1]] ??
					match[1] ??
					"";
				if (`${operator}${match[2]}` !== expected.replace(/\s/g, "")) {
					issues.push({
						line,
						message: `${name} declaration should match package.json (${expected})`,
					});
				}
			}
		}
		if (!found)
			issues.push({
				line: 1,
				message: `missing ${name} declaration from package.json (${expected})`,
			});
	}
	return issues;
}

function isMissing(error) {
	return error.code === "ENOENT" || error.code === "ENOTDIR";
}

function workingTreeMarkdown(root) {
	const entries = execFileSync(
		"git",
		[
			"ls-files",
			"-z",
			"--cached",
			"--others",
			"--exclude-standard",
			"--",
			":(icase,glob)**/*.md",
			`:(icase,exclude)${CONTENT_DIR}`,
		],
		{
			cwd: root,
			encoding: "utf8",
		},
	);
	return [...new Set(entries.split("\0").filter(Boolean))].sort();
}

export async function checkDocs(root = process.cwd()) {
	const parse = await createMarkdownParser();
	const read = (file) => readFile(path.join(root, file), "utf8");
	const manifest = JSON.parse(await read("package.json"));
	const directoryEntries = new Map();
	const texts = new Map();
	const docs = new Map();
	const diagnostics = [];
	const files = [];

	function loadText(file) {
		if (!texts.has(file)) texts.set(file, read(file));
		return texts.get(file);
	}

	function loadDoc(file) {
		if (!docs.has(file)) {
			docs.set(
				file,
				loadText(file).then((source) => inspectMarkdown(parse, source)),
			);
		}
		return docs.get(file);
	}

	async function findTarget(target) {
		let dir = root;
		try {
			for (const segment of target === "." ? [] : target.split("/")) {
				if (!directoryEntries.has(dir)) directoryEntries.set(dir, readdir(dir));
				const entries = await directoryEntries.get(dir);
				if (!entries.includes(segment)) {
					const exactCase = entries.find(
						(entry) => entry.toLowerCase() === segment.toLowerCase(),
					);
					return {
						issue: exactCase
							? `path case mismatch (${segment} should be ${exactCase})`
							: "target does not exist",
					};
				}
				dir = path.join(dir, segment);
			}
			return { isDirectory: (await stat(dir)).isDirectory() };
		} catch (error) {
			if (isMissing(error)) return { issue: "target does not exist" };
			throw error;
		}
	}

	for (const file of workingTreeMarkdown(root)) {
		// Use Git's spelling for diagnostics even when the filesystem ignores case.
		try {
			if (!(await stat(path.join(root, file))).isFile()) continue;
		} catch (error) {
			if (isMissing(error)) continue;
			throw error;
		}
		files.push(file);
		const { links, commands, paragraphs } = await loadDoc(file);
		const archive = file.startsWith("docs/archive/");
		for (const { url, line } of links) {
			const issue = await linkIssue(file, url, findTarget, loadDoc, loadText);
			if (issue)
				diagnostics.push({
					file,
					line,
					severity: archive ? "warning" : "error",
					message: `${issue}: ${JSON.stringify(url)}`,
				});
		}
		for (const { name, line } of commands) {
			if (!Object.hasOwn(manifest.scripts, name)) {
				diagnostics.push({
					file,
					line,
					severity: "warning",
					message: `pnpm script ${JSON.stringify(name)} is absent from package.json`,
				});
			}
		}
		if (ROOT_READMES.includes(file)) {
			for (const issue of versionIssues(paragraphs, manifest)) {
				diagnostics.push({ file, severity: "error", ...issue });
			}
		}
	}
	for (const file of ROOT_READMES) {
		if (!files.includes(file)) {
			diagnostics.push({
				file,
				line: 1,
				severity: "error",
				message: "required README is missing",
			});
		}
	}
	diagnostics.sort(
		(a, b) => a.file.localeCompare(b.file, "en") || a.line - b.line,
	);
	return { files, diagnostics };
}

if (import.meta.main) {
	const { files, diagnostics } = await checkDocs();
	for (const { file, line, severity, message } of diagnostics) {
		console.log(`${file}:${line}: ${severity}: ${message}`);
	}
	const errors = diagnostics.filter(
		({ severity }) => severity === "error",
	).length;
	console.log(
		`Checked ${files.length} engineering Markdown files. ${errors} errors, ${diagnostics.length - errors} warnings.`,
	);
	if (errors) process.exitCode = 1;
}
