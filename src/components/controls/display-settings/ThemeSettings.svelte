<script lang="ts">
import { WALLPAPER_NONE } from "@constants/constants";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
</script>

<!-- Theme Color Section -->
{#if settings.showThemeColor}
<div class="">
	<div class="section-title">
		{i18n(I18nKey.themeColor)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.hue === settings.defaultHue} class:pointer-events-none={settings.hue === settings.defaultHue}
				disabled={settings.hue === settings.defaultHue} aria-hidden={settings.hue === settings.defaultHue ? "true" : undefined} onclick={settings.resetHue}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
		<div id="hueValue" class="transition bg-(--btn-regular-bg) rounded-md flex justify-center
		font-bold items-center text-(--btn-content)">
			{settings.hue}
		</div>
	</div>
	<div class="hue-slider-shell w-full h-6 px-1 bg-[oklch(0.80_0.10_0)] dark:bg-[oklch(0.70_0.10_0)] rounded-md select-none">
		<input aria-label={i18n(I18nKey.themeColor)} type="range" min="0" max="360" bind:value={settings.hue}
			   oninput={settings.handleManualHueInput}
			   class="slider" id="colorSlider" step="5" style="width: 100%">
	</div>
</div>
{/if}

<!-- Wallpaper Auto Accent Hue Section -->
{#if settings.showWallpaperAutoHue && settings.wallpaperMode !== WALLPAPER_NONE}
<button
	type="button"
	role="switch"
	aria-checked={settings.autoWallpaperHue}
	class:mt-3={settings.showThemeColor}
	class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
	class:bg-(--btn-regular-bg-hover)={settings.autoWallpaperHue}
	onclick={() => settings.handleAutoWallpaperHueToggle(!settings.autoWallpaperHue)}
>
	<Icon icon="material-symbols:auto-awesome" class="text-[1.25rem] shrink-0"></Icon>
	<span class="text-sm flex-1 truncate">{i18n(I18nKey.wallpaperAutoHue)}</span>
	<div class="w-10 h-5 rounded-full transition-all duration-200 relative shrink-0"
		 class:bg-(--primary)={settings.autoWallpaperHue}
		 class:bg-(--btn-regular-bg-active)={!settings.autoWallpaperHue}>
		<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
			 class:left-0.5={!settings.autoWallpaperHue}
			 class:left-5={settings.autoWallpaperHue}></div>
	</div>
</button>
{/if}
