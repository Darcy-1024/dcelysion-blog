// 字体子集化构建后脚本
// 在 astro build 之后运行，扫描 dist/ 中所有 HTML 和 JSON 输出，收集实际使用的字符，
// 为标记了 subset: true 的本地字体生成轻量 woff2 子集文件。

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { glob } from "glob";
import subsetFont from "subset-font";
import { fontConfig, fontsList } from "../src/config";
import { musicPlayerConfig } from "../src/config/musicConfig";
import { collectUsedFontCssVars, toPublicPath } from "../src/utils/fontHelper";
import { checkFontsBudget } from "./check-fonts";
import { openFontSubsetCache } from "./font-subset-cache";
import { fontCodepoints, splitCodepoints, subsetFace } from "./font-subsets";
import { resolveSiteRoot } from "./site-root";

// ─── 配置 ───────────────────────────────────────────────

// Cloudflare Pages 上产物在 dist/client，本地在 dist，统一对准真实根目录
const siteRoot = resolveSiteRoot();
const DIST_DIR = siteRoot;
const OUTPUT_DIR = `${siteRoot}/_astro/fonts`;

// ─── 字体配置解析 ────────────────────────────────────────

type LocalSubsetFont = {
	fullCoverage: boolean;
	usedForMusic: boolean;
	id: string;
	family: string;
	src: string;
	weight?: string | number;
	style?: string;
	display?: string;
	subsetExtraChars?: string;
};

/**
 * 从 fontConfig.subsetFonts 获取需要子集化的本地字体，
 * 交叉引用 fonts 数组获取字体文件路径。
 * 仅处理实际被使用的字体（在 selected、bannerTitleFont 等区域字段中引用的）。
 */
function getLocalSubsetFonts(): LocalSubsetFont[] {
	if (!fontConfig.enable || !fontConfig.subsetFonts) return [];

	const subsetEntries = Object.entries(fontConfig.subsetFonts);
	if (subsetEntries.length === 0) return [];

	// 构建实际使用的字体 CSS 变量集合（与 astro.config.mjs 共享同一逻辑）
	const used = collectUsedFontCssVars(fontConfig);
	const bodyFonts = [fontConfig.selected].flat();

	// 建立 cssVariable → fontsList 条目的映射
	const fontByCssVar = new Map<string, (typeof fontsList)[number]>();
	for (const f of fontsList) {
		if (f.cssVariable) fontByCssVar.set(f.cssVariable, f);
	}

	const result: LocalSubsetFont[] = [];
	for (const [cssVar, opts] of subsetEntries) {
		// 跳过未被使用的字体，避免生成无用的子集文件
		if (!used.has(cssVar)) {
			console.log(
				`   ⏭ Skipping '${cssVar}' — not referenced in selected or any font region.`,
			);
			continue;
		}

		const f = fontByCssVar.get(cssVar);
		if (!f?.options?.variants) continue;

		for (const v of f.options.variants) {
			if (!v.src?.length) continue;
			const rawSrc = v.src[0];
			// 将本地路径（如 "./public/assets/fonts/MyFont.woff2"）转换为访问路径
			const publicPath = toPublicPath(rawSrc);
			if (publicPath === null) {
				console.warn(
					`   ⚠ Skipping variant with unexpected src path: "${rawSrc}".\n` +
						`     Expected a path under public/ (e.g. "./public/assets/fonts/MyFont.woff2") or an absolute path (e.g. "/assets/fonts/MyFont.woff2").`,
				);
				continue;
			}
			result.push({
				fullCoverage: cssVar === "--font-misans",
				usedForMusic: bodyFonts.includes(cssVar),
				id: `${f.name}-${v.weight || "default"}`
					.toLowerCase()
					.replace(/\s+/g, "-"),
				family: f.name,
				src: publicPath,
				weight: v.weight,
				style: v.style,
				subsetExtraChars: opts.extraChars,
			});
		}
	}
	return result;
}

// ─── 字符收集 ────────────────────────────────────────────

/**
 * 从 HTML 字符串中提取纯文本内容（比 JSDOM 轻量得多）
 */
function extractTextFromHtml(html: string): string {
	// 先移除 HTML 注释以及 script / style 标签，避免注释或脚本内容污染字符集
	const stripped = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(
			/<(script|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1>/gi,
			" ",
		);
	// 移除所有 HTML 标签（兼容双引号/单引号属性值内包含的 `<` 或 `>`，如 astro-island props）
	let text = stripped.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, " ");
	// 解码常见 HTML 实体
	text = text
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&nbsp;/g, " ");
	// 提取 alt、title、aria-label、placeholder 属性值
	const attrMatches = stripped.matchAll(
		/(?:alt|title|aria-label|placeholder)=["']([^"']+)["']/gi,
	);
	for (const match of attrMatches) {
		text += match[1];
	}
	return text.replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, value: string) => {
		const point =
			value[0].toLowerCase() === "x"
				? Number.parseInt(value.slice(1), 16)
				: Number.parseInt(value, 10);
		return point > 0 &&
			point <= 0x10ffff &&
			!(point >= 0xd800 && point <= 0xdfff)
			? String.fromCodePoint(point)
			: entity;
	});
}

/** 从 JSON 中递归提取字符串值，覆盖构建后由浏览器动态加载的本地内容。 */
function extractTextFromJson(json: string): string {
	const strings: string[] = [];

	function visit(value: unknown): void {
		if (typeof value === "string") {
			strings.push(value);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		if (value && typeof value === "object") {
			for (const item of Object.values(value)) visit(item);
		}
	}

	try {
		visit(JSON.parse(json));
	} catch {
		return "";
	}
	return strings.join(" ");
}

/**
 * 扫描 dist/ 中所有 HTML 和 JSON 文件，提取实际使用的所有字符
 */
async function collectChars(): Promise<{ page: string; music: string }> {
	const htmlFiles = await glob(`${DIST_DIR}/**/*.html`);
	const jsonFiles = await glob(`${DIST_DIR}/**/*.json`);
	const charSet = new Set<string>();
	const musicChars = new Set<string>();

	for (const file of htmlFiles) {
		const html = await fs.readFile(file, "utf-8");
		// The music deck inherits the body fonts, even when article titles use a different font.
		const pageHtml = html.replace(
			/<section\b(?:[^>"']|"[^"]*"|'[^']*')*\bdata-vinyl-page(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/section>/gi,
			(deck) => {
				for (const c of extractTextFromHtml(deck)) musicChars.add(c);
				return " ";
			},
		);
		const text = extractTextFromHtml(pageHtml);
		for (const c of text) charSet.add(c);
	}

	for (const file of jsonFiles) {
		if (
			/(?:^|[\\/])assets[\\/]data[\\/]music-data\.[^\\/]+\.json$/i.test(file)
		) {
			continue;
		}
		const json = await fs.readFile(file, "utf-8");
		const text = extractTextFromJson(json);
		for (const c of text) charSet.add(c);
	}

	// 播放器歌单在构建后通过内联脚本动态注入，HTML 提取会跳过 script 内容；
	// 将本地歌名、艺术家和内嵌歌词补入字符集，避免生产子集逐字回退到系统字体。
	if (musicPlayerConfig.mode === "local") {
		for (const song of musicPlayerConfig.local?.playlist ?? []) {
			for (const value of [song.name, song.artist, song.lrc ?? ""]) {
				for (const c of value) musicChars.add(c);
			}
		}
	}

	return { page: [...charSet].join(""), music: [...musicChars].join("") };
}

// ─── 子集生成 ────────────────────────────────────────────

function contentHash(buffer: Buffer): string {
	return crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 16);
}

function fullHash(buffer: Buffer): string {
	return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * 将本地 src 路径解析为 public/ 下的绝对文件路径
 */
function resolveFontPath(src: string): string {
	const relativePath = src.startsWith("/") ? src.slice(1) : src;
	return path.resolve("public", relativePath);
}

/**
 * 检测字体文件的实际格式
 */
function detectFontFormat(
	filePath: string,
): "woff2" | "woff" | "truetype" | "opentype" {
	const ext = path.extname(filePath).toLowerCase();
	switch (ext) {
		case ".woff2":
			return "woff2";
		case ".woff":
			return "woff";
		case ".otf":
			return "opentype";
		// .ttf 和未知扩展名都按 truetype 处理
		default:
			return "truetype";
	}
}

// ─── 主流程 ──────────────────────────────────────────────

interface SubsetResult {
	groups?: { hash: string; points: number[] }[];
	id: string;
	family: string;
	weight?: string | number;
	style?: string;
	display?: string;
	hash: string;
	format: string;
	originalSrc: string;
	originalHash: string;
	originalSize: number;
}

async function main() {
	console.log("🔤 Font subsetting started...");

	// 1. 从配置中获取需要子集化的本地字体
	const localSubsetFonts = getLocalSubsetFonts();

	if (localSubsetFonts.length === 0) {
		await checkFontsBudget(siteRoot);
		return;
	}

	console.log(
		`   Found ${localSubsetFonts.length} font(s) to subset: ${localSubsetFonts.map((f) => f.id).join(", ")}`,
	);

	// 2. 收集页面字符
	console.log("🔍 Collecting characters from dist HTML and JSON output...");
	const { page: pageChars, music: musicChars } = await collectChars();
	console.log(`   Collected ${pageChars.length} unique characters.`);

	if (pageChars.length === 0) {
		throw new Error("No characters found in dist/. Run a fresh Astro build.");
	}

	// 3. 确保输出目录存在
	await fs.mkdir(OUTPUT_DIR, { recursive: true });
	const cache = await openFontSubsetCache();
	const subsetOptions = { targetFormat: "woff2" } as const;

	// 4. 为每个字体生成子集
	const results: SubsetResult[] = [];

	for (const font of localSubsetFonts) {
		const fontPath = resolveFontPath(font.src);

		// 检查字体文件是否存在
		try {
			await fs.access(fontPath);
		} catch {
			throw new Error(`Font file not found: ${fontPath} (src: ${font.src})`);
		}

		// 合并页面字符和额外字符
		const chars = [
			...new Set(
				pageChars +
					(font.usedForMusic ? musicChars : "") +
					(font.subsetExtraChars ?? ""),
			),
		].join("");

		console.log(`⏳ Preparing subset for '${font.id}' (${font.family})...`);

		const fontBuffer = await fs.readFile(fontPath);
		const originalHash = fullHash(fontBuffer);
		const originalFormat = detectFontFormat(fontPath);
		const generateSubset = (text: string) =>
			cache
				? cache.getOrGenerate(fontBuffer, originalHash, text, subsetOptions)
				: subsetFont(fontBuffer, text, subsetOptions);

		try {
			const groups = font.fullCoverage
				? splitCodepoints(fontCodepoints(fontBuffer), chars)
				: undefined;
			const subsetBuffer = await generateSubset(chars);

			const hash = contentHash(subsetBuffer);
			const outFile = path.join(OUTPUT_DIR, `${hash}.woff2`);
			await fs.writeFile(outFile, subsetBuffer);
			const generatedGroups = groups
				? [{ hash, points: groups[0] }]
				: undefined;
			for (const points of groups?.slice(1) ?? []) {
				const bytes = await generateSubset(String.fromCodePoint(...points));
				const shardHash = contentHash(bytes);
				await fs.writeFile(path.join(OUTPUT_DIR, `${shardHash}.woff2`), bytes);
				generatedGroups?.push({ hash: shardHash, points });
			}
			if (generatedGroups) {
				console.log(
					`   ✔ Full Unicode coverage: ${groups?.flat().length} characters, ${generatedGroups.length} nonoverlapping subsets`,
				);
			}

			const sizeKB = (subsetBuffer.length / 1024).toFixed(1);
			const originalSizeKB = (fontBuffer.length / 1024).toFixed(1);
			const ratio = (
				((fontBuffer.length - subsetBuffer.length) / fontBuffer.length) *
				100
			).toFixed(1);

			console.log(
				`   ✔ ${hash}.woff2 (${sizeKB} KB, original: ${originalSizeKB} KB, saved ${ratio}%)`,
			);

			results.push({
				groups: generatedGroups,
				id: font.id,
				family: font.family,
				weight: font.weight,
				style: font.style,
				display: font.display,
				hash,
				format: originalFormat,
				originalSrc: font.src,
				originalHash,
				originalSize: fontBuffer.length,
			});
		} catch (err) {
			throw new Error(`Failed to subset '${font.id}'`, { cause: err });
		}
	}

	if (results.length === 0) {
		console.warn("⚠ No subsets were generated.");
		return;
	}

	// 5. 找到 Astro 复制到 dist/ 的原字体，并替换 CSS/HTML 引用。
	//    本地字体会被 Astro 重命名为哈希文件名，不能直接根据源路径定位。
	console.log("🔄 Replacing original font URLs in dist/ CSS and HTML files...");
	const filesToReplace = await glob(`${DIST_DIR}/**/*.{css,html}`);
	const distFontFiles = await glob(`${DIST_DIR}/**/*.{ttf,otf,woff,woff2}`, {
		nodir: true,
	});
	const originalFilesByResult = new Map<SubsetResult, string[]>();

	for (const result of results) {
		const originalFiles: string[] = [];

		for (const distFontFile of distFontFiles) {
			const stat = await fs.stat(distFontFile);
			if (stat.size !== result.originalSize) continue;

			if (fullHash(await fs.readFile(distFontFile)) === result.originalHash) {
				originalFiles.push(distFontFile);
			}
		}

		originalFilesByResult.set(result, originalFiles);
		if (originalFiles.length === 0) {
			throw new Error(
				`Original asset for '${result.id}' was not found in dist/. Run a fresh Astro build.`,
			);
		}
	}
	const faceCounts = new Map<SubsetResult, number>();
	// Plan and validate every rewrite before changing output or deleting source fonts.
	const updates = new Map<string, string>();
	const stylesheets = new Map<string, string>();

	for (const file of filesToReplace) {
		let content = await fs.readFile(file, "utf-8");
		let replaced = false;
		const links = new Set<string>();

		for (const result of results) {
			const subsetUrl = `/_astro/fonts/${result.hash}.woff2`;
			const originalFiles = originalFilesByResult.get(result) ?? [];

			for (const originalFile of originalFiles) {
				const relativePath = path
					.relative(DIST_DIR, originalFile)
					.split(path.sep)
					.join("/");
				const originalUrl = `/${relativePath}`;

				if (!content.includes(originalUrl)) continue;
				content = content.replace(/@font-face\s*\{[^{}]*\}/gi, (face) => {
					if (!face.includes(originalUrl)) return face;
					faceCounts.set(result, (faceCounts.get(result) ?? 0) + 1);
					const core = subsetFace(face, subsetUrl, result.groups?.[0].points);
					const fallback = (result.groups?.slice(1) ?? [])
						.map((group) =>
							subsetFace(
								face,
								`/_astro/fonts/${group.hash}.woff2`,
								group.points,
							),
						)
						.join("\n");
					if (!fallback) return core;
					if (path.extname(file) === ".css") return `${core}\n${fallback}`;
					const cssHash = contentHash(Buffer.from(fallback));
					const cssUrl = `/_astro/fonts/${cssHash}.css`;
					stylesheets.set(path.join(OUTPUT_DIR, `${cssHash}.css`), fallback);
					links.add(cssUrl);
					return core;
				});

				const originalExtension = path
					.extname(originalFile)
					.slice(1)
					.toLowerCase();
				content = content.replaceAll(
					`href="${originalUrl}" as="font" type="font/${originalExtension}"`,
					`href="${subsetUrl}" as="font" type="font/woff2"`,
				);
				if (content.includes(originalUrl)) {
					throw new Error(
						`Unhandled reference to ${originalUrl} in ${file}; original font retained.`,
					);
				}
				replaced = true;
			}
		}

		if (replaced) {
			if (links.size) {
				if (!content.includes("</head>"))
					throw new Error(`Cannot attach fallback stylesheet in ${file}`);
				content = content.replace(
					"</head>",
					`${[...links].map((url) => `<link rel="stylesheet" href="${url}">`).join("")}</head>`,
				);
			}
			updates.set(file, content);
		}
	}
	for (const result of results) {
		if (!faceCounts.get(result))
			throw new Error(
				`No font-face was rewritten for '${result.id}'; original font retained.`,
			);
	}
	for (const [file, content] of [...stylesheets, ...updates]) {
		await fs.writeFile(file, content);
	}

	// 6. 清理 dist/ 中的原始字体文件，避免大文件进入部署包
	console.log("🗑 Cleaning up original font files from dist/...");
	for (const originalFiles of originalFilesByResult.values()) {
		for (const originalFile of originalFiles) {
			await fs.unlink(originalFile);
			console.log(`   ✔ Removed: ${originalFile}`);
		}
	}

	await cache?.finish();
	await checkFontsBudget(siteRoot);
	console.log("✨ Font subsetting completed!");
}

main().catch((err) => {
	console.error("❌ Font subsetting failed:", err);
	process.exit(1);
});
