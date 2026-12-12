/**
 * 统一 Swup / Astro 页面生命周期与页面状态契约。
 *
 * 收口全站散落的 astro:page-load / swup:* 监听，提供幂等注册（按 key 去重）
 * 与统一清理钩子，避免 Swup 切页重跑脚本时产生事件泄漏。
 */

export type PageKind = "home" | "post" | "default";

export interface PageState {
	pathname: string;
	pageKind: PageKind;
	postCategory: string;
	bannerDim: string;
}

export interface SwupVisitLike {
	to?: {
		url?: string;
		document?: Document;
	};
}

const pageLoadHandlers = new Map<string, () => void>();
const beforeSwapHandlers = new Map<string, () => void>();
const visitStartHandlers = new Map<string, (visit?: SwupVisitLike) => void>();
const contentReplaceHandlers = new Map<string, () => void>();
const pageFeatures = new Map<
	string,
	{ mount: () => void; unmount: () => void }
>();

let lifecycleBound = false;
let swupHooksBound = false;
let swupEnableListenerBound = false;
let spoilerBound = false;

function bindSwupHooksIfReady(): void {
	if (swupHooksBound || typeof window === "undefined" || !window.swup?.hooks) {
		return;
	}
	swupHooksBound = true;

	window.swup.hooks.on("visit:start", (visit?: SwupVisitLike) => {
		for (const handler of visitStartHandlers.values()) {
			try {
				handler(visit);
			} catch (err) {
				console.error("[page-lifecycle] onVisitStart handler failed:", err);
			}
		}
	});

	window.swup.hooks.on("content:replace", () => {
		for (const handler of contentReplaceHandlers.values()) {
			try {
				handler();
			} catch (err) {
				console.error("[page-lifecycle] onContentReplace handler failed:", err);
			}
		}
	});
}

function ensureSwupHooksBound(): void {
	if (swupHooksBound || typeof document === "undefined") return;
	if (typeof window !== "undefined" && window.swup?.hooks) {
		bindSwupHooksIfReady();
		return;
	}
	if (!swupEnableListenerBound) {
		swupEnableListenerBound = true;
		document.addEventListener("swup:enable", bindSwupHooksIfReady, {
			once: true,
		});
	}
}

function ensureLifecycleBound(): void {
	if (lifecycleBound || typeof document === "undefined") return;
	lifecycleBound = true;

	const mountFeatures = () => {
		for (const feature of pageFeatures.values()) feature.mount();
	};
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", mountFeatures, {
			once: true,
		});
	}
	document.addEventListener("astro:page-load", () => {
		mountFeatures();
		for (const handler of pageLoadHandlers.values()) {
			try {
				handler();
			} catch (err) {
				console.error("[page-lifecycle] onPageLoad handler failed:", err);
			}
		}
	});

	document.addEventListener("astro:before-swap", () => {
		for (const feature of pageFeatures.values()) feature.unmount();
		for (const handler of beforeSwapHandlers.values()) {
			try {
				handler();
			} catch (err) {
				console.error("[page-lifecycle] onBeforeSwap handler failed:", err);
			}
		}
	});
}

/** 读取 #swup-container 上的统一页面级状态契约 */
export function getPageState(): PageState {
	const container =
		typeof document !== "undefined"
			? document.getElementById("swup-container")
			: null;
	const rawKind = container?.getAttribute("data-page-kind");
	const pageKind: PageKind =
		rawKind === "home" || rawKind === "post" ? rawKind : "default";

	return {
		pathname: typeof window !== "undefined" ? window.location.pathname : "/",
		pageKind,
		postCategory: container?.getAttribute("data-current-post-category") ?? "",
		bannerDim: container?.getAttribute("data-banner-dim") ?? "",
	};
}

/** 按 key 幂等注册页面就绪回调（覆盖重复注册，无泄漏） */
export function onPageLoad(
	key: string,
	handler: () => void,
	options?: { runImmediately?: boolean },
): void {
	ensureLifecycleBound();
	pageLoadHandlers.set(key, handler);
	if (options?.runImmediately) {
		handler();
	}
}

export function registerPageFeature(
	key: string,
	setup: () => (() => void) | undefined,
): () => void {
	ensureLifecycleBound();
	pageFeatures.get(key)?.unmount();
	let mounted = false;
	let cleanup: ReturnType<typeof setup>;
	const feature = {
		mount() {
			if (mounted) return;
			try {
				cleanup = setup();
				mounted = true;
			} catch (cause) {
				console.error("[page-lifecycle] setup failed", key, cause);
			}
		},
		unmount() {
			mounted = false;
			try {
				cleanup?.();
			} catch (cause) {
				console.error("[page-lifecycle] cleanup failed", key, cause);
			} finally {
				cleanup = undefined;
			}
		},
	};
	pageFeatures.set(key, feature);
	if (document.readyState !== "loading") feature.mount();
	return () => {
		if (pageFeatures.get(key) !== feature) return;
		pageFeatures.delete(key);
		feature.unmount();
	};
}

/** 按 key 幂等注册 Swup 换页前清理回调 */
export function onBeforeSwap(key: string, handler: () => void): void {
	ensureLifecycleBound();
	beforeSwapHandlers.set(key, handler);
}

/** 按 key 幂等注册 Swup 导航开始回调（自动处理 swup:enable 延迟就绪） */
export function onVisitStart(
	key: string,
	handler: (visit?: SwupVisitLike) => void,
): void {
	ensureSwupHooksBound();
	visitStartHandlers.set(key, handler);
}

/** 按 key 幂等注册 Swup 内容替换完成回调（自动处理 swup:enable 延迟就绪） */
export function onContentReplace(key: string, handler: () => void): void {
	ensureSwupHooksBound();
	contentReplaceHandlers.set(key, handler);
}

/** 全局委托处理 Markdown 防剧透文本（:spoiler[内容]）的点击/轻触/键盘显露 */
export function initMarkdownSpoilers(): void {
	if (spoilerBound || typeof document === "undefined") return;
	spoilerBound = true;

	const toggleSpoiler = (el: HTMLElement) => {
		const revealed = el.classList.toggle("is-revealed");
		el.setAttribute("aria-pressed", String(revealed));
	};

	document.addEventListener("click", (e) => {
		const target = e.target as Element | null;
		const spoiler = target?.closest<HTMLElement>(".md-spoiler");
		if (!spoiler) return;
		// 若已显露且点击了内部链接，放行链接跳转
		if (spoiler.classList.contains("is-revealed") && target?.closest("a")) {
			return;
		}
		if (target?.closest("a")) {
			e.preventDefault();
		}
		toggleSpoiler(spoiler);
	});

	document.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" && e.key !== " ") return;
		const target = e.target as HTMLElement | null;
		if (!target?.classList?.contains("md-spoiler")) return;
		e.preventDefault();
		toggleSpoiler(target);
	});
}
