import {
	clearHeadingScrollLock,
	getLockedHeadingId,
	lockHeadingTo,
	onHeadingScrollLockRelease,
} from "@/utils/heading-scroll-lock";
import {
	computeReadingPosition,
	computeTocItems,
	type HeadingOffset,
	TOC_SCROLL_OFFSET,
} from "@/utils/toc-shared";
import { isArticleDetailPage } from "@/utils/url-utils";

const TRACK_MARGIN = 4;
const MIN_THUMB_HEIGHT = 40;
const MIN_EDGE_THUMB_HEIGHT = 12;
const EDGE_ZONE_MAX_PX = 160;
const EDGE_ZONE_RATIO = 0.14;
const AUTO_HIDE_DELAY = 1500;
const MARKER_DRAG_THRESHOLD = 4;

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function smoothstep(t: number): number {
	const x = clamp(t, 0, 1);
	return x * x * (3 - 2 * x);
}

function getHeadingText(heading: HTMLElement): string {
	const clone = heading.cloneNode(true) as HTMLElement;
	clone.querySelectorAll("script, style, .anchor-icon").forEach((element) => {
		element.remove();
	});
	return clone.textContent?.replace(/#+\s*$/, "").trim() || heading.id;
}

export function mountScrollRail(): (() => void) | undefined {
	const root = document.getElementById("scroll-rail");
	const track = document.getElementById("scroll-track");
	const progressBar = document.getElementById("scroll-progress");
	const thumb = document.getElementById("scroll-thumb");
	const markerContainer = document.getElementById("scroll-markers");
	if (!root || !track || !progressBar || !thumb || !markerContainer) return;

	const controller = new AbortController();
	const { signal } = controller;
	const desktop = window.matchMedia("(min-width: 1024px)");
	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
	let content: HTMLElement | null = null;
	let markers: {
		button: HTMLButtonElement;
		heading: HTMLElement;
		y: number;
	}[] = [];
	let offsets: HeadingOffset[] = [];
	let metricsDirty = true;
	let layoutKey = "";
	let maxScroll = 0;
	let animationFrame: number | null = null;
	let hideTimeout: number | null = null;
	let pointerInside = false;
	let dragPointerId: number | null = null;
	let dragGrabOffset = 0;
	let pendingMarkerDrag: {
		pointerId: number;
		startX: number;
		startY: number;
		grabOffset: number;
	} | null = null;
	let suppressMarkerClick = false;
	let currentThumbTop = TRACK_MARGIN;
	let currentThumbHeight = MIN_THUMB_HEIGHT;
	let currentThumbTravel = 0;

	const scheduleGeometry = () => {
		if (animationFrame !== null) return;
		animationFrame = requestAnimationFrame(updateGeometry);
	};

	const invalidateGeometry = () => {
		metricsDirty = true;
		scheduleGeometry();
	};

	const contentObserver = new ResizeObserver(invalidateGeometry);
	const headingObserver = new MutationObserver(invalidateGeometry);

	const rebuildMarkers = (): void => {
		contentObserver.disconnect();
		headingObserver.disconnect();
		content = null;
		markers = [];
		offsets = [];
		layoutKey = "";
		track.tabIndex = desktop.matches ? 0 : -1;
		if (desktop.matches && isArticleDetailPage(window.location.pathname)) {
			content =
				document.querySelector<HTMLElement>(".custom-md") ??
				document.querySelector<HTMLElement>(".prose") ??
				document.querySelector<HTMLElement>(".markdown-content");
		}
		markerContainer.replaceChildren();
		if (content) {
			const fragment = document.createDocumentFragment();
			const headings = Array.from(
				content.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
			);
			const items = computeTocItems(
				headings.map((heading) => ({
					depth: Number.parseInt(heading.tagName.charAt(1), 10),
					slug: heading.id,
					text: getHeadingText(heading),
				})),
				{ maxLevel: 3 },
			);

			for (const item of items) {
				const heading = document.getElementById(item.headingId);
				if (!heading) continue;
				const button = document.createElement("button");
				button.type = "button";
				button.className = "scroll-marker";
				button.dataset.headingId = item.headingId;
				button.dataset.depthLevel = String(item.depthLevel);
				button.setAttribute("aria-label", item.text);

				const tooltip = document.createElement("span");
				tooltip.className = "scroll-marker-label";
				tooltip.setAttribute("aria-hidden", "true");
				tooltip.textContent = item.text;
				button.append(tooltip);
				fragment.append(button);
				markers.push({ button, heading, y: 0 });
			}
			contentObserver.observe(content);
			markerContainer.append(fragment);
			headingObserver.observe(content, {
				attributes: true,
				subtree: true,
				attributeFilter: ["class", "style", "hidden", "open"],
			});
		}
		invalidateGeometry();
	};

	const updateGeometry = (): void => {
		animationFrame = null;
		const viewportHeight = window.innerHeight;
		const scrollHeight = Math.max(
			document.documentElement.scrollHeight,
			document.body.scrollHeight,
		);
		const trackHeight = Math.max(0, viewportHeight - TRACK_MARGIN * 2);
		maxScroll = Math.max(0, scrollHeight - viewportHeight);
		const thumbHeight = Math.min(
			trackHeight,
			Math.max(
				MIN_THUMB_HEIGHT,
				(scrollHeight > 0 ? viewportHeight / scrollHeight : 1) * trackHeight,
			),
		);
		const thumbTravel = Math.max(0, trackHeight - thumbHeight);
		const progress =
			maxScroll > 0 ? clamp(window.scrollY / maxScroll, 0, 1) : 0;
		const thumbTop = TRACK_MARGIN + progress * thumbTravel;
		currentThumbTop = thumbTop;
		currentThumbHeight = thumbHeight;
		currentThumbTravel = thumbTravel;
		const edgeZone = Math.min(EDGE_ZONE_MAX_PX, maxScroll * EDGE_ZONE_RATIO);
		const expanded =
			dragPointerId !== null || root.matches(":hover, :focus-within");
		const edgeFactor =
			!expanded && !reducedMotion.matches && edgeZone > 0
				? Math.min(
						smoothstep(window.scrollY / edgeZone),
						smoothstep((maxScroll - window.scrollY) / edgeZone),
					)
				: 1;
		const minEdgeHeight = Math.min(thumbHeight, MIN_EDGE_THUMB_HEIGHT);
		const displayThumbHeight =
			minEdgeHeight + (thumbHeight - minEdgeHeight) * edgeFactor;
		const displayThumbTop =
			thumbTop + (thumbHeight - displayThumbHeight) * progress;
		const visualThumbTop = expanded ? thumbTop : displayThumbTop;
		const visualThumbHeight = expanded ? thumbHeight : displayThumbHeight;

		root.classList.toggle("is-scrollable", maxScroll > 0);
		const progressScale =
			progress > 0 && viewportHeight > 0
				? clamp((visualThumbTop + visualThumbHeight / 2) / viewportHeight, 0, 1)
				: 0;
		progressBar.style.transform = `scaleY(${progressScale})`;
		thumb.style.setProperty("--scroll-thumb-top", `${thumbTop}px`);
		thumb.style.setProperty("--scroll-thumb-height", `${thumbHeight}px`);
		thumb.style.setProperty(
			"--scroll-thumb-display-top",
			`${displayThumbTop}px`,
		);
		thumb.style.setProperty(
			"--scroll-thumb-display-height",
			`${displayThumbHeight}px`,
		);
		thumb.style.setProperty("--scroll-edge-opacity", edgeFactor.toFixed(4));
		const percent = Math.round(progress * 100);
		track.setAttribute("aria-valuenow", String(percent));
		track.setAttribute("aria-valuetext", `${percent}%`);

		if (!desktop.matches || !content || markers.length === 0) return;

		const contentRect = content.getBoundingClientRect();
		const contentTop = contentRect.top + window.scrollY;
		const nextLayoutKey = `${viewportHeight}:${scrollHeight}:${contentTop}`;
		if (metricsDirty || layoutKey !== nextLayoutKey) {
			layoutKey = nextLayoutKey;
			metricsDirty = false;
			offsets = [];
			markers.forEach((marker, index) => {
				const { heading, button } = marker;
				const visible =
					heading.isConnected && heading.getClientRects().length > 0;
				button.hidden = !visible;
				if (!visible) return;
				const headingTop = heading.getBoundingClientRect().top + window.scrollY;
				offsets.push({
					index,
					headingId: heading.id,
					topOffset: headingTop - contentTop,
				});
				const targetScroll = clamp(
					headingTop - TOC_SCROLL_OFFSET,
					0,
					maxScroll,
				);
				const rawMarkerY =
					maxScroll > 0
						? TRACK_MARGIN +
							(targetScroll / maxScroll) * thumbTravel +
							thumbHeight / 2
						: viewportHeight / 2;
				marker.y = clamp(
					rawMarkerY,
					TRACK_MARGIN,
					Math.max(TRACK_MARGIN, viewportHeight - TRACK_MARGIN),
				);
				button.style.setProperty("--scroll-marker-y", `${marker.y}px`);
			});
		}

		const { activeIndex } = computeReadingPosition(offsets, {
			scrollY: window.scrollY,
			viewportHeight,
			maxScroll,
			contentTop,
			contentHeight: contentRect.height,
			scrollOffset: TOC_SCROLL_OFFSET,
			lockedId: getLockedHeadingId(),
		});
		const visualThumbBottom = visualThumbTop + visualThumbHeight;
		markers.forEach(({ button, y }, index) => {
			const active = offsets.length > 0 && index === activeIndex;
			button.classList.toggle("is-active", active);
			if (active) button.setAttribute("aria-current", "location");
			else button.removeAttribute("aria-current");
			button.classList.toggle(
				"is-on-thumb",
				y >= visualThumbTop && y <= visualThumbBottom,
			);
		});
	};

	const clearHideTimeout = (): void => {
		if (hideTimeout === null) return;
		clearTimeout(hideTimeout);
		hideTimeout = null;
	};

	const queueHide = (): void => {
		clearHideTimeout();
		if (pointerInside || dragPointerId !== null) return;
		hideTimeout = window.setTimeout(() => {
			root.classList.remove("is-visible");
			hideTimeout = null;
		}, AUTO_HIDE_DELAY);
	};

	const showTemporarily = (): void => {
		root.classList.add("is-visible");
		queueHide();
	};

	const scrollTo = (top: number, smooth = false): void => {
		window.scrollTo({
			top: clamp(top, 0, maxScroll),
			behavior: smooth && !reducedMotion.matches ? "smooth" : "instant",
		});
	};

	const computeGrabOffset = (clientY: number): number => {
		if (
			clientY >= currentThumbTop &&
			clientY <= currentThumbTop + currentThumbHeight
		) {
			return clientY - (currentThumbTop + currentThumbHeight / 2);
		}
		return 0;
	};

	const scrollToPointer = (clientY: number, grabOffset = 0): void => {
		if (currentThumbTravel <= 0 || maxScroll <= 0) {
			scrollTo(0);
			return;
		}
		const targetCenterY = clientY - grabOffset;
		const progress = clamp(
			(targetCenterY - TRACK_MARGIN - currentThumbHeight / 2) /
				currentThumbTravel,
			0,
			1,
		);
		scrollTo(progress * maxScroll);
	};

	const startDrag = (
		pointerId: number,
		clientY: number,
		grabOffset: number,
		jumpImmediately: boolean,
	): void => {
		clearHeadingScrollLock(true);
		dragPointerId = pointerId;
		dragGrabOffset = grabOffset;
		root.classList.add("is-dragging");
		try {
			track.setPointerCapture(pointerId);
		} catch {
			// Pointer may not be capturable on track when promoted from a marker; window listeners still handle it.
		}
		showTemporarily();
		if (jumpImmediately) scrollToPointer(clientY, grabOffset);
		scheduleGeometry();
	};

	const endDrag = (): void => {
		const pointerId = dragPointerId;
		dragPointerId = null;
		dragGrabOffset = 0;
		pendingMarkerDrag = null;
		root.classList.remove("is-dragging");
		if (pointerId !== null && track.hasPointerCapture(pointerId)) {
			track.releasePointerCapture(pointerId);
		}
	};

	const pageObserver = new ResizeObserver(invalidateGeometry);
	const unsubscribeLock = onHeadingScrollLockRelease(scheduleGeometry);

	const cleanup = () => {
		controller.abort();
		unsubscribeLock();
		pageObserver.disconnect();
		contentObserver.disconnect();
		headingObserver.disconnect();
		endDrag();
		clearHideTimeout();
		if (animationFrame !== null) cancelAnimationFrame(animationFrame);
		root.classList.remove("is-visible", "is-dragging", "is-scrollable");
		markerContainer.replaceChildren();
		progressBar.style.transform = "scaleY(0)";
		root.hidden = true;
		document.documentElement.classList.remove("scroll-rail-active");
	};

	try {
		window.addEventListener(
			"scroll",
			() => {
				showTemporarily();
				scheduleGeometry();
			},
			{ passive: true, signal },
		);
		window.addEventListener("resize", invalidateGeometry, {
			passive: true,
			signal,
		});
		desktop.addEventListener(
			"change",
			() => {
				endDrag();
				pointerInside = false;
				queueHide();
				if (!desktop.matches && root.contains(document.activeElement)) {
					(document.activeElement as HTMLElement).blur();
				}
				rebuildMarkers();
			},
			{ signal },
		);
		reducedMotion.addEventListener("change", scheduleGeometry, { signal });
		document.addEventListener("immersiveReadingChange", invalidateGeometry, {
			signal,
		});
		document.addEventListener("password:decrypted", rebuildMarkers, { signal });
		root.addEventListener(
			"pointerenter",
			() => {
				pointerInside = true;
				showTemporarily();
				scheduleGeometry();
			},
			{ signal },
		);
		root.addEventListener(
			"pointerleave",
			() => {
				pointerInside = false;
				queueHide();
				scheduleGeometry();
			},
			{ signal },
		);
		root.addEventListener("focusin", scheduleGeometry, { signal });
		root.addEventListener("focusout", scheduleGeometry, { signal });
		track.addEventListener(
			"pointerdown",
			(event) => {
				if (!desktop.matches || event.button !== 0 || dragPointerId !== null)
					return;
				event.preventDefault();
				const grabOffset = computeGrabOffset(event.clientY);
				const onThumb =
					event.clientY >= currentThumbTop &&
					event.clientY <= currentThumbTop + currentThumbHeight;
				startDrag(event.pointerId, event.clientY, grabOffset, !onThumb);
			},
			{ signal },
		);
		markerContainer.addEventListener(
			"pointerdown",
			(event) => {
				if (!desktop.matches || event.button !== 0 || dragPointerId !== null)
					return;
				const button = (event.target as Element | null)?.closest(
					".scroll-marker",
				);
				if (!button) return;
				pendingMarkerDrag = {
					pointerId: event.pointerId,
					startX: event.clientX,
					startY: event.clientY,
					grabOffset: computeGrabOffset(event.clientY),
				};
				showTemporarily();
			},
			{ signal },
		);
		window.addEventListener(
			"pointermove",
			(event) => {
				if (
					pendingMarkerDrag &&
					event.pointerId === pendingMarkerDrag.pointerId
				) {
					const moved = Math.hypot(
						event.clientX - pendingMarkerDrag.startX,
						event.clientY - pendingMarkerDrag.startY,
					);
					if (moved >= MARKER_DRAG_THRESHOLD) {
						const { pointerId, grabOffset } = pendingMarkerDrag;
						pendingMarkerDrag = null;
						suppressMarkerClick = true;
						startDrag(pointerId, event.clientY, grabOffset, true);
					}
					return;
				}
				if (event.pointerId === dragPointerId) {
					scrollToPointer(event.clientY, dragGrabOffset);
				}
			},
			{ signal },
		);
		const handleDragEnd = (event: PointerEvent) => {
			if (
				pendingMarkerDrag &&
				event.pointerId === pendingMarkerDrag.pointerId
			) {
				pendingMarkerDrag = null;
			}
			if (event.pointerId !== dragPointerId) return;
			endDrag();
			queueHide();
			scheduleGeometry();
			if (suppressMarkerClick) {
				window.setTimeout(() => {
					suppressMarkerClick = false;
				}, 0);
			}
		};
		window.addEventListener("pointerup", handleDragEnd, { signal });
		window.addEventListener("pointercancel", handleDragEnd, { signal });
		track.addEventListener("lostpointercapture", handleDragEnd, { signal });
		track.addEventListener(
			"keydown",
			(event) => {
				let target: number;
				switch (event.key) {
					case "ArrowUp":
						target = window.scrollY - 48;
						break;
					case "ArrowDown":
						target = window.scrollY + 48;
						break;
					case "PageUp":
						target = window.scrollY - window.innerHeight * 0.8;
						break;
					case "PageDown":
						target = window.scrollY + window.innerHeight * 0.8;
						break;
					case "Home":
						target = 0;
						break;
					case "End":
						target = maxScroll;
						break;
					default:
						return;
				}
				event.preventDefault();
				clearHeadingScrollLock(true);
				showTemporarily();
				scrollTo(target, true);
			},
			{ signal },
		);
		markerContainer.addEventListener(
			"click",
			(event) => {
				if (suppressMarkerClick) {
					suppressMarkerClick = false;
					event.preventDefault();
					return;
				}
				const button = (event.target as Element | null)?.closest(
					".scroll-marker",
				);
				const marker = markers.find((item) => item.button === button);
				if (!marker) return;
				const targetTop = clamp(
					marker.heading.getBoundingClientRect().top +
						window.scrollY -
						TOC_SCROLL_OFFSET,
					0,
					maxScroll,
				);
				if (
					!reducedMotion.matches &&
					Math.abs(targetTop - window.scrollY) >= 2
				) {
					lockHeadingTo(marker.heading.id);
				}
				scrollTo(targetTop, true);
				scheduleGeometry();
			},
			{ signal },
		);

		pageObserver.observe(document.documentElement);
		pageObserver.observe(document.body);
		const contentPanel = document.getElementById("content-panel");
		if (contentPanel) pageObserver.observe(contentPanel);
		document.fonts?.ready.then(() => {
			if (!signal.aborted) invalidateGeometry();
		});
		rebuildMarkers();
		if (animationFrame !== null) cancelAnimationFrame(animationFrame);
		updateGeometry();
		root.hidden = false;
		document.documentElement.classList.add("scroll-rail-active");
		showTemporarily();
		invalidateGeometry();
		return cleanup;
	} catch (error) {
		cleanup();
		throw error;
	}
}
