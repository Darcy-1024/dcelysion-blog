import { h } from "hastscript";
import { visit } from "unist-util-visit";
import { shouldAddNoReferrer } from "../utils/image-utils.ts";

const WIDTH_DIRECTIVE_RE =
	/(?:^|\s)w-(\d+(?:\.\d+)?(?:%|px|rem|em|vw|ch)|\d+\/\d+)(?=\s|$)/i;

/**
 * 解析 alt 中的单图宽度指令（如 `![说明 w-60%](url "图题")` 或 `![w-480px](url)`），
 * 返回合法的 CSS 宽度值与清理后的 alt 文本。
 */
function parseWidthDirective(rawAlt) {
	if (typeof rawAlt !== "string" || !rawAlt.trim()) {
		return { width: null, cleanAlt: "" };
	}

	const match = rawAlt.match(WIDTH_DIRECTIVE_RE);
	if (!match) {
		return { width: null, cleanAlt: rawAlt.trim() };
	}

	const token = match[1];
	let width = null;

	if (token.includes("/")) {
		const [numStr, denStr] = token.split("/");
		const num = Number.parseFloat(numStr);
		const den = Number.parseFloat(denStr);
		if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
			const pct = Math.min(100, Math.max(5, (num / den) * 100));
			width = `${Number(pct.toFixed(2))}%`;
		}
	} else if (token.endsWith("%")) {
		const pct = Number.parseFloat(token);
		if (Number.isFinite(pct) && pct > 0) {
			width = `${Math.min(100, Math.max(5, pct))}%`;
		}
	} else {
		width = token;
	}

	const cleanAlt = rawAlt
		.replace(WIDTH_DIRECTIVE_RE, " ")
		.replace(/\s+/g, " ")
		.trim();

	return { width, cleanAlt };
}

/**
 * 增强 Markdown 图片：
 * 1. 支持单图宽度指令：`![说明 w-60%](url "图题")` 自动居中缩放；
 * 2. 支持自动图题：优先取 Markdown 引号 title 作为下方 figcaption，缺省时回退到清理后的 alt；
 * 3. 自动附加防盗链 referrerpolicy，兼容 rehypeMediaRouting、Tonal Bloom 与 Fancybox 灯箱。
 */
export default function rehypeFigure() {
	return (tree) => {
		visit(tree, "element", (node, index, parent) => {
			if (node.tagName !== "img") {
				return;
			}

			// 跳过已由其它插件接管渲染的图片（例如 plantuml）
			const classRaw = node.properties?.className;
			const classNames = Array.isArray(classRaw)
				? classRaw
				: typeof classRaw === "string"
					? classRaw.split(/\s+/)
					: [];
			if (classNames.includes("plantuml-image")) {
				return;
			}

			// 避免对已包裹在 figure 内的图片重复处理
			if (parent?.tagName === "figure") {
				return;
			}

			const imgProps = { ...node.properties };

			if (imgProps.src && shouldAddNoReferrer(imgProps.src)) {
				imgProps.referrerpolicy = "no-referrer";
			}

			const { width, cleanAlt } = parseWidthDirective(imgProps.alt);
			const rawTitle =
				typeof imgProps.title === "string" ? imgProps.title.trim() : "";

			imgProps.alt = cleanAlt;

			// 优先使用 Markdown 引号中的 title 作为图题；未提供 title 时沿用清理后的 alt
			const caption = rawTitle || cleanAlt;
			if (rawTitle) {
				delete imgProps.title;
			}
			if (caption) {
				imgProps["data-caption"] = caption;
			}

			// 既无宽度指令也无图题时，保留原始 img 节点
			if (!width && !caption) {
				node.properties = imgProps;
				return;
			}

			const figureProps = {
				className: width ? ["md-figure", "md-figure-sized"] : ["md-figure"],
			};
			if (width) {
				figureProps.style = `--md-img-width: ${width};`;
			}

			const children = [h("img", imgProps)];
			if (caption) {
				children.push(
					h("figcaption", { className: ["md-figcaption"] }, caption),
				);
			}

			const figure = h("figure", figureProps, children);

			if (parent && typeof index === "number") {
				parent.children[index] = figure;
			}
		});
	};
}
