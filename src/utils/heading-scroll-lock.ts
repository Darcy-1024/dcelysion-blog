/**
 * 目录跳转平滑滚动锁定工具（参考 cosZone/astro-koharu src/lib/heading-scroll-lock.ts）。
 *
 * 点击目录条目或进度轨章节标记触发平滑滚动时，临时将激活标题锁定为目标 ID，
 * 避免长跨度平滑滚动经过中间章节时造成高亮连跳与标题闪烁；
 * 滚动结束（scrollend）、用户主动滚轮/触摸介入、Swup 切页或超时后自动解锁并通知重算。
 */

import { onBeforeSwap } from "@/utils/page-lifecycle";

let lockedId: string | null = null;
let lockTimer: ReturnType<typeof setTimeout> | null = null;
let lockAbortController: AbortController | null = null;
let swapBound = false;
const releaseListeners = new Set<() => void>();

function notifyRelease(): void {
	for (const listener of releaseListeners) {
		try {
			listener();
		} catch {
			// ignore
		}
	}
}

export function clearHeadingScrollLock(notify = false): void {
	const hadLock = lockedId !== null;
	if (lockTimer !== null) {
		clearTimeout(lockTimer);
		lockTimer = null;
	}
	if (lockAbortController) {
		lockAbortController.abort();
		lockAbortController = null;
	}
	lockedId = null;
	if (notify && hadLock) {
		notifyRelease();
	}
}

export function lockHeadingTo(id: string): void {
	if (typeof window === "undefined" || !id) return;

	if (!swapBound && typeof document !== "undefined") {
		swapBound = true;
		onBeforeSwap("heading-scroll-lock", () => {
			clearHeadingScrollLock(false);
		});
	}

	clearHeadingScrollLock(false);
	lockedId = id;

	const controller = new AbortController();
	lockAbortController = controller;
	const { signal } = controller;

	const release = () => clearHeadingScrollLock(true);

	if ("onscrollend" in window) {
		window.addEventListener("scrollend", release, { once: true, signal });
		lockTimer = setTimeout(release, 1400);
	} else {
		lockTimer = setTimeout(release, 800);
	}

	window.addEventListener("wheel", release, {
		once: true,
		passive: true,
		signal,
	});
	window.addEventListener("touchstart", release, {
		once: true,
		passive: true,
		signal,
	});
}

export function getLockedHeadingId(): string | null {
	return lockedId;
}

export function onHeadingScrollLockRelease(listener: () => void): () => void {
	releaseListeners.add(listener);
	return () => {
		releaseListeners.delete(listener);
	};
}
