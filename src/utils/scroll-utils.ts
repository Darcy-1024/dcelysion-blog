import { navbarMode } from "@/config";
import {
	BANNER_HEIGHT_HOME,
	BANNER_HEIGHT_NON_HOME,
} from "@/constants/constants";
import { isBannerMode, isFullscreenMode } from "@/utils/banner-utils";
import { updateSidebarStickySpacing } from "@/utils/grid-layout-utils";

const navbar = document.getElementById("navbar-wrapper");
const touchPrimaryInput = window.matchMedia("(pointer: coarse)");

// 动态导航栏：记录上一次滚动位置，用于判断滚动方向（下滑隐藏 / 上滑显示）
let lastScrollTop = 0;
let lastPostContainer: HTMLElement | null | undefined;
let lastNavbarMode: string | undefined;

/** 优化的滚动处理函数（从 Layout.astro 迁出；visit:end 切页后也会调用） */
export function scrollFunction(): void {
	if (document.documentElement.classList.contains("is-page-transitioning")) {
		return;
	}

	const scrollTop = document.documentElement.scrollTop;
	const navbarElement = document.getElementById("navbar");
	const postContainer = document.getElementById("post-container");
	// 仅在非触屏主输入的普通文章页自动启用动态导航。
	const effectiveNavbarMode =
		navbarMode === "fixed" &&
		postContainer &&
		!touchPrimaryInput.matches &&
		!document.body.classList.contains("immersive-reading")
			? "dynamic"
			: navbarMode;
	document.body.classList.toggle(
		"sticky-navbar",
		effectiveNavbarMode === "fixed",
	);
	document.body.classList.toggle(
		"dynamic-navbar",
		effectiveNavbarMode === "dynamic",
	);
	// Swup 替换文章 DOM、返回列表或切换阅读模式时，重新记录滚动起点。
	if (
		postContainer !== lastPostContainer ||
		effectiveNavbarMode !== lastNavbarMode
	) {
		lastScrollTop = scrollTop;
		navbar?.classList.remove("navbar-hidden");
		document.body.classList.remove("dynamic-navbar-hidden");
		lastPostContainer = postContainer;
		lastNavbarMode = effectiveNavbarMode;
	}

	// 根据滚动位置动态更新侧边栏 sticky 间距
	updateSidebarStickySpacing();

	if (effectiveNavbarMode === "fixed" && navbar) {
		navbar.classList.remove("navbar-hidden");
	} else if (effectiveNavbarMode === "dynamic" && navbar) {
		// 动态：下滑隐藏 / 轻微上滑立即显示 / 滚回顶部(<80px)常显
		const delta = scrollTop - lastScrollTop;
		lastScrollTop = scrollTop;
		const isHome = document.body.classList.contains("is-home");
		// 壁纸/hero 边界：banner 首页 65vh、非首页 45vh；fullscreen 仅首页整屏（100lvh），非首页无 hero 为 0。
		// 越过该边界才启用「下滑隐藏 / 上滑显示」。overHero 不 gate isHome，故非首页 banner 也会跨壁纸保持
		const heroBoundary = isFullscreenMode()
			? isHome
				? window.innerHeight
				: 0
			: isBannerMode()
				? window.innerHeight *
					((isHome ? BANNER_HEIGHT_HOME : BANNER_HEIGHT_NON_HOME) / 100)
				: 0;
		const overHero = scrollTop < heroBoundary;
		if (overHero || delta < 0 || scrollTop <= 80) {
			navbar.classList.remove("navbar-hidden");
		} else if (delta > 0 && scrollTop > 150) {
			navbar.classList.add("navbar-hidden");
		}
		document.body.classList.toggle(
			"dynamic-navbar-hidden",
			navbar.classList.contains("navbar-hidden"),
		);
	} else if (navbar && (isBannerMode() || isFullscreenMode())) {
		// static + banner / fullscreen：跨壁纸保持，滚到内容区才释放
		const isHome = document.body.classList.contains("is-home");
		// fullscreen 首页内容在 100lvh（视图顶）；banner 按横幅高度阈值
		const threshold = isFullscreenMode()
			? window.innerHeight - 88
			: window.innerHeight *
					((isHome ? BANNER_HEIGHT_HOME : BANNER_HEIGHT_NON_HOME) / 100) -
				88;

		if (scrollTop >= threshold) {
			navbar.classList.add("navbar-hidden");
		} else {
			navbar.classList.remove("navbar-hidden");
		}
	}

	if (navbarElement) {
		if (scrollTop > 8) {
			navbarElement.classList.add("navbar-sticky-shadow");
		} else {
			navbarElement.classList.remove("navbar-sticky-shadow");
		}
	}
}

let scrollFrame: number | null = null;

function scheduleScrollUpdate(): void {
	if (scrollFrame !== null) return;
	scrollFrame = requestAnimationFrame(() => {
		scrollFrame = null;
		scrollFunction();
	});
}

/** 注册滚动、输入方式及阅读模式监听，并初始化滚动状态。 */
export function initScroll(): void {
	document.addEventListener("immersiveReadingChange", scheduleScrollUpdate);
	touchPrimaryInput.addEventListener("change", scheduleScrollUpdate);
	window.addEventListener("scroll", scheduleScrollUpdate, { passive: true });
	window.addEventListener("resize", scheduleScrollUpdate, { passive: true });
	scrollFunction();
}
