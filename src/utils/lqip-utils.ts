// LQIP + Tonal Bloom 方案（基于 lqips.json 三色采样）

import lqipData from "@constants/lqips.json";

const lqips: Record<string, string> = lqipData as Record<string, string>;

const DEFAULT_TONAL_BLOOM =
	"radial-gradient(circle at 22% 24%, color-mix(in oklch, var(--primary) 22%, var(--muted)) 0%, transparent 62%), radial-gradient(circle at 82% 76%, color-mix(in oklch, var(--primary) 14%, var(--surface-container)) 0%, transparent 64%), linear-gradient(135deg, var(--muted) 0%, var(--surface-container-high) 52%, var(--muted) 100%)";

function normalizePath(p: string): string {
	return p.replace(/\/\.\//g, "/").replace(/\/+/g, "/");
}

/**
 * 提取 LQIP 紧凑格式（18 字符 hex）的三色采样
 */
export function getLqipColors(
	src: string,
	basePath?: string,
	isPublic?: boolean,
): [string, string, string] | undefined {
	let compact: string | undefined;
	if (isPublic) {
		const relativePath = src.replace(/^\//, "");
		compact = lqips[`public:${relativePath}`] || lqips[relativePath];
	} else {
		const fullPath = basePath ? normalizePath(`${basePath}/${src}`) : src;
		compact =
			lqips[`src:${fullPath}`] ||
			lqips[`src:${src}`] ||
			lqips[fullPath] ||
			lqips[src];
	}
	if (compact?.length !== 18) return undefined;
	return [
		`#${compact.slice(0, 6)}`,
		`#${compact.slice(6, 12)}`,
		`#${compact.slice(12, 18)}`,
	];
}

/**
 * 将 LQIP 三色采样合成为 Tonal Bloom 同源色调辉光背景
 */
export function getLqipGradient(
	src: string,
	basePath?: string,
	isPublic?: boolean,
): string | undefined {
	const colors = getLqipColors(src, basePath, isPublic);
	if (!colors) return undefined;
	const [c1, c2, c3] = colors;
	return `radial-gradient(circle at 22% 24%, ${c1} 0%, transparent 62%), radial-gradient(circle at 82% 76%, ${c3} 0%, transparent 64%), linear-gradient(135deg, ${c1} 0%, ${c2} 52%, ${c3} 100%)`;
}

/** 判断是否为外部图片 */
export function isExternalImage(src: string): boolean {
	return (
		src.startsWith("http://") ||
		src.startsWith("https://") ||
		src.startsWith("data:")
	);
}

/** 获取 LQIP 内联样式 */
export function getLqipStyle(
	src: string,
	basePath?: string,
	isPublic?: boolean,
): string | undefined {
	if (isExternalImage(src)) return undefined;
	const gradient = getLqipGradient(src, basePath, isPublic);
	return gradient ? `background-image: ${gradient}` : undefined;
}

/** 获取 LQIP props（用于 Astro 组件），外部图片自动降级到同源主题辉光 */
export function getLqipProps(
	src: string,
	basePath?: string,
	isPublic?: boolean,
): { style: string; colors?: string } {
	if (isExternalImage(src)) {
		return { style: `background-image: ${DEFAULT_TONAL_BLOOM}` };
	}
	const colors = getLqipColors(src, basePath, isPublic);
	const style = getLqipStyle(src, basePath, isPublic);
	return {
		style: style || `background-image: ${DEFAULT_TONAL_BLOOM}`,
		colors: colors ? colors.join(",") : undefined,
	};
}

/**
 * LQIP / Tonal Bloom fade-in：图片加载完成后淡出占位辉光。
 * 纯函数（本模块被 frontmatter 导入，顶层不能有 DOM 副作用），
 * 监听器由 layout-init.ts 注册。
 */
export function initImageLoadFadeIn(): void {
	const placeholders =
		document.querySelectorAll<HTMLElement>(".lqip-placeholder");
	placeholders.forEach((placeholder) => {
		const container = placeholder.parentElement;
		if (!container) return;
		const img = container.querySelector<HTMLImageElement>("img, picture img");
		if (!img) return;

		if (img.complete && img.naturalWidth > 0) {
			img.style.opacity = "1";
			placeholder.classList.add("loaded");
		} else {
			img.addEventListener(
				"load",
				() => {
					img.style.opacity = "1";
					placeholder.classList.add("loaded");
				},
				{ once: true },
			);
			img.addEventListener(
				"error",
				() => {
					if (!container.classList.contains("cover-image-container")) {
						placeholder.classList.add("loaded");
					}
				},
				{ once: true },
			);
		}
	});
}
