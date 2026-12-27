import { registerPageFeature } from "@/utils/page-lifecycle";

function selectButton(
	buttons: HTMLButtonElement[],
	selected: HTMLButtonElement,
) {
	for (const button of buttons) {
		const active = String(button === selected);
		button.dataset.active = active;
		button.setAttribute("aria-pressed", active);
	}
}

function mountFootprintPage(): (() => void) | undefined {
	const root = document.querySelector<HTMLElement>("[data-footprint-page]");
	if (!root) return undefined;

	const cleanups: Array<() => void> = [];
	const yearButtons = Array.from(
		root.querySelectorAll<HTMLButtonElement>("[data-footprint-year-btn]"),
	);
	const yearPanels = Array.from(
		root.querySelectorAll<HTMLElement>("[data-footprint-year-panel]"),
	);

	// 年份切换（多年度时生效）
	for (const btn of yearButtons) {
		const handler = () => {
			const targetYear = btn.dataset.year;
			if (!targetYear) return;
			selectButton(yearButtons, btn);
			for (const panel of yearPanels) {
				const show = panel.dataset.year === targetYear;
				panel.classList.toggle("hidden", !show);
			}
		};
		btn.addEventListener("click", handler);
		cleanups.push(() => btn.removeEventListener("click", handler));
	}

	// 每个年份面板内的类型筛选（全部 / 文章 / 动态）
	for (const panel of yearPanels) {
		const filterButtons = Array.from(
			panel.querySelectorAll<HTMLButtonElement>("[data-footprint-kind-btn]"),
		);
		const entries = Array.from(
			panel.querySelectorAll<HTMLElement>("[data-footprint-entry]"),
		);
		const emptyBox = panel.querySelector<HTMLElement>("[data-footprint-empty]");

		for (const btn of filterButtons) {
			const handler = () => {
				const kind = btn.dataset.kind || "all";
				selectButton(filterButtons, btn);
				let visible = 0;
				for (const entry of entries) {
					const show = kind === "all" || entry.dataset.kind === kind;
					entry.classList.toggle("hidden", !show);
					if (show) visible += 1;
				}
				emptyBox?.classList.toggle("hidden", visible > 0);
			};
			btn.addEventListener("click", handler);
			cleanups.push(() => btn.removeEventListener("click", handler));
		}
	}

	return () => {
		for (const fn of cleanups) fn();
	};
}

registerPageFeature("footprint-page", mountFootprintPage);
