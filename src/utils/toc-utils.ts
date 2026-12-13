/**
 * TOC (Table of Contents) 工具类
 * 用于 SidebarTOC、FloatingTOC 与 ImmersiveTOC 的共享逻辑。
 *
 * 滚动与游标动画参考 cosZone/astro-koharu（useReadingProgress + useTocGlide）：
 * - 章节内连续阅读进度（0–1），游标与已读光轨随正文滚动实时推进；
 * - 双独立弹簧物理（右侧激活胶囊带微拉伸，左侧四角星芒带速度微倾角 --toc-lean）；
 * - 目录自动跟随采用 [15%, 75%] 舒适带并在鼠标悬停目录时暂停跟随。
 */

import {
	type GlideSpan,
	type GlideState,
	glideAt,
	glideSpan,
	isGlideAtRest,
	LIVELY_GLIDE_FEEL,
	prefersReducedMotion,
	stepGlide,
} from "@/utils/glide-spring";
import {
	getLockedHeadingId,
	lockHeadingTo,
	onHeadingScrollLockRelease,
} from "@/utils/heading-scroll-lock";
import {
	computeTocItems,
	renderTocItemHTML,
	type TocInput,
} from "@/utils/toc-shared";
import { isArticleDetailPage } from "@/utils/url-utils";

export interface TOCConfig {
	contentId: string;
	indicatorId: string;
	maxLevel?: number;
	scrollOffset?: number;
	onActiveChange?: (headingIds: string[]) => void;
}

const LEAN_PER_SPEED = -0.03;
const MAX_LEAN = 24;
const COMFORT_BAND_MIN = 0.15;
const COMFORT_BAND_MAX = 0.75;
const FOLLOW_AT = 0.35;
const STAR_HALF_HEIGHT = 9;

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/**
 * 获取当前视口内的标题 ID；没有标题可见时回退到最接近视口顶部的一项。
 * 文章阅读轨（immersive-scroll-rail.ts）复用此判定。
 */
export function getVisibleHeadingIds(headings: HTMLElement[]): string[] {
	const visibleHeadingIds: string[] = [];

	headings.forEach((heading) => {
		if (!heading.id) return;
		const rect = heading.getBoundingClientRect();
		if (rect.top < window.innerHeight && rect.bottom > 0) {
			visibleHeadingIds.push(heading.id);
		}
	});

	if (visibleHeadingIds.length === 0 && headings.length > 0) {
		let closestHeading: string | null = null;
		let minDistance = Number.POSITIVE_INFINITY;

		headings.forEach((heading) => {
			if (!heading.id) return;
			const distance = Math.abs(heading.getBoundingClientRect().top);
			if (distance < minDistance) {
				minDistance = distance;
				closestHeading = heading.id;
			}
		});

		if (closestHeading) visibleHeadingIds.push(closestHeading);
	}

	return visibleHeadingIds;
}

interface ReadingPosition {
	activeIndex: number;
	progress: number;
}

interface TocTargetGeometry {
	wash: GlideSpan;
	starY: number;
	trackTop: number;
	trackHeight: number;
}

export class TOCManager {
	private tocItems: HTMLElement[] = [];
	private headingElements: (HTMLElement | null)[] = [];
	private maxLevel: number;
	private contentId: string;
	private indicatorId: string;
	private scrollOffset: number;
	private onActiveChange?: (headingIds: string[]) => void;

	private eventController: AbortController | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private contentResizeObserver: ResizeObserver | null = null;
	private contentMutationObserver: MutationObserver | null = null;
	private lockUnsubscribe: (() => void) | null = null;
	private scrollFrame: number | null = null;
	private springFrame: number | null = null;
	private lastSpringTime = 0;

	private washState: GlideState | null = null;
	private starState: GlideState | null = null;
	private activeIndex = -1;
	private sectionProgress = 0;
	private followedOnce = false;
	private cachedHeadingOffsets: { index: number; topOffset: number }[] = [];
	private cachedContentHeight = 0;
	private metricsDirty = true;

	constructor(config: TOCConfig) {
		this.contentId = config.contentId;
		this.indicatorId = config.indicatorId;
		this.maxLevel = config.maxLevel || 3;
		this.scrollOffset = config.scrollOffset || 80;
		this.onActiveChange = config.onActiveChange;
	}

	private getContentContainer(): HTMLElement | null {
		return (
			document.querySelector<HTMLElement>(".custom-md") ||
			document.querySelector<HTMLElement>(".prose") ||
			document.querySelector<HTMLElement>(".markdown-content")
		);
	}

	private getAllHeadings(): HTMLElement[] {
		const contentContainer = this.getContentContainer();
		if (!contentContainer) return [];
		return Array.from(
			contentContainer.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
		);
	}

	private getCleanTextContent(element: HTMLElement): string {
		const clone = element.cloneNode(true) as HTMLElement;
		for (const el of clone.querySelectorAll("script, style")) {
			el.remove();
		}
		return clone.textContent || "";
	}

	private getEmptyStateHTML(): string {
		return "";
	}

	public hasItems(): boolean {
		return this.tocItems.length > 0;
	}

	private domHeadingsToInputs(headings: HTMLElement[]): TocInput[] {
		return headings.map((heading) => {
			const depth = Number.parseInt(heading.tagName.charAt(1), 10);
			let text = this.getCleanTextContent(heading)
				.replace(/#+\s*$/, "")
				.trim();

			if (!text) {
				const dataSubtitles = heading.getAttribute("data-subtitles");
				if (dataSubtitles) {
					try {
						const subtitles = JSON.parse(dataSubtitles);
						text = Array.isArray(subtitles) ? subtitles[0] : subtitles;
					} catch {
						// ignore
					}
				}
			}

			return { depth, slug: heading.id, text };
		});
	}

	public generateTOCHTML(): string {
		const headings = this.getAllHeadings();
		if (headings.length === 0) return this.getEmptyStateHTML();

		const items = computeTocItems(this.domHeadingsToInputs(headings), {
			maxLevel: this.maxLevel,
		});
		if (items.length === 0) return this.getEmptyStateHTML();

		let tocHTML = "";
		for (const item of items) {
			tocHTML += renderTocItemHTML(item);
		}

		tocHTML += `<div id="${this.indicatorId}" style="opacity: 0;" class="toc-active-indicator"><span class="toc-petal" aria-hidden="true"></span></div>`;
		return tocHTML;
	}

	public updateTOCContent(): void {
		const tocContent = document.getElementById(this.contentId);
		if (!tocContent) return;

		tocContent.innerHTML = this.generateTOCHTML();
		tocContent.style.removeProperty("--toc-read-height");
		tocContent.style.removeProperty("--toc-read-opacity");
		this.resetSpringState();
		this.tocItems = Array.from(
			document.querySelectorAll<HTMLElement>(`#${this.contentId} a`),
		);
		this.resolveHeadingElements();
	}

	private resolveHeadingElements(): void {
		this.headingElements = this.tocItems.map((item) => {
			const id = item.dataset.headingId;
			return id ? document.getElementById(id) : null;
		});
		this.metricsDirty = true;
	}

	private invalidateHeadingMetrics = (): void => {
		this.metricsDirty = true;
	};

	private resetSpringState(): void {
		this.stopSpring();
		this.washState = null;
		this.starState = null;
		this.activeIndex = -1;
		this.sectionProgress = 0;
		this.followedOnce = false;
	}

	private ensurePetalElement(indicator: HTMLElement): HTMLElement {
		const existing = indicator.querySelector<HTMLElement>(".toc-petal");
		if (existing) return existing;
		const petal = document.createElement("span");
		petal.className = "toc-petal";
		petal.setAttribute("aria-hidden", "true");
		indicator.append(petal);
		return petal;
	}

	private measureHeadingOffsets(content: HTMLElement | null): void {
		const contentRect = content?.getBoundingClientRect();
		const baseTop = contentRect ? contentRect.top : 0;
		this.cachedContentHeight = contentRect
			? contentRect.height
			: document.documentElement.scrollHeight;
		const nextOffsets: { index: number; topOffset: number }[] = [];
		for (let i = 0; i < this.tocItems.length; i++) {
			const el = this.headingElements[i];
			if (!el?.isConnected || el.getClientRects().length === 0) continue;
			nextOffsets.push({
				index: i,
				topOffset: el.getBoundingClientRect().top - baseTop,
			});
		}
		this.cachedHeadingOffsets = nextOffsets;
		this.metricsDirty = false;
	}

	/**
	 * 计算阅读触发线对应的当前章节索引与章节内连续进度（0–1）。
	 * 章节相对坐标缓存于正文容器，滚动帧仅读取一次容器几何；接近页面底部时平滑下移阅读线。
	 */
	private computeReadingPosition(): ReadingPosition {
		const count = this.tocItems.length;
		if (count === 0) return { activeIndex: -1, progress: 0 };

		const content = this.getContentContainer();
		if (this.metricsDirty) {
			this.measureHeadingOffsets(content);
		}

		if (this.cachedHeadingOffsets.length === 0) {
			return { activeIndex: 0, progress: 0 };
		}

		const scrollY = window.scrollY;
		const viewportH = window.innerHeight;
		const maxScrollY = Math.max(
			0,
			document.documentElement.scrollHeight - viewportH,
		);
		const baseOffset = this.scrollOffset + 40;
		const bottomZone = Math.max(1, viewportH * 0.45);
		const bottomBlend =
			maxScrollY > 0 ? clamp(1 - (maxScrollY - scrollY) / bottomZone, 0, 1) : 0;
		const readingLineDocY =
			scrollY +
			baseOffset +
			bottomBlend * Math.max(0, viewportH * 0.78 - baseOffset);

		const contentTopDocY = content
			? content.getBoundingClientRect().top + scrollY
			: 0;
		const readingLineRel = readingLineDocY - contentTopDocY;
		const contentEndRel = content
			? this.cachedContentHeight
			: document.documentElement.scrollHeight;

		const offsets = this.cachedHeadingOffsets;
		let pos = -1;
		for (let i = 0; i < offsets.length; i++) {
			if (offsets[i].topOffset <= readingLineRel) {
				pos = i;
			} else {
				break;
			}
		}

		const lockedId = getLockedHeadingId();
		if (lockedId) {
			const lockedPos = offsets.findIndex(
				(entry) => this.tocItems[entry.index]?.dataset.headingId === lockedId,
			);
			if (lockedPos >= 0) {
				const sectionStart = offsets[lockedPos].topOffset;
				const sectionEnd =
					lockedPos + 1 < offsets.length
						? offsets[lockedPos + 1].topOffset
						: Math.max(sectionStart + 1, contentEndRel);
				const lockedProgress =
					pos === lockedPos
						? clamp(
								(readingLineRel - sectionStart) /
									Math.max(1, sectionEnd - sectionStart),
								0,
								1,
							)
						: 0;
				return {
					activeIndex: offsets[lockedPos].index,
					progress: lockedProgress,
				};
			}
		}

		if (pos < 0) {
			return { activeIndex: offsets[0].index, progress: 0 };
		}

		const sectionStart = offsets[pos].topOffset;
		const sectionEnd =
			pos + 1 < offsets.length
				? offsets[pos + 1].topOffset
				: Math.max(sectionStart + 1, contentEndRel);
		const progress = clamp(
			(readingLineRel - sectionStart) / Math.max(1, sectionEnd - sectionStart),
			0,
			1,
		);

		return { activeIndex: offsets[pos].index, progress };
	}

	private measureTargetGeometry(): TocTargetGeometry | null {
		const tocContent = document.getElementById(this.contentId);
		if (
			!tocContent ||
			this.tocItems.length === 0 ||
			this.activeIndex < 0 ||
			this.activeIndex >= this.tocItems.length
		) {
			return null;
		}

		const activeItem = this.tocItems[this.activeIndex];
		if (tocContent.offsetHeight === 0 || activeItem.offsetHeight === 0) {
			return null;
		}

		const firstItem = this.tocItems[0];
		const lastItem = this.tocItems[this.tocItems.length - 1];

		let top: number;
		let height: number;
		let firstItemTop: number;
		let lastItemBottom: number;

		if (
			activeItem.offsetParent === tocContent &&
			firstItem.offsetParent === tocContent &&
			lastItem.offsetParent === tocContent
		) {
			top = activeItem.offsetTop;
			height = activeItem.offsetHeight;
			firstItemTop = firstItem.offsetTop;
			lastItemBottom = lastItem.offsetTop + lastItem.offsetHeight;
		} else {
			const contentRect = tocContent.getBoundingClientRect();
			const activeRect = activeItem.getBoundingClientRect();
			const firstRect = firstItem.getBoundingClientRect();
			const lastRect = lastItem.getBoundingClientRect();
			top = activeRect.top - contentRect.top;
			height = activeRect.height;
			firstItemTop = firstRect.top - contentRect.top;
			lastItemBottom = lastRect.bottom - contentRect.top;
		}

		const trackTop = Math.max(0, firstItemTop + 6);
		const trackBottom = Math.max(trackTop, lastItemBottom - 6);
		const trackHeight = trackBottom - trackTop;

		const inset = Math.min(8, height * 0.25);
		const starY =
			top + inset + Math.max(0, height - inset * 2) * this.sectionProgress;

		return {
			wash: { left: top, right: top + height },
			starY,
			trackTop,
			trackHeight,
		};
	}

	private paintSpringFrame(
		wash: GlideSpan,
		starY: number,
		starVelocity: number,
		trackTop: number,
		trackHeight: number,
	): void {
		const indicator = document.getElementById(this.indicatorId);
		const tocContent = document.getElementById(this.contentId);
		if (!indicator || !tocContent) return;

		const petal = this.ensurePetalElement(indicator);
		const washTop = wash.left;
		const washBottom = Math.max(wash.right, washTop);
		const washHeight = washBottom - washTop;

		// 跨节快速滑行时，若星芒领先胶囊边缘则贴边跟随，避免脱离当前行范围
		const clampedStarY = clamp(starY, washTop, washBottom);
		const readHeight = clamp(clampedStarY - trackTop, 0, trackHeight);
		const lean = clamp(starVelocity * LEAN_PER_SPEED, -MAX_LEAN, MAX_LEAN);

		tocContent.style.setProperty("--toc-track-top", `${trackTop}px`);
		tocContent.style.setProperty("--toc-track-height", `${trackHeight}px`);
		tocContent.style.setProperty("--toc-read-height", `${readHeight}px`);
		tocContent.style.setProperty("--toc-read-opacity", "1");

		indicator.style.setProperty("--toc-indicator-y", `${washTop}px`);
		indicator.style.setProperty("--toc-indicator-h", `${washHeight}px`);
		indicator.style.opacity = "1";

		petal.style.setProperty(
			"--toc-star-offset-y",
			`${clampedStarY - washTop - STAR_HALF_HEIGHT}px`,
		);
		petal.style.setProperty("--toc-lean", `${lean.toFixed(2)}deg`);
	}

	private setGlidingState(gliding: boolean): void {
		const indicator = document.getElementById(this.indicatorId);
		if (!indicator) return;
		const petal = indicator.querySelector<HTMLElement>(".toc-petal");
		if (gliding) {
			indicator.dataset.gliding = "true";
			if (petal) petal.dataset.gliding = "true";
		} else {
			delete indicator.dataset.gliding;
			if (petal) delete petal.dataset.gliding;
		}
	}

	private snapIndicator(): void {
		this.stopSpring();
		const target = this.measureTargetGeometry();
		if (!target) {
			const indicator = document.getElementById(this.indicatorId);
			const tocContent = document.getElementById(this.contentId);
			if (indicator) indicator.style.opacity = "0";
			if (tocContent) tocContent.style.setProperty("--toc-read-opacity", "0");
			this.washState = null;
			this.starState = null;
			return;
		}
		this.washState = glideAt(target.wash);
		this.starState = glideAt({ left: target.starY, right: target.starY });
		this.paintSpringFrame(
			target.wash,
			target.starY,
			0,
			target.trackTop,
			target.trackHeight,
		);
	}

	private stopSpring(): void {
		if (this.springFrame !== null) {
			cancelAnimationFrame(this.springFrame);
			this.springFrame = null;
		}
		this.setGlidingState(false);
	}

	private tickSpring = (now: number): void => {
		this.springFrame = null;
		const target = this.measureTargetGeometry();
		if (
			!target ||
			!this.washState ||
			!this.starState ||
			prefersReducedMotion()
		) {
			this.snapIndicator();
			return;
		}

		const elapsed = now - this.lastSpringTime;
		this.lastSpringTime = now;

		const starTarget: GlideSpan = { left: target.starY, right: target.starY };
		this.washState = stepGlide(
			this.washState,
			target.wash,
			LIVELY_GLIDE_FEEL,
			elapsed,
		);
		this.starState = stepGlide(
			this.starState,
			starTarget,
			LIVELY_GLIDE_FEEL,
			elapsed,
		);

		if (
			isGlideAtRest(this.washState, target.wash) &&
			isGlideAtRest(this.starState, starTarget)
		) {
			this.snapIndicator();
			return;
		}

		const stretchedWash = glideSpan(this.washState, LIVELY_GLIDE_FEEL);
		this.paintSpringFrame(
			stretchedWash,
			this.starState.center,
			this.starState.centerVelocity,
			target.trackTop,
			target.trackHeight,
		);
		this.springFrame = requestAnimationFrame(this.tickSpring);
	};

	private kickSpring(): void {
		if (this.springFrame !== null || document.hidden) return;
		this.setGlidingState(true);
		this.lastSpringTime = performance.now();
		this.springFrame = requestAnimationFrame(this.tickSpring);
	}

	/**
	 * 更新活动状态与双弹簧滑行目标（章节变化时高亮并按舒适带自动跟随，同章内平滑推进星芒与进度线）。
	 */
	public updateActiveState(): void {
		if (!this.tocItems || this.tocItems.length === 0) {
			this.onActiveChange?.([]);
			return;
		}

		const { activeIndex, progress } = this.computeReadingPosition();
		const prevIndex = this.activeIndex;
		this.activeIndex = activeIndex;
		this.sectionProgress = progress;

		if (activeIndex !== prevIndex) {
			this.tocItems.forEach((item, index) => {
				const isActive = index === activeIndex;
				item.classList.toggle("visible", isActive);
				if (isActive) {
					item.setAttribute("aria-current", "location");
				} else {
					item.removeAttribute("aria-current");
				}
			});
			const activeId =
				activeIndex >= 0
					? this.tocItems[activeIndex]?.dataset.headingId
					: undefined;
			this.onActiveChange?.(activeId ? [activeId] : []);

			if (activeIndex >= 0) {
				const activeItem = this.tocItems[activeIndex];
				if (activeItem) {
					this.scrollToActiveItem(activeItem, !this.followedOnce);
					this.followedOnce = true;
				}
			}
		}

		if (activeIndex < 0) {
			this.stopSpring();
			this.snapIndicator();
			return;
		}

		const isFirstReveal = this.washState === null || this.starState === null;
		if (isFirstReveal || prefersReducedMotion() || document.hidden) {
			this.stopSpring();
			this.snapIndicator();
			return;
		}

		this.kickSpring();
	}

	private scheduleScrollUpdate = (): void => {
		if (this.scrollFrame !== null) return;
		this.scrollFrame = requestAnimationFrame(() => {
			this.scrollFrame = null;
			this.updateActiveState();
		});
	};

	/**
	 * 目录自动跟随（舒适带 [15%, 75%] 内不抖动，鼠标悬停在目录容器上时暂停跟随不抢滚动条）
	 */
	private scrollToActiveItem(activeItem: HTMLElement, instant = false): void {
		const tocContainer = document
			.getElementById(this.contentId)
			?.closest<HTMLElement>(".toc-scroll-container");
		if (!tocContainer) return;
		if (tocContainer.scrollHeight <= tocContainer.clientHeight + 1) return;
		if (!instant && tocContainer.matches(":hover")) return;

		const viewH = tocContainer.clientHeight;
		if (!viewH) return;
		const containerRect = tocContainer.getBoundingClientRect();
		const itemRect = activeItem.getBoundingClientRect();
		const offset = itemRect.top + itemRect.height / 2 - containerRect.top;

		if (
			offset >= viewH * COMFORT_BAND_MIN &&
			offset <= viewH * COMFORT_BAND_MAX
		) {
			return;
		}

		const targetScroll = tocContainer.scrollTop + offset - viewH * FOLLOW_AT;
		tocContainer.scrollTo({
			top: targetScroll,
			behavior: instant || prefersReducedMotion() ? "instant" : "smooth",
		});
	}

	public handleClick(event: Event): void {
		event.preventDefault();
		const target = event.currentTarget as HTMLAnchorElement;
		const id = decodeURIComponent(
			target.getAttribute("href")?.substring(1) || "",
		);
		const targetElement = document.getElementById(id);

		if (targetElement) {
			const targetTop = Math.max(
				0,
				targetElement.getBoundingClientRect().top +
					window.pageYOffset -
					this.scrollOffset,
			);
			const reduced = prefersReducedMotion();
			if (!reduced && Math.abs(targetTop - window.scrollY) >= 2) {
				lockHeadingTo(id);
				this.updateActiveState();
			}

			window.scrollTo({
				top: targetTop,
				behavior: reduced ? "auto" : "smooth",
			});
		}
	}

	public setupObserver(): void {
		this.bindTrackingListeners();
	}

	private bindTrackingListeners(): void {
		this.eventController?.abort();
		this.eventController = new AbortController();
		const { signal } = this.eventController;
		this.lockUnsubscribe?.();
		this.lockUnsubscribe = onHeadingScrollLockRelease(() => {
			this.scheduleScrollUpdate();
		});

		const clickHandler = this.handleClick.bind(this);
		this.tocItems.forEach((item) => {
			item.addEventListener("click", clickHandler, { signal });
		});

		window.addEventListener("scroll", this.scheduleScrollUpdate, {
			passive: true,
			signal,
		});
		window.addEventListener(
			"resize",
			() => {
				this.invalidateHeadingMetrics();
				this.scheduleScrollUpdate();
			},
			{
				passive: true,
				signal,
			},
		);
		document.addEventListener(
			"visibilitychange",
			() => {
				if (document.hidden) {
					this.stopSpring();
				} else {
					this.invalidateHeadingMetrics();
					this.snapIndicator();
				}
			},
			{ signal },
		);

		document.fonts?.ready?.then(() => {
			if (!signal.aborted) {
				this.invalidateHeadingMetrics();
				this.scheduleScrollUpdate();
			}
		});
	}

	public bindClickEvents(): void {
		// 统一由 bindTrackingListeners 幂等绑定
	}

	private setupResizeObservers(): void {
		this.resizeObserver?.disconnect();
		this.contentResizeObserver?.disconnect();
		this.contentMutationObserver?.disconnect();
		if (typeof ResizeObserver === "undefined") {
			this.resizeObserver = null;
			this.contentResizeObserver = null;
			this.contentMutationObserver = null;
			return;
		}

		const tocContent = document.getElementById(this.contentId);
		if (tocContent) {
			this.resizeObserver = new ResizeObserver(() => {
				if (this.tocItems.length > 0) {
					if (this.springFrame === null) {
						this.snapIndicator();
					}
					this.scheduleScrollUpdate();
				}
			});
			this.resizeObserver.observe(tocContent);
		}

		const articleContent = this.getContentContainer();
		if (articleContent) {
			this.contentResizeObserver = new ResizeObserver(() => {
				this.invalidateHeadingMetrics();
				this.scheduleScrollUpdate();
			});
			this.contentResizeObserver.observe(articleContent);

			if (typeof MutationObserver !== "undefined") {
				this.contentMutationObserver = new MutationObserver(() => {
					this.invalidateHeadingMetrics();
					this.scheduleScrollUpdate();
				});
				this.contentMutationObserver.observe(articleContent, {
					attributes: true,
					subtree: true,
					attributeFilter: ["class", "style", "hidden", "open"],
				});
			}
		}
	}

	public cleanup(): void {
		this.eventController?.abort();
		this.eventController = null;
		this.lockUnsubscribe?.();
		this.lockUnsubscribe = null;
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.contentResizeObserver?.disconnect();
		this.contentResizeObserver = null;
		this.contentMutationObserver?.disconnect();
		this.contentMutationObserver = null;
		if (this.scrollFrame !== null) {
			cancelAnimationFrame(this.scrollFrame);
			this.scrollFrame = null;
		}
		this.resetSpringState();
	}

	public render(): void {
		this.updateTOCContent();
		this.bindTrackingListeners();
		this.setupResizeObservers();
		this.updateActiveState();
	}

	private anchorsMatchCurrentContent(anchors: HTMLElement[]): boolean {
		const expected = computeTocItems(
			this.domHeadingsToInputs(this.getAllHeadings()),
			{ maxLevel: this.maxLevel },
		);
		if (expected.length !== anchors.length) return false;
		return expected.every(
			(item, i) => anchors[i].dataset.headingId === item.headingId,
		);
	}

	public attach(): void {
		const tocContent = document.getElementById(this.contentId);
		if (!tocContent) return;

		const anchors = Array.from(tocContent.querySelectorAll<HTMLElement>("a"));

		if (anchors.length === 0 || !this.anchorsMatchCurrentContent(anchors)) {
			this.render();
			return;
		}

		this.resetSpringState();
		this.tocItems = anchors;
		this.resolveHeadingElements();
		this.bindTrackingListeners();
		this.setupResizeObservers();
		this.updateActiveState();
	}

	public init(): void {
		this.render();
	}
}

export function isPostPage(): boolean {
	return isArticleDetailPage(window.location.pathname);
}
