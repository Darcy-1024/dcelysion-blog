<script lang="ts">
import { WALLPAPER_NONE } from "@constants/constants";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import ToggleSwitch from "@/components/ui/ToggleSwitch.svelte";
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
<div class:mt-3={settings.showThemeColor} class="flex items-center justify-between gap-3 py-1.5 px-2.5 rounded-lg bg-(--surface-container) border border-(--outline-variant)">
	<div class="flex items-center gap-2 min-w-0">
		<Icon icon="material-symbols:auto-awesome" class="text-base text-(--primary) shrink-0"></Icon>
		<span class="text-xs font-medium text-(--on-surface) truncate">{i18n(I18nKey.wallpaperAutoHue)}</span>
	</div>
	<ToggleSwitch
		checked={settings.autoWallpaperHue}
		ariaLabel={i18n(I18nKey.wallpaperAutoHue)}
		onchange={settings.handleAutoWallpaperHueToggle}
	/>
</div>
{/if}
