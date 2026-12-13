import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import { registerPageFeature } from "@/utils/page-lifecycle";

function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

export function initPostSummaryPanels(): void {
	if (typeof window === "undefined" || typeof document === "undefined") return;

	registerPageFeature("post-summary-panel", () => {
		const panels = Array.from(
			document.querySelectorAll<HTMLElement>("[data-post-summary]"),
		);
		if (panels.length === 0) return;

		const controller = new AbortController();
		const { signal } = controller;
		const activeFrames = new Map<HTMLElement, number>();

		const cancelPanelTyping = (panel: HTMLElement) => {
			const frameId = activeFrames.get(panel);
			if (frameId !== undefined) {
				window.cancelAnimationFrame(frameId);
				activeFrames.delete(panel);
			}
			panel.dataset.typing = "false";
		};

		const expandLabel = i18n(I18nKey.postSummaryExpand);
		const collapseLabel = i18n(I18nKey.postSummaryCollapse);

		for (const panel of panels) {
			const trigger = panel.querySelector<HTMLButtonElement>(
				"[data-summary-trigger]",
			);
			const output = panel.querySelector<HTMLElement>("[data-summary-output]");
			const statusLabel = panel.querySelector<HTMLElement>(
				"[data-summary-action-label]",
			);
			const fullSummary = (panel.dataset.summary ?? "").trim();

			if (!trigger || !output || !fullSummary) continue;

			trigger.addEventListener(
				"click",
				() => {
					const willOpen = panel.dataset.open !== "true";
					cancelPanelTyping(panel);

					panel.dataset.open = String(willOpen);
					trigger.setAttribute("aria-expanded", String(willOpen));
					if (statusLabel) {
						statusLabel.textContent = willOpen ? collapseLabel : expandLabel;
					}

					if (!willOpen) {
						return;
					}

					if (prefersReducedMotion() || panel.dataset.typed === "true") {
						output.textContent = fullSummary;
						panel.dataset.typing = "false";
						panel.dataset.typed = "true";
						return;
					}

					const chars = Array.from(fullSummary);
					if (chars.length === 0) return;

					output.textContent = "";
					panel.dataset.typing = "true";

					const intervalMs = Math.min(
						22,
						Math.max(8, 3000 / Math.max(1, chars.length)),
					);
					const startTime = performance.now();
					let shownCount = 0;

					const step = (now: number) => {
						if (
							signal.aborted ||
							!panel.isConnected ||
							panel.dataset.open !== "true"
						) {
							cancelPanelTyping(panel);
							return;
						}

						const elapsed = Math.max(0, now - startTime);
						const targetCount = Math.min(
							chars.length,
							Math.floor(elapsed / intervalMs) + 1,
						);

						if (targetCount > shownCount) {
							shownCount = targetCount;
							output.textContent = chars.slice(0, shownCount).join("");
						}

						if (shownCount >= chars.length) {
							activeFrames.delete(panel);
							panel.dataset.typing = "false";
							panel.dataset.typed = "true";
							return;
						}

						activeFrames.set(panel, window.requestAnimationFrame(step));
					};

					activeFrames.set(panel, window.requestAnimationFrame(step));
				},
				{ signal },
			);
		}

		return () => {
			controller.abort();
			for (const [panel, frameId] of activeFrames) {
				window.cancelAnimationFrame(frameId);
				panel.dataset.typing = "false";
			}
			activeFrames.clear();
		};
	});
}
