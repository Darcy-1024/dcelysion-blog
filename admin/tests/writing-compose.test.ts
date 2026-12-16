import assert from "node:assert/strict";
import test from "node:test";
import {
	canUseBodyView,
	chunks,
	clampCaretToParts,
	insertSnippet,
	resolveEditorView,
} from "../client/compose.js";
import { syntaxCategories, syntaxSnippets } from "../client/syntax-snippets.js";

const header = "---\r\ntitle: 测试\r\n---\r\n";
const article = header + "第一段\r\n\r\n![图](/one.avif)\r\n第二段";
const wholeArticle = [{ start: 0, end: article.length, text: article, url: "" }];

test("writing projects blocks, continuous body, and full source from the same article", () => {
	assert.equal(canUseBodyView(article), true);
	assert.equal(resolveEditorView(article, "blocks"), "blocks");
	assert.equal(resolveEditorView(article, "body"), "body");
	assert.equal(resolveEditorView(article, "source"), "source");
	const blocks = chunks(article, "blocks");
	assert.deepEqual(blocks.map(({ text }) => text), ["第一段\r\n\r\n", "![图](/one.avif)", "第二段"]);
	assert.equal(blocks[1].url, "/one.avif");
	assert.deepEqual(chunks(article), blocks);
	assert.deepEqual(chunks(article, false), blocks);
	assert.deepEqual(chunks(article, "body"), [
		{ start: header.length, end: article.length, text: article.slice(header.length), url: "" },
	]);
	assert.deepEqual(chunks(article, "source"), wholeArticle);
	assert.deepEqual(chunks(article, true), wholeArticle);
});

test("missing delimiters and unusable metadata resolve safely to source", () => {
	for (const source of ["![图](/one.avif)", "---\ntitle: 未结束\n正文"]) {
		for (const view of ["blocks", "body"] as const) {
			assert.equal(resolveEditorView(source, view), "source");
			assert.deepEqual(chunks(source, view), chunks(source, "source"));
		}
	}
	for (const source of ["---\ntitle: [\n---\n正文", "---\ntitle: {name: unsafe}\n---\n正文"]) {
		assert.equal(canUseBodyView(source), false);
		for (const view of ["blocks", "body"] as const)
			assert.deepEqual(chunks(source, resolveEditorView(source, view)), chunks(source, "source"));
	}
});

test("selections stay within editable parts and snap around images and CRLF gaps", () => {
	const parts = chunks(article);
	const [before, image, after] = parts;
	assert.deepEqual(clampCaretToParts(parts, 2, 4), {
		start: header.length, end: header.length, partIndex: 0,
	});
	assert.deepEqual(clampCaretToParts(parts, before.start + 1, after.end), {
		start: before.start + 1, end: before.end, partIndex: 0,
	});
	assert.deepEqual(clampCaretToParts(parts, image.start + 1), {
		start: before.end, end: before.end, partIndex: 0,
	});
	for (const position of [image.end - 1, image.end, image.end + 1]) {
		assert.deepEqual(clampCaretToParts(parts, position), {
			start: after.start, end: after.start, partIndex: 2,
		});
	}
	assert.deepEqual(clampCaretToParts(chunks(article, "body"), image.start + 1), {
		start: image.start + 1, end: image.start + 1, partIndex: 0,
	});
	assert.equal(clampCaretToParts([image], image.start), null);
});

test("inline insertions replace the selection and account for converted line endings", () => {
	for (const eol of ["\n", "\r\n"]) {
		const source = "甲" + eol + "替换乙";
		const start = 1 + eol.length;
		const result = insertSnippet(source, "新\n内容", start, start + 2, { cursorOffset: 2 });
		assert.deepEqual(result, {
			source: "甲" + eol + "新" + eol + "内容乙",
			caret: start + 1 + eol.length,
		});
		assert.equal(insertSnippet(source, "[]", start, start, { cursorOffset: -1 }).caret, start + 2);
	}
	assert.deepEqual(insertSnippet("甲\n乙", "A\r\nB", 2, 2, { cursorOffset: 3 }), {
		source: "甲\nA\nB乙", caret: 4,
	});
});

test("block insertions isolate adjoining text without padding the frontmatter or existing line breaks", () => {
	for (const eol of ["\n", "\r\n"]) {
		const fm = header.replaceAll("\r\n", eol);
		const bodyStart = fm.length;
		const options = { block: true, bodyStart };
		const snippet = "$$\n公式\n$$";
		const normalizedSnippet = snippet.replaceAll("\n", eol);
		assert.deepEqual(insertSnippet(fm + "甲乙", snippet, bodyStart + 1, bodyStart + 1, {
			...options, cursorOffset: 3,
		}), {
			source: fm + "甲" + eol.repeat(2) + normalizedSnippet + eol + "乙",
			caret: bodyStart + 1 + eol.length * 3 + 2,
		});
		assert.deepEqual(insertSnippet(fm + eol + "乙", snippet, bodyStart, bodyStart, options), {
			source: fm + normalizedSnippet + eol + "乙",
			caret: bodyStart + normalizedSnippet.length,
		});
	}
	const closedHeader = "---\ntitle: 测试\n---";
	assert.equal(insertSnippet(closedHeader, "## 小节", closedHeader.length, closedHeader.length, {
		block: true, bodyStart: closedHeader.length,
	}).source, closedHeader + "\n## 小节");
});

test("syntax categories, extensions, and caret targets are ready for the drawer", () => {
	const categoryIds = new Set(syntaxCategories.map(({ id }) => id));
	assert.equal(categoryIds.size, 6);
	assert.equal(new Set(syntaxSnippets.map(({ id }) => id)).size, syntaxSnippets.length);
	for (const category of syntaxCategories) {
		assert.ok(category.label.trim());
		assert.ok(syntaxSnippets.some((item) => item.category === category.id));
	}
	for (const item of syntaxSnippets) {
		assert.ok(categoryIds.has(item.category), item.id);
		assert.ok(item.id && item.label.trim() && item.description.trim() && item.snippet.trim());
		assert.equal(typeof item.block, "boolean");
		assert.equal(typeof item.needsFullPreview, "boolean");
		if (item.cursorOffset !== undefined)
			assert.ok(Number.isInteger(item.cursorOffset) && item.cursorOffset >= 0 && item.cursorOffset <= item.snippet.length, item.id);
	}
	const items = new Map(syntaxSnippets.map((item) => [item.id, item]));
	for (const id of [
		"footnote", "spoiler", "image-caption", "docusaurus-container", "math-chem", "code-title-highlight",
		"code-group", "media-grid", "media-wikilink", "media-bilibili", "media-github", "media-music",
		"media-video", "diagram-mermaid", "diagram-plantuml",
	]) assert.equal(items.get(id)?.needsFullPreview, true, id);
	for (const id of ["heading-2", "blockquote", "table", "github-alert-note", "math-inline", "math-block"])
		assert.equal(items.get(id)?.needsFullPreview, false, id);
	for (const [id, expected] of [
		["github-alert-warning", "警告内容"], ["code-group", "npm install"], ["media-grid", "![图一]"],
		["media-bilibili", "BV1xx"], ["media-github", "CuteLeaf/"], ["media-music", "https://"],
		["media-video", "https://"], ["diagram-mermaid", "A[开始]"], ["diagram-plantuml", "Alice ->"],
	]) assert.ok(items.get(id)?.snippet.slice(items.get(id)?.cursorOffset).startsWith(expected), id);
});
