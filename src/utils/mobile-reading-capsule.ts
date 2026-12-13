import I18nKey from "@/i18n/i18nKey";
import { i18n } from "@/i18n/translation";
import {
	getLockedHeadingId,
	lockHeadingTo,
	onHeadingScrollLockRelease,
} from "@/utils/heading-scroll-lock";
import { registerPageFeature } from "@/utils/page-lifecycle";
import {
	computeTocItems,
	renderTocItemHTML,
	type TocInput,
	type TocItem,
} from "@/utils/toc-shared";
import { isArticleDetailPage } from "@/utils/url-utils";

const MOBILE_BREAKPOINT = 1024;
const RING_RADIUS = 11;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const DROPDOWN_FOLLOW_AT = 0.35;

interface ResolvedHeading {
	item: TocItem;
	element: HTMLElement;
	chapterNumber: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

function getCleanHeadingText(heading: HTMLElement): string {
	const clone = heading.cloneNode(true) as HTMLElement;
	for (const el of clone.querySelectorAll("script, style, .anchor-icon")) {
		el.remove();
	}
	return (clone.textContent ?? "").replace(/#+\s*$/, "").trim();
}

function getArticleContentElement(): HTMLElement | null {
	const postContainer = document.getElementById("post-container");
	if (!postContainer) return null;

	const decrypted =
		postContainer.querySelector<HTMLElement>("#decrypted-content");
	if (decrypted?.classList.contains("hidden")) {
		return null;
	}

	return (
		postContainer.querySelector<HTMLElement>(".markdown-content") ??
		postContainer.querySelector<HTMLElement>(".custom-md") ??
		postContainer.querySelector<HTMLElement>(".prose") ??
		postContainer
	);
}

function collectArticleHeadings(contentEl: HTMLElement | null): {
	resolved: ResolvedHeading[];
	totalChapters: number;
} {
	if (!contentEl) return { resolved: [], totalChapters: 0 };

	const rawHeadings = Array.from(
		contentEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
	).filter((el) => Boolean(el.id) && !el.closest("#decrypted-content.hidden"));

	if (rawHeadings.length === 0) return { resolved: [], totalChapters: 0 };

	const headingById = new Map<string, HTMLElement>();
	const inputs: TocInput[] = [];
	for (const heading of rawHeadings) {
		headingById.set(heading.id, heading);
		inputs.push({
			depth: Number.parseInt(heading.tagName.charAt(1), 10),
			slug: heading.id,
			text: getCleanHeadingText(heading),
		});
	}

	const tocItems = computeTocItems(inputs, { maxLevel: 3 });
	const resolved: ResolvedHeading[] = [];
	let currentChapter = 0;
	for (const item of tocItems) {
		const element = headingById.get(item.headingId);
		if (!element) continue;
		if (item.depthLevel === 0) {
			currentChapter += 1;
		}
		resolved.push({
			item,
			element,
			chapterNumber: item.badgeIndex ?? Math.max(1, currentChapter),
		});
	}
	return { resolved, totalChapters: currentChapter };
}

export function initMobileReadingCapsule(): void {
	if (typeof window === "undefined" || typeof document === "undefined") return;

	registerPageFeature("mobile-reading-capsule", () => {
		const root = document.getElementById("mobile-reading-capsule");
		const trigger = document.getElementById(
			"mobile-reading-capsule-trigger",
		) as HTMLButtonElement | null;
		const ringRoot = document.getElementById("mobile-capsule-ring");
		const ringArc = document.getElementById(
			"mobile-capsule-ring-arc",
		) as SVGCircleElement | null;
		const chapterBadge = document.getElementById("mobile-capsule-chapter");
		const chapterRatio = document.getElementById(
			"mobile-capsule-chapter-ratio",
		);
		const titleStage = document.querySelector<HTMLElement>(
			"#mobile-reading-capsule .mobile-capsule-title-stage",
		);
		const titleCurrent = document.getElementById(
			"mobile-capsule-title-current",
		);
		const dropdown = document.getElementById("mobile-reading-capsule-dropdown");
		const tocScroll = document.getElementById("mobile-capsule-toc-scroll");
		const tocContent = document.getElementById("mobile-capsule-toc-content");

		if (
			!root ||
			!trigger ||
			!ringArc ||
			!titleStage ||
			!titleCurrent ||
			!dropdown ||
			!tocScroll ||
			!tocContent
		) {
			return;
		}

		const controller = new AbortController();
		const { signal } = controller;

		ringArc.style.strokeDasharray = RING_CIRCUMFERENCE.toFixed(2);
		ringArc.style.strokeDashoffset = RING_CIRCUMFERENCE.toFixed(2);

		let resolvedHeadings: ResolvedHeading[] = [];
		let totalChapters = 0;
		let tocLinks: HTMLAnchorElement[] = [];
		let cachedContentOffsets: number[] = [];
		let cachedContentHeight = 0;
		let metricsDirty = true;
		let isVisible = false;
		let isOpen = false;
		let activeIndex = -1;
		let lastScrollY = window.scrollY;
		let rafId: number | null = null;
		let lastProgressPercent = -1;
		let contentMutationObserver: MutationObserver | null = null;

		const invalidateMetrics = () => {
			metricsDirty = true;
		};

		const measureContentOffsets = (contentEl: HTMLElement) => {
			const contentRect = contentEl.getBoundingClientRect();
			cachedContentHeight = contentRect.height;
			cachedContentOffsets = resolvedHeadings.map(
				({ element }) => element.getBoundingClientRect().top - contentRect.top,
			);
			metricsDirty = false;
		};

		const clearOutgoingTitleGhosts = () => {
			for (const anim of titleCurrent.getAnimations()) {
				anim.cancel();
			}
			for (const ghost of titleStage.querySelectorAll(
				".mobile-capsule-title-ghost",
			)) {
				for (const anim of ghost.getAnimations()) {
					anim.cancel();
				}
				ghost.remove();
			}
		};

		const centerActiveLinkInDropdown = () => {
			if (activeIndex < 0) return;
			const activeLink = tocLinks[activeIndex];
			if (!activeLink) return;
			if (tocScroll.scrollHeight <= tocScroll.clientHeight + 1) return;
			const scrollRect = tocScroll.getBoundingClientRect();
			const linkRect = activeLink.getBoundingClientRect();
			const offset = linkRect.top + linkRect.height / 2 - scrollRect.top;
			const targetTop =
				tocScroll.scrollTop +
				offset -
				tocScroll.clientHeight * DROPDOWN_FOLLOW_AT;
			tocScroll.scrollTo({
				top: Math.max(0, targetTop),
				behavior: "instant",
			});
		};

		const setCapsuleOpen = (
			nextOpen: boolean,
			options?: { restoreFocus?: boolean },
		) => {
			if (isOpen === nextOpen) return;
			const hadFocusInsideDropdown = dropdown.contains(document.activeElement);
			isOpen = nextOpen;
			root.dataset.open = String(isOpen);
			trigger.setAttribute("aria-expanded", String(isOpen));
			trigger.setAttribute(
				"aria-label",
				i18n(
					isOpen
						? I18nKey.chapterDropdownCollapse
						: I18nKey.chapterDropdownExpand,
				),
			);
			dropdown.inert = !isOpen;
			dropdown.setAttribute("aria-hidden", String(!isOpen));

			if (isOpen) {
				centerActiveLinkInDropdown();
				requestAnimationFrame(centerActiveLinkInDropdown);
			} else if (
				isVisible &&
				(options?.restoreFocus || hadFocusInsideDropdown)
			) {
				trigger.focus({ preventScroll: true });
			}
		};

		const syncNavbarHiddenState = () => {
			const navbarHidden =
				document.body.classList.contains("dynamic-navbar-hidden") ||
				Boolean(
					document
						.getElementById("navbar-wrapper")
						?.classList.contains("navbar-hidden"),
				);
			root.dataset.navbarHidden = String(navbarHidden);
			if (document.body.classList.contains("menu-open")) {
				setCapsuleOpen(false);
			}
		};

		const setCapsuleVisible = (nextVisible: boolean) => {
			if (isVisible === nextVisible) return;
			isVisible = nextVisible;
			root.dataset.visible = String(isVisible);
			root.inert = !isVisible;
			root.setAttribute("aria-hidden", String(!isVisible));
			if (!isVisible) {
				setCapsuleOpen(false);
			}
		};

		const updateChapterReadout = (index: number) => {
			const entry = index >= 0 ? resolvedHeadings[index] : undefined;
			const chapterNum = entry?.chapterNumber ?? 0;
			if (chapterBadge) {
				chapterBadge.textContent = chapterNum > 0 ? String(chapterNum) : "";
			}
			if (chapterRatio) {
				chapterRatio.textContent =
					chapterNum > 0 && totalChapters > 0
						? `${chapterNum} / ${totalChapters}`
						: "";
			}
		};

		const updateTitle = (nextText: string, nextIndex: number) => {
			const prevText = titleCurrent.textContent ?? "";
			const prevIndex = activeIndex;
			activeIndex = nextIndex;

			for (let i = 0; i < tocLinks.length; i++) {
				const link = tocLinks[i];
				const active = i === nextIndex;
				link.classList.toggle("visible", active);
				if (active) link.setAttribute("aria-current", "location");
				else link.removeAttribute("aria-current");
			}

			updateChapterReadout(nextIndex);

			if (prevText === nextText) return;

			clearOutgoingTitleGhosts();

			if (!prevText || prevIndex < 0 || prefersReducedMotion()) {
				titleCurrent.textContent = nextText;
				return;
			}

			const movingDown =
				nextIndex !== prevIndex
					? nextIndex > prevIndex
					: window.scrollY >= lastScrollY;
			const outgoingOffset = movingDown ? "-11px" : "11px";
			const incomingOffset = movingDown ? "11px" : "-11px";

			const ghost = document.createElement("span");
			ghost.className = "mobile-capsule-title-text mobile-capsule-title-ghost";
			ghost.setAttribute("aria-hidden", "true");
			ghost.textContent = prevText;
			titleStage.appendChild(ghost);

			titleCurrent.textContent = nextText;

			const ghostAnim = ghost.animate(
				[
					{ opacity: 1, transform: "translate3d(0, 0, 0)" },
					{
						opacity: 0,
						transform: `translate3d(0, ${outgoingOffset}, 0)`,
					},
				],
				{
					duration: 210,
					easing: "cubic-bezier(0.22, 1, 0.36, 1)",
					fill: "forwards",
				},
			);
			ghostAnim.onfinish = () => ghost.remove();
			ghostAnim.oncancel = () => ghost.remove();

			titleCurrent.animate(
				[
					{
						opacity: 0,
						transform: `translate3d(0, ${incomingOffset}, 0)`,
					},
					{ opacity: 1, transform: "translate3d(0, 0, 0)" },
				],
				{
					duration: 240,
					easing: "cubic-bezier(0.22, 1, 0.36, 1)",
					fill: "none",
				},
			);
		};

		const observeArticleContentMutations = (contentEl: HTMLElement | null) => {
			contentMutationObserver?.disconnect();
			contentMutationObserver = null;
			if (!contentEl || typeof MutationObserver === "undefined") return;
			contentMutationObserver = new MutationObserver(() => {
				invalidateMetrics();
				scheduleUpdate();
			});
			contentMutationObserver.observe(contentEl, {
				attributes: true,
				subtree: true,
				attributeFilter: ["class", "style", "hidden", "open"],
			});
		};

		const rebuildHeadings = () => {
			if (!isArticleDetailPage(window.location.pathname)) {
				resolvedHeadings = [];
				totalChapters = 0;
				cachedContentOffsets = [];
				metricsDirty = true;
				tocLinks = [];
				tocContent.innerHTML = "";
				activeIndex = -1;
				titleCurrent.textContent = "";
				updateChapterReadout(-1);
				observeArticleContentMutations(null);
				setCapsuleVisible(false);
				return;
			}

			const contentEl = getArticleContentElement();
			const collected = collectArticleHeadings(contentEl);
			resolvedHeadings = collected.resolved;
			totalChapters = collected.totalChapters;
			cachedContentOffsets = [];
			metricsDirty = true;
			activeIndex = -1;
			observeArticleContentMutations(contentEl);

			if (resolvedHeadings.length === 0) {
				tocLinks = [];
				tocContent.innerHTML = "";
				titleCurrent.textContent = "";
				updateChapterReadout(-1);
				setCapsuleVisible(false);
				return;
			}

			tocContent.innerHTML = resolvedHeadings
				.map(({ item }) => renderTocItemHTML(item))
				.join("");
			tocLinks = Array.from(
				tocContent.querySelectorAll<HTMLAnchorElement>("a[data-heading-id]"),
			);
			updateMetrics();
		};

		const updateMetrics = () => {
			rafId = null;

			if (
				window.innerWidth >= MOBILE_BREAKPOINT ||
				document.body.classList.contains("immersive-reading") ||
				!isArticleDetailPage(window.location.pathname) ||
				resolvedHeadings.length === 0
			) {
				setCapsuleVisible(false);
				return;
			}

			const contentEl = getArticleContentElement();
			if (!contentEl) {
				setCapsuleVisible(false);
				return;
			}

			syncNavbarHiddenState();

			if (
				metricsDirty ||
				cachedContentOffsets.length !== resolvedHeadings.length
			) {
				measureContentOffsets(contentEl);
			}

			const contentTopDocY =
				contentEl.getBoundingClientRect().top + window.scrollY;
			const startY = Math.max(0, contentTopDocY - 120);
			const endY = Math.max(
				startY + 1,
				contentTopDocY + cachedContentHeight - window.innerHeight * 0.55,
			);
			const maxDocScroll = Math.max(
				0,
				document.documentElement.scrollHeight - window.innerHeight,
			);
			const effectiveEndY = Math.min(endY, Math.max(startY + 1, maxDocScroll));
			const progress = clamp(
				(window.scrollY - startY) / Math.max(1, effectiveEndY - startY),
				0,
				1,
			);

			const shouldShow =
				window.scrollY >= Math.max(96, startY + 24) && maxDocScroll > 40;
			setCapsuleVisible(shouldShow);

			const dashOffset = RING_CIRCUMFERENCE * (1 - progress);
			ringArc.style.strokeDashoffset = dashOffset.toFixed(2);

			const percent = Math.round(progress * 100);
			if (percent !== lastProgressPercent) {
				lastProgressPercent = percent;
				if (ringRoot) {
					ringRoot.setAttribute("aria-valuenow", String(percent));
					ringRoot.setAttribute("aria-valuetext", `${percent}%`);
					ringRoot.setAttribute(
						"aria-label",
						i18n(I18nKey.readingProgressLabel).replace(
							"{percent}",
							String(percent),
						),
					);
				}
			}

			const navbarHidden = root.dataset.navbarHidden === "true";
			const readingLine = navbarHidden
				? Math.min(130, window.innerHeight * 0.22)
				: Math.min(188, window.innerHeight * 0.28);
			const readingLineRel = window.scrollY + readingLine - contentTopDocY;

			let currentIdx = 0;
			for (let i = 0; i < cachedContentOffsets.length; i++) {
				if (cachedContentOffsets[i] <= readingLineRel) {
					currentIdx = i;
				} else {
					break;
				}
			}

			if (
				window.scrollY >= maxDocScroll - 8 &&
				cachedContentOffsets.length > 0
			) {
				const lastHeadingViewportTop =
					contentTopDocY +
					cachedContentOffsets[cachedContentOffsets.length - 1] -
					window.scrollY;
				if (lastHeadingViewportTop < window.innerHeight * 0.72) {
					currentIdx = cachedContentOffsets.length - 1;
				}
			}

			const lockedId = getLockedHeadingId();
			if (lockedId) {
				const lockedIdx = resolvedHeadings.findIndex(
					({ item }) => item.headingId === lockedId,
				);
				if (lockedIdx >= 0) {
					currentIdx = lockedIdx;
				}
			}

			const nextTitle = resolvedHeadings[currentIdx]?.item.text ?? "";
			updateTitle(nextTitle, currentIdx);
			lastScrollY = window.scrollY;
		};

		const scheduleUpdate = () => {
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(updateMetrics);
		};

		const unsubLockRelease = onHeadingScrollLockRelease(scheduleUpdate);

		trigger.addEventListener(
			"click",
			(event) => {
				event.stopPropagation();
				if (!isVisible || resolvedHeadings.length === 0) return;
				setCapsuleOpen(!isOpen);
			},
			{ signal },
		);

		tocContent.addEventListener(
			"click",
			(event) => {
				const target = event.target as Element | null;
				const anchor = target?.closest<HTMLAnchorElement>("a[data-heading-id]");
				if (!anchor) return;
				event.preventDefault();

				const headingId = anchor.dataset.headingId;
				const targetHeading = headingId
					? document.getElementById(headingId)
					: null;
				if (targetHeading && headingId) {
					const navbarHidden =
						root.dataset.navbarHidden === "true" ||
						document.body.classList.contains("dynamic-navbar-hidden");
					const scrollOffset = navbarHidden ? 76 : 136;
					const targetTop = Math.max(
						0,
						targetHeading.getBoundingClientRect().top +
							window.scrollY -
							scrollOffset,
					);
					const reduced = prefersReducedMotion();
					window.tocInternalNavigation = true;
					if (!reduced && Math.abs(targetTop - window.scrollY) >= 2) {
						lockHeadingTo(headingId);
						updateMetrics();
					}
					window.scrollTo({
						top: targetTop,
						behavior: reduced ? "auto" : "smooth",
					});
				}
				setCapsuleOpen(false, {
					restoreFocus: event.detail === 0,
				});
			},
			{ signal },
		);

		document.addEventListener(
			"click",
			(event) => {
				if (!isOpen) return;
				const target = event.target;
				if (target instanceof Node && !root.contains(target)) {
					setCapsuleOpen(false);
				}
			},
			{ signal },
		);

		document.addEventListener(
			"keydown",
			(event) => {
				if (event.key === "Escape" && isOpen) {
					setCapsuleOpen(false, { restoreFocus: true });
				}
			},
			{ signal },
		);

		window.addEventListener("scroll", scheduleUpdate, {
			passive: true,
			signal,
		});
		window.addEventListener(
			"resize",
			() => {
				invalidateMetrics();
				scheduleUpdate();
			},
			{ passive: true, signal },
		);
		document.addEventListener("password:decrypted", rebuildHeadings, {
			signal,
		});
		document.fonts?.ready?.then(() => {
			if (!signal.aborted) {
				invalidateMetrics();
				scheduleUpdate();
			}
		});

		const resizeObserver = new ResizeObserver(() => {
			invalidateMetrics();
			scheduleUpdate();
		});
		resizeObserver.observe(document.body);

		const navbarObserver = new MutationObserver(syncNavbarHiddenState);
		const navbarWrapper = document.getElementById("navbar-wrapper");
		if (navbarWrapper) {
			navbarObserver.observe(navbarWrapper, {
				attributes: true,
				attributeFilter: ["class"],
			});
		}
		navbarObserver.observe(document.body, {
			attributes: true,
			attributeFilter: ["class"],
		});

		rebuildHeadings();

		return () => {
			controller.abort();
			unsubLockRelease();
			resizeObserver.disconnect();
			navbarObserver.disconnect();
			contentMutationObserver?.disconnect();
			contentMutationObserver = null;
			if (rafId !== null) {
				window.cancelAnimationFrame(rafId);
				rafId = null;
			}
			clearOutgoingTitleGhosts();
			isVisible = false;
			isOpen = false;
			activeIndex = -1;
			root.dataset.visible = "false";
			root.dataset.open = "false";
			root.inert = true;
			root.setAttribute("aria-hidden", "true");
			dropdown.inert = true;
			dropdown.setAttribute("aria-hidden", "true");
			trigger.setAttribute("aria-expanded", "false");
			tocContent.innerHTML = "";
			titleCurrent.textContent = "";
			updateChapterReadout(-1);
		};
	});
}
