import { registerPageFeature } from "@/utils/page-lifecycle";

/** 全局委托处理 Markdown 防剧透文本（:spoiler[内容]）的点击/轻触/键盘显露 */
export function initMarkdownSpoilers(): void {
	let phaseIndex = 0;
	registerPageFeature("markdown-spoilers", () => {
		const controller = new AbortController();
		const { signal } = controller;

		const assignSpoilerPhases = (root: ParentNode = document): void => {
			const spoilers = root.querySelectorAll<HTMLElement>(".md-spoiler");
			for (const el of spoilers) {
				if (!el.dataset.spoilerPhase) {
					el.dataset.spoilerPhase = String(phaseIndex++ % 4);
				}
			}
		};

		const toggleSpoiler = (el: HTMLElement): void => {
			const revealed = el.classList.toggle("is-revealed");
			el.setAttribute("aria-pressed", String(revealed));
		};

		document.addEventListener(
			"click",
			(e) => {
				const target = e.target as Element | null;
				const spoiler = target?.closest<HTMLElement>(".md-spoiler");
				if (!spoiler) return;
				if (spoiler.classList.contains("is-revealed")) {
					// 若已显露且点击了内部链接，放行链接跳转
					if (target?.closest("a")) {
						return;
					}
					// 若用户刚拖拽选中了已显露文本，不因松开鼠标误合上剧透
					const selection = window.getSelection();
					if (
						selection &&
						!selection.isCollapsed &&
						selection.toString().trim().length > 0 &&
						spoiler.contains(selection.anchorNode)
					) {
						return;
					}
				} else if (target?.closest("a")) {
					e.preventDefault();
				}
				toggleSpoiler(spoiler);
			},
			{ signal },
		);

		document.addEventListener(
			"keydown",
			(e) => {
				if (e.key !== "Enter" && e.key !== " ") return;
				const target = e.target as HTMLElement | null;
				if (!target?.classList?.contains("md-spoiler")) return;
				e.preventDefault();
				toggleSpoiler(target);
			},
			{ signal },
		);

		assignSpoilerPhases(document);

		document.addEventListener(
			"password:decrypted",
			() => {
				assignSpoilerPhases(document);
			},
			{ signal },
		);

		const observeRoot =
			document.getElementById("swup-container") ?? document.body;
		let observer: MutationObserver | null = null;
		if (observeRoot) {
			observer = new MutationObserver((mutations) => {
				for (const mutation of mutations) {
					for (const node of mutation.addedNodes) {
						if (!(node instanceof HTMLElement)) continue;
						if (node.classList.contains("md-spoiler")) {
							if (!node.dataset.spoilerPhase) {
								node.dataset.spoilerPhase = String(phaseIndex++ % 4);
							}
						} else if (node.querySelector(".md-spoiler")) {
							assignSpoilerPhases(node);
						}
					}
				}
			});
			observer.observe(observeRoot, { childList: true, subtree: true });
		}

		return () => {
			controller.abort();
			observer?.disconnect();
			observer = null;
		};
	});
}
