/**
 * 内容溢出增强：KaTeX 显示公式滚动条、宽表格横向滚动容器。
 * 页面挂载与密码解密后刷新。
 */

import { registerPageFeature } from "@/utils/page-lifecycle";

function initCustomScrollbar(): void {
	// 只处理katex元素的滚动条，使用浏览器原生滚动条
	const katexElements = document.querySelectorAll(
		".katex-display:not([data-scrollbar-initialized])",
	) as NodeListOf<HTMLElement>;
	katexElements.forEach((element) => {
		if (!element.parentNode) return;

		const container = document.createElement("div");
		container.className = "katex-display-container";
		element.parentNode.insertBefore(container, element);
		container.appendChild(element);

		// 使用浏览器原生滚动条，无自定义样式
		container.style.cssText = `
			overflow-x: auto;
		`;

		element.setAttribute("data-scrollbar-initialized", "true");
	});
}

function initHorizontalOverflowContainers(): void {
	const markdownTables = document.querySelectorAll(
		".custom-md table:not([data-horizontal-scroll-ready])",
	) as NodeListOf<HTMLElement>;

	markdownTables.forEach((table) => {
		if (
			table.parentElement?.classList.contains("horizontal-scroll-container")
		) {
			table.dataset.horizontalScrollReady = "true";
			return;
		}

		const container = document.createElement("div");
		container.className = "horizontal-scroll-container";
		table.parentNode?.insertBefore(container, table);
		container.appendChild(table);
		table.dataset.horizontalScrollReady = "true";
	});
}

function initContentOverflowEnhancements(): void {
	initCustomScrollbar();
	initHorizontalOverflowContainers();
}

export function registerContentOverflowListeners(): void {
	registerPageFeature("content-overflow", () => {
		const controller = new AbortController();
		let frame: number | null = null;

		const schedule = () => {
			if (frame !== null) return;
			frame = requestAnimationFrame(() => {
				frame = null;
				initContentOverflowEnhancements();
			});
		};
		document.addEventListener("password:decrypted", schedule, {
			signal: controller.signal,
		});
		schedule();

		return () => {
			controller.abort();
			if (frame !== null) cancelAnimationFrame(frame);
		};
	});
}
