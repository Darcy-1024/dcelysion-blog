import assert from "node:assert/strict";
import { test } from "node:test";
import { findBlockIndexForOffset, renderLivePreview } from "../client/live-preview.js";

const id = "12345678-1234-1234-1234-123456789abc";
const marker = `/__managed-media/${id}`;
const front = "---\ntitle: '即时预览'\npublished: 2026-12-16\n---\n";
const render = (body: string) => renderLivePreview(body).blocks.map((block) => block.html).join("\n");

test("active HTML, MDX and raw attributes cannot become live markup", () => {
	const html = render([
		"<script>fixture payload</script>",
		`<img src="${marker}/original" onerror="fixture" style="position:fixed" id="other">`,
		"<svg onload=fixture><text>svg payload</text></svg>",
		"<iframe src='https://example.invalid/'>frame payload</iframe>",
		"<details id='unsafe' open><summary>More</summary><b>Text</b></details>",
		"<Component property={someValue} />",
		"import Thing from './fixture'",
		"export const sample = true",
		"Before {fixture({ nested: 'value' })} after.",
	].join("\n\n"));
	assert.doesNotMatch(html, /<(?:script|iframe|svg|component)\b|\b(?:onerror|onload|style|id)=|fixture payload|svg payload|frame payload|someValue|sample =|fixture\(/i);
	assert.match(html, /原始 HTML \/ MDX 片段/);
	assert.match(html, /<details><summary>More<\/summary><b>Text<\/b><\/details>/);
	assert.match(html, /<img src="\/api\/library\//);
});

test("only allowed link and image URLs survive normalized HTML parsing", () => {
	const html = render([
		"[js](javascript:fixture) [data](data:text/html,fixture) [network](//example.invalid)",
		"<a href='jav&#97;script:fixture' target='_self'>entity</a>",
		"![js](javascript:fixture)\n\n![data](data:text/html,fixture)\n\n![relative](./other.png)",
		"[web](https://example.invalid/a) [mail](mailto:author@example.invalid) [local](/posts/a) [anchor](#test)",
		"- [x] Checked\n- [ ] Unchecked",
		"<input type='text' value='fixture'><input type='checkbox' onchange='fixture'>",
	].join("\n\n"));
	assert.doesNotMatch(html, /(?:href|src)="(?:javascript:|data:|\/\/)|<input type="text"|onchange=/i);
	assert.match(html, /已拦截不安全地址/);
	assert.match(html, /图片路径暂不可在即时预览加载，需完整预览核验/);
	for (const url of ["https://example.invalid/a", "mailto:author@example.invalid", "/posts/a", "#test"])
		assert.ok(html.includes(`<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">`));
	assert.match(html, /<input type="checkbox" disabled checked>/);
	assert.match(html, /<input type="checkbox" disabled>/);
});

test("KaTeX is isolated from raw HTML and keeps trust disabled", () => {
	const html = render([
		"Inline $x^2$ and $5 or $10, plus \\$y$. `$z$`",
		"```txt\n$literal$\n```",
		"$$\n\\frac{1}{2}\n$$",
		"$$ x + 1 $$",
		String.raw`$\href{javascript:fixture}{text}$ $\htmlClass{untrusted}{text}$`,
		'<span data-lp-slot="lp&#45;slot-0" class="katex" id="pretend">raw</span>',
		'<math><mtext>untrusted math</mtext></math>',
	].join("\n\n"));
	assert.equal((html.match(/class="katex-display"/g) ?? []).length, 2);
	assert.equal((html.match(/class="katex"/g) ?? []).length, 5);
	assert.match(html, /\$5 or \$10, plus \$y\$\. <code>\$z\$<\/code>/);
	assert.match(html, /<pre><code>\$literal\$/);
	assert.doesNotMatch(html, /<a\b|href=|class="untrusted"|data-lp-slot|id="pretend"|untrusted math/);
});

test("supported image markers and constrained figure widths", () => {
	const html = render([
		`![正面 w-60%](${marker}/preview "图题")`,
		`![边界 w-1%](${marker}/original)`,
		`![比例 w-5/4](${marker}/original)`,
		`![长度 w-20rem](${marker}/original)`,
		`![非法 w-60px;color:red](${marker}/original)`,
		"![外部](https://example.invalid/picture.png)",
	].join("\n\n"));
	assert.match(html, /<figure style="width:60%"><img src="\/api\/library\/[^/]+\/preview" alt="正面" referrerpolicy="no-referrer" loading="lazy"><figcaption>图题<\/figcaption>/);
	assert.match(html, /style="width:5%"/);
	assert.match(html, /style="width:100%"/);
	assert.match(html, /style="width:clamp\(5%, 20rem, 100%\)"/);
	assert.doesNotMatch(html, /style="[^"]*color:/);
	assert.match(html, /src="https:\/\/example.invalid\/picture.png"/);
});

test("supported callouts and complex syntax display readable fallbacks", () => {
	const result = renderLivePreview([
		"> [!WARNING] 自定义标题\n> **注意**",
		":::tip[提示标题]\n正文\n:::",
		"```mermaid\n<graph>\n```",
		"```plantuml\n@startuml\n```",
		":::: code-group labels=[demo]\n```text\n::::\n```\n::::",
		'::bilibili{bvid="BV123" title="<标记>"}',
		'::github{repo="name/repo"}',
		'::music{title="曲目"}',
		'::video{title="视频"}',
		`[grid]\n![网格](${marker}/original)\n[/grid]`,
		"[[slug|别名]]",
		'行内 :spoiler[剧透]{title="揭晓"} 与 [[second]] [^1]。',
		"[^1]: 脚注说明",
	].join("\n\n"));
	const [alert, tip, mermaid, plantuml, group, bilibili, github, music, video, grid, wiki, inline, footnote] = result.blocks;
	assert.equal(alert.kind, "callout");
	assert.match(alert.html, /class="lp-callout".*自定义标题.*<strong>注意<\/strong>/s);
	assert.match(tip.html, /提示标题 · 需完整预览核验.*正文/s);
	assert.match(mermaid.html, /Mermaid 图表 · 需完整预览核验.*&lt;graph&gt;/s);
	assert.match(plantuml.html, /PlantUML 图表 · 需完整预览核验/);
	assert.match(group.html, /多标签代码组 · 需完整预览核验/);
	assert.match(bilibili.html, /Bilibili · 需完整预览核验.*BV123.*&lt;标记&gt;/s);
	assert.match(github.html, /GitHub · 需完整预览核验/);
	assert.match(music.html, /音频 · 需完整预览核验/);
	assert.match(video.html, /视频 · 需完整预览核验/);
	assert.match(grid.html, /图片网格 · 最终裁切以完整预览为准.*\/api\/library\//s);
	assert.match(wiki.html, /别名 · 需完整预览核验/);
	assert.match(inline.html, /class="lp-spoiler"><summary>揭晓<\/summary><span>剧透<\/span>/);
	assert.match(inline.html, /second · 需完整预览核验/);
	assert.match(footnote.html, /脚注 1 · 需完整预览核验/);
	assert.ok(result.blocks.slice(1).every((block) => block.needsFullPreview));
});

test("blocks retain exact UTF-16 source ranges with LF, CRLF and lone CR", () => {
	const slices = ["# 题目😀", "接下来是第一段。\n第二行。", "$$\nx^2\n$$\n", "- 列表\n- 第二项", "最后。"];
	for (const newline of ["\n", "\r\n", "\r"]) {
		const fm = newline === "\r" ? front : front.replaceAll("\n", newline);
		const expected = slices.map((slice) => slice.replaceAll("\n", newline));
		const source = fm + expected.join(newline + newline);
		const { title, missingFrontmatter, blocks } = renderLivePreview(source);
		assert.equal(title, "即时预览");
		assert.equal(missingFrontmatter, false);
		const expectedStart = expected.map((slice, i) => i === 0 ? fm.length : source.indexOf(slice, fm.length));
		assert.equal(blocks.length, expected.length);
		for (const [index, block] of blocks.entries()) {
			assert.equal(block.index, index);
			assert.equal(block.start, expectedStart[index]);
			assert.equal(block.end, block.start + expected[index].length);
			assert.equal(source.slice(block.start, block.end), expected[index]);
			assert.equal(findBlockIndexForOffset(blocks, block.start), index);
			assert.equal(findBlockIndexForOffset(blocks, block.end), index);
			if (index > 0) assert.equal(findBlockIndexForOffset(blocks, block.start - 1), index - 1);
		}
		assert.equal(findBlockIndexForOffset(blocks, 0), 0);
		assert.equal(findBlockIndexForOffset(blocks, source.length + 1), blocks.length - 1);
	}
	assert.equal(findBlockIndexForOffset([], 0), -1);
});

test("privacy metadata stays outside the preview result and missing frontmatter is supported", () => {
	for (const flag of ["draft: true", "encrypted: true", 'password: "fixture-private-value"', "password: |-\n  fixture-private-value"]) {
		const result = renderLivePreview(front.replace("---\n", `---\n${flag}\n`) + "正文");
		assert.equal(result.isPrivateOrEncrypted, true);
		assert.doesNotMatch(JSON.stringify(result), /fixture-private-value|password/);
	}
	const publicResult = renderLivePreview(front.replace("---\n", '---\nencrypted: false\ndraft: false\npassword: ""\n') + "正文");
	assert.equal(publicResult.isPrivateOrEncrypted, false);
	assert.equal(publicResult.wordCount, 2);
	const noMeta = renderLivePreview("# 正文\n");
	assert.equal(noMeta.missingFrontmatter, true);
	assert.equal(noMeta.blocks[0].start, 0);
	assert.equal(noMeta.blocks[0].kind, "heading");
});

test("Waline emoji shortcodes render inline without requiring full preview", () => {
	const result = renderLivePreview("今天很开心 :bmoji_doge: :bb_cute: :weibo_cat: `:bmoji_doge:` :weibo_unknown_999:");
	assert.equal(result.blocks.length, 1);
	assert.equal(result.blocks[0].needsFullPreview, undefined);
	const html = result.blocks[0].html;
	assert.match(html, /class="lp-emoji" src="https:\/\/unpkg\.com\/@waline\/emojis@1\.4\.0\/bmoji\/bmoji_doge\.png"/);
	assert.match(html, /class="lp-emoji" src="https:\/\/unpkg\.com\/@waline\/emojis@1\.4\.0\/bilibili\/bb_cute\.png"/);
	assert.match(html, /class="lp-emoji" src="https:\/\/unpkg\.com\/@waline\/emojis@1\.4\.0\/weibo\/weibo_cat\.png"/);
	assert.match(html, /<code>:bmoji_doge:<\/code>/);
	assert.match(html, /:weibo_unknown_999:/);
});
