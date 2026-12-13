/**
 * 桌面端顶部导航栏 & 下拉菜单共享滑动胶囊控制器。
 *
 * 运动物理参考 cosZone/astro-koharu（src/lib/glide.ts + src/hooks/useGlideIndicator.ts）：
 * 复用 src/utils/glide-spring.ts 的双独立弹簧与速度前倾拉伸模型，
 * CSS 仅负责 opacity / scale 原地绽放与收起（180ms 淡出宽限期内切入新目标继续平滑滑行）。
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

interface AxisSpan extends GlideSpan {
	crossStart: number;
	crossSize: number;
}

type GlideAxis = "x" | "y";

const FADE_OUT_MS = 180;

function measureSpan(
	target: HTMLElement,
	container: HTMLElement,
	axis: GlideAxis,
): AxisSpan | null {
	if (
		!target.isConnected ||
		!container.isConnected ||
		container.offsetWidth === 0 ||
		container.offsetHeight === 0 ||
		target.offsetWidth === 0 ||
		target.offsetHeight === 0
	) {
		return null;
	}

	let x = 0;
	let y = 0;
	let current: HTMLElement | null = target;
	while (current && current !== container) {
		x += current.offsetLeft;
		y += current.offsetTop;
		current = current.offsetParent as HTMLElement | null;
	}

	let w = target.offsetWidth;
	let h = target.offsetHeight;
	if (current !== container) {
		const cRect = container.getBoundingClientRect();
		const tRect = target.getBoundingClientRect();
		if (tRect.width === 0 || tRect.height === 0) return null;
		const scaleX = cRect.width / container.offsetWidth || 1;
		const scaleY = cRect.height / container.offsetHeight || 1;
		const originX = cRect.left + container.clientLeft * scaleX;
		const originY = cRect.top + container.clientTop * scaleY;
		x = (tRect.left - originX) / scaleX;
		y = (tRect.top - originY) / scaleY;
		w = tRect.width / scaleX;
		h = tRect.height / scaleY;
	}

	if (axis === "y") {
		return { left: y, right: y + h, crossStart: x, crossSize: w };
	}
	return { left: x, right: x + w, crossStart: y, crossSize: h };
}

class SpringPillController {
	private target: HTMLElement | null = null;
	private visible = false;
	private hiddenAt = Number.NEGATIVE_INFINITY;
	private state: GlideState | null = null;
	private frame = 0;
	private lastTime = 0;

	constructor(
		private container: HTMLElement,
		private pill: HTMLElement,
		private axis: GlideAxis,
	) {}

	private paint(span: AxisSpan): void {
		const primarySize = Math.max(span.right - span.left, 0);
		if (this.axis === "y") {
			this.pill.style.translate = `${span.crossStart}px ${span.left}px`;
			this.pill.style.width = `${span.crossSize}px`;
			this.pill.style.height = `${primarySize}px`;
		} else {
			this.pill.style.translate = `${span.left}px ${span.crossStart}px`;
			this.pill.style.width = `${primarySize}px`;
			this.pill.style.height = `${span.crossSize}px`;
		}
	}

	public snap(): void {
		this.stop();
		if (!this.target) return;
		const span = measureSpan(this.target, this.container, this.axis);
		if (!span) return;
		this.state = glideAt(span);
		this.paint(span);
	}

	public stop(): void {
		if (this.frame) {
			cancelAnimationFrame(this.frame);
			this.frame = 0;
		}
		delete this.pill.dataset.gliding;
	}

	private tick = (now: number): void => {
		this.frame = 0;
		if (!this.visible && now - this.hiddenAt >= FADE_OUT_MS) {
			delete this.pill.dataset.gliding;
			return;
		}
		if (!this.target || !this.state || prefersReducedMotion()) {
			this.snap();
			return;
		}
		const span = measureSpan(this.target, this.container, this.axis);
		if (!span) {
			this.state = null;
			delete this.pill.dataset.gliding;
			return;
		}
		this.state = stepGlide(
			this.state,
			span,
			LIVELY_GLIDE_FEEL,
			now - this.lastTime,
		);
		this.lastTime = now;
		if (isGlideAtRest(this.state, span)) {
			this.snap();
			return;
		}
		const stretched = glideSpan(this.state, LIVELY_GLIDE_FEEL);
		this.paint({
			...stretched,
			crossStart: span.crossStart,
			crossSize: span.crossSize,
		});
		this.frame = requestAnimationFrame(this.tick);
	};

	public moveTo(nextTarget: HTMLElement | null, isHovering: boolean): void {
		const now = performance.now();
		const onScreen = this.visible || now - this.hiddenAt < FADE_OUT_MS;

		this.pill.dataset.hovered = isHovering ? "true" : "false";

		if (
			!nextTarget ||
			this.container.offsetWidth === 0 ||
			this.container.offsetHeight === 0
		) {
			this.visible = false;
			this.hiddenAt = now;
			this.pill.dataset.visible = "false";
			if (
				this.container.offsetWidth === 0 ||
				this.container.offsetHeight === 0
			) {
				this.target = null;
				this.stop();
			}
			return;
		}

		const span = measureSpan(nextTarget, this.container, this.axis);
		if (!span) {
			this.visible = false;
			this.target = null;
			this.hiddenAt = now;
			this.pill.dataset.visible = "false";
			this.stop();
			return;
		}

		this.target = nextTarget;
		this.visible = true;
		this.pill.dataset.visible = "true";

		if (!onScreen || !this.state || prefersReducedMotion() || document.hidden) {
			this.stop();
			this.state = glideAt(span);
			this.paint(span);
			return;
		}

		if (!this.frame) {
			this.pill.dataset.gliding = "true";
			this.lastTime = now;
			this.frame = requestAnimationFrame(this.tick);
		}
	}

	public reseatIfIdle(): void {
		if (!this.frame && this.visible) {
			this.snap();
		}
	}

	public destroy(): void {
		this.stop();
		this.target = null;
		this.state = null;
	}
}

interface DropdownPillState {
	hoveredItem: HTMLElement | null;
	focusedItem: HTMLElement | null;
	controller: SpringPillController | null;
}

let initialized = false;
let lastInteractionWasKeyboard = false;
let hoveredContainer: HTMLElement | null = null;
let focusedContainer: HTMLElement | null = null;
let topController: SpringPillController | null = null;
let resizeObserver: ResizeObserver | null = null;
let documentEventsController: AbortController | null = null;
let menuEventsController: AbortController | null = null;

const dropdownStates = new WeakMap<HTMLElement, DropdownPillState>();

function getDropdownState(content: HTMLElement): DropdownPillState {
	let state = dropdownStates.get(content);
	if (!state) {
		state = {
			hoveredItem: null,
			focusedItem: null,
			controller: null,
		};
		dropdownStates.set(content, state);
	}
	return state;
}

function getNavbarMenu(): HTMLElement | null {
	return document.querySelector<HTMLElement>("#navbar .navbar-menu");
}

function getTopTriggerFromContainer(
	container: HTMLElement | null,
): HTMLElement | null {
	if (!container?.isConnected) return null;
	return container.querySelector<HTMLElement>(":scope > :is(a, button)");
}

function getActiveTopTrigger(menu: HTMLElement): HTMLElement | null {
	return menu.querySelector<HTMLElement>(
		'.dropdown-container > :is(a, button)[data-active="true"], .dropdown-container > a[aria-current="page"]',
	);
}

function getOpenDropdownContainer(menu: HTMLElement): HTMLElement | null {
	return menu.querySelector<HTMLElement>(
		'.dropdown-container[data-open="true"]',
	);
}

function ensureTopController(
	menu: HTMLElement,
	pill: HTMLElement,
): SpringPillController {
	if (!topController) {
		topController = new SpringPillController(menu, pill, "x");
	}
	return topController;
}

function syncTopNavbarPill(): void {
	const menu = getNavbarMenu();
	const pill = document.getElementById("navbar-nav-pill");
	if (!menu || !pill) return;

	menu.dataset.navPillActive = "true";
	const controller = ensureTopController(menu, pill);

	const activeTarget = getActiveTopTrigger(menu);
	const interactiveContainer =
		hoveredContainer?.isConnected && menu.contains(hoveredContainer)
			? hoveredContainer
			: focusedContainer?.isConnected && menu.contains(focusedContainer)
				? focusedContainer
				: getOpenDropdownContainer(menu);

	const interactiveTarget = getTopTriggerFromContainer(interactiveContainer);
	const target = interactiveTarget ?? activeTarget;
	const isHovering = Boolean(interactiveTarget);

	controller.moveTo(target, isHovering);
}

function getActiveDropdownItem(content: HTMLElement): HTMLElement | null {
	return content.querySelector<HTMLElement>(
		'.dropdown-item[data-active="true"], .dropdown-item[aria-current="page"]',
	);
}

function syncDropdownPill(content: HTMLElement): void {
	const pill = content.querySelector<HTMLElement>("[data-dropdown-pill]");
	if (!pill) return;

	content.dataset.dropdownPillActive = "true";
	const state = getDropdownState(content);
	if (!state.controller) {
		state.controller = new SpringPillController(content, pill, "y");
	}

	const interactiveItem =
		state.hoveredItem?.isConnected && content.contains(state.hoveredItem)
			? state.hoveredItem
			: state.focusedItem?.isConnected && content.contains(state.focusedItem)
				? state.focusedItem
				: null;

	const target = interactiveItem ?? getActiveDropdownItem(content);
	const isHovering = Boolean(interactiveItem);

	state.controller.moveTo(target, isHovering);
}

function syncAllDropdownPills(): void {
	const contents = document.querySelectorAll<HTMLElement>(
		"#navbar .dropdown-menu .dropdown-content",
	);
	contents.forEach((content) => {
		syncDropdownPill(content);
	});
}

function bindMenuEvents(): void {
	menuEventsController?.abort();
	menuEventsController = new AbortController();
	const { signal } = menuEventsController;

	const menu = getNavbarMenu();
	if (!menu) return;

	const pill = document.getElementById("navbar-nav-pill");
	if (pill) {
		topController?.destroy();
		topController = new SpringPillController(menu, pill, "x");
	}

	const containers = menu.querySelectorAll<HTMLElement>(".dropdown-container");
	containers.forEach((container) => {
		container.addEventListener(
			"pointerenter",
			() => {
				hoveredContainer = container;
				syncTopNavbarPill();
			},
			{ signal },
		);

		container.addEventListener(
			"pointerleave",
			() => {
				if (hoveredContainer === container) {
					hoveredContainer = null;
					syncTopNavbarPill();
				}
			},
			{ signal },
		);
	});

	menu.addEventListener(
		"pointerleave",
		() => {
			hoveredContainer = null;
			syncTopNavbarPill();
		},
		{ signal },
	);

	menu.addEventListener(
		"focusin",
		(event) => {
			const target = event.target instanceof HTMLElement ? event.target : null;
			if (!target) return;
			const container = target.closest<HTMLElement>(".dropdown-container");
			if (!container) return;

			if (lastInteractionWasKeyboard || target.matches(":focus-visible")) {
				focusedContainer = container;
				syncTopNavbarPill();
			}
		},
		{ signal },
	);

	menu.addEventListener(
		"focusout",
		(event) => {
			const nextTarget =
				event.relatedTarget instanceof Node ? event.relatedTarget : null;
			if (!nextTarget || !menu.contains(nextTarget)) {
				focusedContainer = null;
				syncTopNavbarPill();
			}
		},
		{ signal },
	);

	const dropdownContents = menu.querySelectorAll<HTMLElement>(
		".dropdown-menu .dropdown-content",
	);
	dropdownContents.forEach((content) => {
		const state = getDropdownState(content);
		const dPill = content.querySelector<HTMLElement>("[data-dropdown-pill]");
		if (dPill) {
			state.controller?.destroy();
			state.controller = new SpringPillController(content, dPill, "y");
		}
		const items = content.querySelectorAll<HTMLElement>(".dropdown-item");

		items.forEach((item) => {
			item.addEventListener(
				"pointerenter",
				() => {
					state.hoveredItem = item;
					syncDropdownPill(content);
				},
				{ signal },
			);
		});

		content.addEventListener(
			"pointerleave",
			() => {
				state.hoveredItem = null;
				syncDropdownPill(content);
			},
			{ signal },
		);

		content.addEventListener(
			"focusin",
			(event) => {
				const target =
					event.target instanceof HTMLElement ? event.target : null;
				const item = target?.closest<HTMLElement>(".dropdown-item");
				if (!item) return;

				if (lastInteractionWasKeyboard || item.matches(":focus-visible")) {
					state.focusedItem = item;
					syncDropdownPill(content);
				}
			},
			{ signal },
		);

		content.addEventListener(
			"focusout",
			(event) => {
				const nextTarget =
					event.relatedTarget instanceof Node ? event.relatedTarget : null;
				if (!nextTarget || !content.contains(nextTarget)) {
					state.focusedItem = null;
					syncDropdownPill(content);
				}
			},
			{ signal },
		);
	});

	resizeObserver?.disconnect();
	if (typeof ResizeObserver !== "undefined") {
		resizeObserver = new ResizeObserver(() => {
			topController?.reseatIfIdle();
			dropdownContents.forEach((content) => {
				getDropdownState(content).controller?.reseatIfIdle();
			});
			syncTopNavbarPill();
			syncAllDropdownPills();
		});
		resizeObserver.observe(menu);
		menu
			.querySelectorAll<HTMLElement>(
				".dropdown-container > :is(a, button), .dropdown-menu .dropdown-content, .dropdown-menu .dropdown-item",
			)
			.forEach((el) => {
				resizeObserver?.observe(el);
			});
	}
}

/** 清理切页或收起菜单时残留的悬停/焦点高亮意图 */
export function clearDesktopNavbarPillIntent(): void {
	hoveredContainer = null;
	focusedContainer = null;
	const contents = document.querySelectorAll<HTMLElement>(
		"#navbar .dropdown-menu .dropdown-content",
	);
	contents.forEach((content) => {
		const state = dropdownStates.get(content);
		if (state) {
			state.hoveredItem = null;
			state.focusedItem = null;
		}
	});
	syncDesktopNavbarPills();
}

/** 同步桌面顶栏与下拉菜单的激活胶囊位置（Swup 切页、resize、字体就绪后调用） */
export function syncDesktopNavbarPills(): void {
	syncTopNavbarPill();
	syncAllDropdownPills();
}

/** 初始化桌面顶栏滑动胶囊与下拉菜单纵向滑动高亮（幂等） */
export function initDesktopNavbarPills(): void {
	if (typeof window === "undefined" || typeof document === "undefined") return;

	if (!initialized) {
		initialized = true;
		documentEventsController?.abort();
		documentEventsController = new AbortController();
		const { signal } = documentEventsController;

		document.addEventListener(
			"pointerdown",
			() => {
				lastInteractionWasKeyboard = false;
			},
			{ capture: true, passive: true, signal },
		);

		document.addEventListener(
			"keydown",
			(event) => {
				if (
					event.key === "Tab" ||
					event.key === "ArrowDown" ||
					event.key === "ArrowUp" ||
					event.key === "ArrowLeft" ||
					event.key === "ArrowRight" ||
					event.key === "Enter" ||
					event.key === " " ||
					event.key === "Escape"
				) {
					lastInteractionWasKeyboard = true;
				}
			},
			{ capture: true, signal },
		);

		window.addEventListener("resize", syncDesktopNavbarPills, {
			passive: true,
			signal,
		});

		document.addEventListener(
			"visibilitychange",
			() => {
				if (!document.hidden) {
					topController?.reseatIfIdle();
					syncDesktopNavbarPills();
				}
			},
			{ signal },
		);

		document.fonts?.ready?.then(() => {
			syncDesktopNavbarPills();
		});
	}

	bindMenuEvents();
	syncDesktopNavbarPills();
}
