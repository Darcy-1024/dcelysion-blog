export type SyntaxCategoryId =
	| "basic"
	| "callout"
	| "math"
	| "code"
	| "media"
	| "diagram";

export type SyntaxSnippet = {
	id: string;
	category: SyntaxCategoryId;
	label: string;
	description: string;
	snippet: string;
	/** 插入后相对 snippet 起点的推荐光标偏移（字符数），不设则落在末尾 */
	cursorOffset?: number;
	/** 是否属于块级结构（若不在行首插入则建议前后换行隔离） */
	block: boolean;
	/** 是否标注“需完整预览核验”（官方构建管线专属扩展或复杂排版） */
	needsFullPreview: boolean;
};

export const syntaxCategories: { id: SyntaxCategoryId; label: string }[] = [
	{ id: "basic", label: "基础排版" },
	{ id: "callout", label: "提示框" },
	{ id: "math", label: "KaTeX 公式" },
	{ id: "code", label: "代码块与代码组" },
	{ id: "media", label: "图片网格、站内链接与音视频" },
	{ id: "diagram", label: "图表" },
];

export const syntaxSnippets: SyntaxSnippet[] = [
	// 基础排版
	{
		id: "heading-2",
		category: "basic",
		label: "二级标题",
		description: "插入二级标题，用于划分文章主要章节。",
		snippet: "## 标题文本",
		cursorOffset: 3,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "blockquote",
		category: "basic",
		label: "引用块",
		description: "插入一段引用内容。",
		snippet: "> 引用内容",
		cursorOffset: 2,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "table",
		category: "basic",
		label: "表格",
		description: "插入 GFM 三列表格，可直接替换表头与单元格文本。",
		snippet:
			"| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |",
		cursorOffset: 2,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "footnote",
		category: "basic",
		label: "脚注",
		description: "插入正文脚注标记与文末脚注定义。",
		snippet: "正文说明[^1]。\n\n[^1]: 脚注详细内容。",
		cursorOffset: 0,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "spoiler",
		category: "basic",
		label: "行内剧透遮罩",
		description: "插入可点击展开的行内剧透遮罩，title 为悬停提示。",
		snippet: ':spoiler[隐藏的剧透内容]{title="点击查看"}',
		cursorOffset: 9,
		block: false,
		needsFullPreview: true,
	},
	{
		id: "image-caption",
		category: "basic",
		label: "单图宽度与图题",
		description: "插入带宽度语法与下方图题的单张图片。",
		snippet: '![图片说明 w-60%](/url "下方图题")',
		cursorOffset: 2,
		block: true,
		needsFullPreview: true,
	},

	// 提示框
	{
		id: "github-alert-note",
		category: "callout",
		label: "GitHub 提醒框",
		description: "插入 GitHub 风格提示框，可替换为 TIP、IMPORTANT、WARNING、CAUTION。",
		snippet: "> [!NOTE]\n> 提示内容",
		cursorOffset: 12,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "github-alert-warning",
		category: "callout",
		label: "GitHub 警告框",
		description: "插入带自定义标题的 GitHub 风格警告框。",
		snippet: "> [!WARNING] 自定义标题\n> 警告内容",
		cursorOffset: 21,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "github-alert-tip",
		category: "callout",
		label: "GitHub 技巧框",
		description: "插入 GitHub TIP 变体提示框。",
		snippet: "> [!TIP]\n> 提示内容",
		cursorOffset: 11,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "docusaurus-container",
		category: "callout",
		label: "Docusaurus 容器指令",
		description: "插入 Docusaurus 风格容器指令，支持自定义标题。",
		snippet: ":::tip[自定义标题]\n提示正文内容\n:::",
		cursorOffset: 7,
		block: true,
		needsFullPreview: true,
	},

	// KaTeX 公式
	{
		id: "math-inline",
		category: "math",
		label: "行内公式",
		description: "在正文中插入行内 KaTeX 公式。",
		snippet: "$E = mc^2$",
		cursorOffset: 1,
		block: false,
		needsFullPreview: false,
	},
	{
		id: "math-block",
		category: "math",
		label: "块级公式",
		description: "插入独立成行的块级 KaTeX 公式。",
		snippet: "$$\n\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}\n$$",
		cursorOffset: 3,
		block: true,
		needsFullPreview: false,
	},
	{
		id: "math-chem",
		category: "math",
		label: "化学方程式",
		description: "插入 mhchem 化学方程式，需在完整构建后的预览中核验渲染。",
		snippet: "$$\n\\ce{CH4 + 2O2 -> CO2 + 2H2O}\n$$",
		cursorOffset: 3,
		block: true,
		needsFullPreview: true,
	},

	// 代码块与代码组
	{
		id: "code-title-highlight",
		category: "code",
		label: "带标题与高亮行的代码块",
		description: "插入带文件标题与行高亮标记的 TypeScript 代码块。",
		snippet:
			'```ts title="example.ts" {1,3}\nconst name = "DcElysion";\nconsole.log(name);\n```',
		cursorOffset: 31,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "code-group",
		category: "code",
		label: "多标签代码组",
		description: "用 code-group 指令包裹多个代码块，按标签页展示不同命令。",
		snippet:
			":::: code-group labels=[npm, pnpm]\n```bash\nnpm install\n```\n```bash\npnpm install\n```\n::::",
		cursorOffset: 43,
		block: true,
		needsFullPreview: true,
	},

	// 图片网格、站内链接与音视频
	{
		id: "media-grid",
		category: "media",
		label: "图片画廊网格",
		description: "插入画廊网格容器，可在内部继续添加图片。",
		snippet: "[grid]\n![图一](/url1)\n![图二](/url2)\n[/grid]",
		cursorOffset: 7,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "media-wikilink",
		category: "media",
		label: "Obsidian WikiLink 卡片/链接",
		description: "插入指向站内文章 slug 的 WikiLink 卡片或链接。",
		snippet: "[[文章slug|显示标题]]",
		cursorOffset: 2,
		block: false,
		needsFullPreview: true,
	},
	{
		id: "media-bilibili",
		category: "media",
		label: "Bilibili 视频卡片",
		description: "插入 Bilibili 视频卡片指令，替换 bvid 与标题。",
		snippet: '::bilibili{bvid="BV1xx411c7mD" title="视频标题"}',
		cursorOffset: 17,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "media-github",
		category: "media",
		label: "GitHub 仓库卡片",
		description: "插入 GitHub 仓库卡片指令。",
		snippet: '::github{repo="CuteLeaf/Firefly"}',
		cursorOffset: 15,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "media-music",
		category: "media",
		label: "音频卡片指令",
		description: "插入音频播放卡片指令，替换音频地址、曲名与作者。",
		snippet:
			'::music{src="https://example.invalid/audio.mp3" title="曲名" artist="作者"}',
		cursorOffset: 13,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "media-video",
		category: "media",
		label: "视频卡片指令",
		description: "插入视频播放卡片指令，替换视频地址与标题。",
		snippet: '::video{src="https://example.invalid/video.mp4" title="视频标题"}',
		cursorOffset: 13,
		block: true,
		needsFullPreview: true,
	},

	// 图表
	{
		id: "diagram-mermaid",
		category: "diagram",
		label: "Mermaid 流程图",
		description: "插入 Mermaid 流程图代码块。",
		snippet: "```mermaid\ngraph TD\n  A[开始] --> B[结束]\n```",
		cursorOffset: 22,
		block: true,
		needsFullPreview: true,
	},
	{
		id: "diagram-plantuml",
		category: "diagram",
		label: "PlantUML 时序图",
		description: "插入 PlantUML 时序图代码块。",
		snippet: "```plantuml\n@startuml\nAlice -> Bob: Hello\n@enduml\n```",
		cursorOffset: 22,
		block: true,
		needsFullPreview: true,
	},
];
