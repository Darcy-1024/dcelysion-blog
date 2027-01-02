<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import { onMount } from "svelte";
import DropdownItem from "@/components/common/DropdownItem.svelte";
import Icon from "@/components/common/Icon.svelte";
import { DARK_MODE, LIGHT_MODE, SYSTEM_MODE } from "@/constants/constants";
import type { LIGHT_DARK_MODE } from "@/types/config.ts";
import { onContentReplace } from "@/utils/page-lifecycle";
import {
	applyThemeToDocument,
	getStoredTheme,
	setTheme,
} from "@/utils/setting-utils";

let mode: LIGHT_DARK_MODE = $state(LIGHT_MODE);
let displayedMode: LIGHT_DARK_MODE = $state(LIGHT_MODE); // 显示的实际主题（在system模式下会随系统变化）

function resolveSwitchOrigin(
	event?: MouseEvent,
): { x: number; y: number } | undefined {
	const switchBtn = document.getElementById("scheme-switch");
	if (switchBtn) {
		const rect = switchBtn.getBoundingClientRect();
		if (rect.width > 0 && rect.height > 0) {
			return {
				x: rect.left + rect.width / 2,
				y: rect.top + rect.height / 2,
			};
		}
	}
	if (event && (event.clientX !== 0 || event.clientY !== 0)) {
		return { x: event.clientX, y: event.clientY };
	}
	return undefined;
}

function switchScheme(newMode: LIGHT_DARK_MODE, event?: MouseEvent) {
	mode = newMode;
	setTheme(newMode, resolveSwitchOrigin(event));
	updateDisplayedMode();
}

// 更新显示的主题（用于显示当前实际主题）
function updateDisplayedMode() {
	if (mode === SYSTEM_MODE) {
		// 如果是system模式，显示实际的系统主题
		const isSystemDark = window.matchMedia(
			"(prefers-color-scheme: dark)",
		).matches;
		displayedMode = isSystemDark ? DARK_MODE : LIGHT_MODE;
	} else {
		displayedMode = mode;
	}
}

// 使用onMount确保在组件挂载后正确初始化
onMount(() => {
	// 立即获取并设置正确的主题
	const storedTheme = getStoredTheme();
	mode = storedTheme;
	updateDisplayedMode();

	// 确保DOM状态与存储的主题一致（只对非system模式检查）
	if (storedTheme !== SYSTEM_MODE) {
		const currentTheme = document.documentElement.classList.contains("dark")
			? DARK_MODE
			: LIGHT_MODE;
		if (storedTheme !== currentTheme) {
			applyThemeToDocument(storedTheme);
		}
	}

	const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
	const handleSystemChange = () => {
		if (mode === SYSTEM_MODE) {
			updateDisplayedMode();
		}
	};
	mediaQuery.addEventListener("change", handleSystemChange);

	// 添加Swup监听（通过 page-lifecycle 幂等去重）
	onContentReplace("light-dark-switch", () => {
		const newTheme = getStoredTheme();
		mode = newTheme;
		updateDisplayedMode();
	});

	// 监听主题变化事件
	const handleThemeChange = () => {
		// 只有当mode不是system模式时才更新mode
		// system模式下，mode应该保持为SYSTEM_MODE，displayedMode会自动更新
		if (mode !== SYSTEM_MODE) {
			const newTheme = getStoredTheme();
			mode = newTheme;
			updateDisplayedMode();
		} else {
			// system模式下只需要更新displayedMode
			updateDisplayedMode();
		}
	};

	window.addEventListener("theme-change", handleThemeChange);

	// 清理函数
	return () => {
		mediaQuery.removeEventListener("change", handleSystemChange);
		window.removeEventListener("theme-change", handleThemeChange);
	};
});
</script>

<div class="z-50">
	<button aria-label="Light/Dark Mode" aria-haspopup="menu" aria-controls="theme-mode-panel" aria-expanded="false" class="relative btn-plain scale-animation rounded-lg h-11 w-11 active:scale-[0.94] motion-reduce:active:scale-100" id="scheme-switch">
        <div class="absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-200 ease-(--ease-spring) motion-reduce:transition-none" class:opacity-0={displayedMode !== LIGHT_MODE} class:scale-75={displayedMode !== LIGHT_MODE} class:-rotate-45={displayedMode !== LIGHT_MODE}>
            <Icon icon="material-symbols:wb-sunny-outline-rounded" class="text-[1.25rem]"></Icon>
        </div>
        <div class="absolute inset-0 flex items-center justify-center transition-[opacity,transform] duration-200 ease-(--ease-spring) motion-reduce:transition-none" class:opacity-0={displayedMode !== DARK_MODE} class:scale-75={displayedMode !== DARK_MODE} class:rotate-45={displayedMode !== DARK_MODE}>
            <Icon icon="material-symbols:dark-mode-outline-rounded" class="text-[1.25rem]"></Icon>
        </div>
    </button>
    <div id="theme-mode-panel" class="float-panel float-panel-closed absolute top-21 right-4 p-2 z-50" role="menu" aria-labelledby="scheme-switch" data-floating-panel data-floating-panel-trigger="scheme-switch" inert aria-hidden="true">
        <DropdownItem
            role="menuitem"
            isActive={mode === LIGHT_MODE}
            isLast={false}
            onclick={(event) => switchScheme(LIGHT_MODE, event)}
        >
            <Icon icon="material-symbols:wb-sunny-outline-rounded" class="text-[1.25rem] mr-3"></Icon>
            {i18n(I18nKey.lightMode)}
        </DropdownItem>
        <DropdownItem
            role="menuitem"
            isActive={mode === DARK_MODE}
            isLast={false}
            onclick={(event) => switchScheme(DARK_MODE, event)}
        >
            <Icon icon="material-symbols:dark-mode-outline-rounded" class="text-[1.25rem] mr-3"></Icon>
            {i18n(I18nKey.darkMode)}
        </DropdownItem>
        <DropdownItem
            role="menuitem"
            isActive={mode === SYSTEM_MODE}
            isLast={true}
            onclick={(event) => switchScheme(SYSTEM_MODE, event)}
        >
            <Icon icon="material-symbols:brightness-auto-outline-rounded" class="text-[1.25rem] mr-3"></Icon>
            {i18n(I18nKey.systemMode)}
        </DropdownItem>
    </div>
</div>
