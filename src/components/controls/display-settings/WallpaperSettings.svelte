<script lang="ts">
import {
	WALLPAPER_BANNER,
	WALLPAPER_FULLSCREEN,
	WALLPAPER_NONE,
	WALLPAPER_OVERLAY,
} from "@constants/constants";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
</script>

<!-- Wallpaper Mode Section -->
{#if settings.isWallpaperSwitchable}
<div>
	<div class="section-title">
		{i18n(I18nKey.wallpaperMode)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.wallpaperMode === settings.defaultWallpaperMode} class:pointer-events-none={settings.wallpaperMode === settings.defaultWallpaperMode}
				disabled={settings.wallpaperMode === settings.defaultWallpaperMode} aria-hidden={settings.wallpaperMode === settings.defaultWallpaperMode ? "true" : undefined} onclick={settings.resetWallpaperMode}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<div class="grid grid-cols-2 gap-2">
		<button
			type="button"
			aria-pressed={settings.wallpaperMode === WALLPAPER_BANNER}
			class="btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.wallpaperMode === WALLPAPER_BANNER}
			class:ring-1={settings.wallpaperMode === WALLPAPER_BANNER}
			class:ring-(--primary)={settings.wallpaperMode === WALLPAPER_BANNER}
			onclick={() => settings.switchWallpaperMode(WALLPAPER_BANNER)}
		>
			<Icon icon="material-symbols:image-outline" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-xs font-medium">{i18n(I18nKey.wallpaperBannerMode)}</span>
		</button>
		<button
			type="button"
			aria-pressed={settings.wallpaperMode === WALLPAPER_FULLSCREEN}
			class="btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.wallpaperMode === WALLPAPER_FULLSCREEN}
			class:ring-1={settings.wallpaperMode === WALLPAPER_FULLSCREEN}
			class:ring-(--primary)={settings.wallpaperMode === WALLPAPER_FULLSCREEN}
			onclick={() => settings.switchWallpaperMode(WALLPAPER_FULLSCREEN)}
		>
			<Icon icon="material-symbols:wallpaper" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-xs font-medium">{i18n(I18nKey.wallpaperFullscreenMode)}</span>
		</button>
		<button
			type="button"
			aria-pressed={settings.wallpaperMode === WALLPAPER_OVERLAY}
			class="btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.wallpaperMode === WALLPAPER_OVERLAY}
			class:ring-1={settings.wallpaperMode === WALLPAPER_OVERLAY}
			class:ring-(--primary)={settings.wallpaperMode === WALLPAPER_OVERLAY}
			onclick={() => settings.switchWallpaperMode(WALLPAPER_OVERLAY)}
		>
			<Icon icon="material-symbols:full-coverage-outline-rounded" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-xs font-medium">{i18n(I18nKey.wallpaperOverlayMode)}</span>
		</button>
		<button
			type="button"
			aria-pressed={settings.wallpaperMode === WALLPAPER_NONE}
			class="btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.wallpaperMode === WALLPAPER_NONE}
			class:ring-1={settings.wallpaperMode === WALLPAPER_NONE}
			class:ring-(--primary)={settings.wallpaperMode === WALLPAPER_NONE}
			onclick={() => settings.switchWallpaperMode(WALLPAPER_NONE)}
		>
			<Icon icon="material-symbols:hide-image-outline" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-xs font-medium">{i18n(I18nKey.wallpaperNoneMode)}</span>
		</button>
	</div>
</div>
{/if}

<!-- Fullscreen Layout Section -->
{#if settings.isFullscreenLayoutSwitchable}
<div>
	<div class="section-title">
		{i18n(I18nKey.fullscreenLayout)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.fullscreenLayout === settings.defaultFullscreenLayout} class:pointer-events-none={settings.fullscreenLayout === settings.defaultFullscreenLayout}
				disabled={settings.fullscreenLayout === settings.defaultFullscreenLayout} aria-hidden={settings.fullscreenLayout === settings.defaultFullscreenLayout ? "true" : undefined} onclick={settings.resetFullscreenLayout}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<div class="grid grid-cols-2 gap-2">
		<button
			type="button"
			aria-pressed={settings.fullscreenLayout === "classic"}
			class="btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.fullscreenLayout === "classic"}
			class:ring-1={settings.fullscreenLayout === "classic"}
			class:ring-(--primary)={settings.fullscreenLayout === "classic"}
			onclick={() => settings.switchFullscreenLayout("classic")}
		>
			<Icon icon="material-symbols:view-day-outline" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-xs font-medium">{i18n(I18nKey.fullscreenClassicLayout)}</span>
		</button>
		<button
			type="button"
			aria-pressed={settings.fullscreenLayout === "hero"}
			class="btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.fullscreenLayout === "hero"}
			class:ring-1={settings.fullscreenLayout === "hero"}
			class:ring-(--primary)={settings.fullscreenLayout === "hero"}
			onclick={() => settings.switchFullscreenLayout("hero")}
		>
			<Icon icon="material-symbols:desktop-landscape-outline-rounded" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-xs font-medium">{i18n(I18nKey.fullscreenHeroLayout)}</span>
		</button>
	</div>
</div>
{/if}

<!-- Overlay Settings Section（全屏壁纸模式也复用 overlay 的透明/模糊/卡片透明度设置） -->
{#if (settings.wallpaperMode === WALLPAPER_OVERLAY || (settings.wallpaperMode === WALLPAPER_FULLSCREEN && settings.fullscreenLayout === "hero")) && settings.hasOverlaySettings && settings.hasVisibleOverlaySlider}
<div class="">
	<div class="section-title">
		{i18n(I18nKey.overlaySettings)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.overlaySettingsIsDefault} class:pointer-events-none={settings.overlaySettingsIsDefault}
				disabled={settings.overlaySettingsIsDefault} aria-hidden={settings.overlaySettingsIsDefault ? "true" : undefined} onclick={settings.resetOverlaySettings}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<div class="space-y-2">
		{#each settings.overlaySliderItems as item (item.key)}
			{#if item.enabled}
				<div class="rounded-md bg-(--btn-regular-bg) p-2">
					<div class="flex items-center justify-between mb-1">
						<span class="text-xs font-medium text-(--btn-content) opacity-80">{item.label}</span>
						<span class="text-xs text-(--btn-content)">{item.displayValue}</span>
					</div>
					<input
						aria-label={item.ariaLabel}
						type="range"
						min={item.min}
						max={item.max}
						step={item.step}
						value={item.value}
						oninput={(e) => item.onValueChange(Number((e.currentTarget as HTMLInputElement).value))}
						class="slider w-full overlay-slider"
					/>
				</div>
			{/if}
		{/each}
	</div>
</div>
{/if}

<!-- Banner Settings Section -->
{#if (settings.wallpaperMode === WALLPAPER_BANNER || settings.wallpaperMode === WALLPAPER_FULLSCREEN) && settings.hasBannerSettings}
<div class="">
	<div class="section-title">
		{i18n(I18nKey.wallpaperSettings)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.bannerSettingsIsDefault} class:pointer-events-none={settings.bannerSettingsIsDefault}
				disabled={settings.bannerSettingsIsDefault} aria-hidden={settings.bannerSettingsIsDefault ? "true" : undefined} onclick={settings.resetBannerSettings}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<div class="space-y-1">
		<!-- Banner Title Switch -->
		{#if settings.isBannerTitleSwitchable}
		<button
			type="button"
			role="switch"
			aria-checked={settings.bannerTitleEnabled}
			class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.bannerTitleEnabled}
			onclick={settings.toggleBannerTitleEnabled}
		>
			<Icon icon="material-symbols:titlecase-rounded" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-sm flex-1">{i18n(I18nKey.wallpaperTitle)}</span>
			<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
				 class:bg-(--primary)={settings.bannerTitleEnabled}
				 class:bg-(--btn-regular-bg-active)={!settings.bannerTitleEnabled}>
				<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
					 class:left-0.5={!settings.bannerTitleEnabled}
					 class:left-5={settings.bannerTitleEnabled}></div>
			</div>
		</button>
		{/if}
		<!-- Banner Carousel Switch -->
		{#if settings.isBannerCarouselSwitchable}
		<button
			type="button"
			role="switch"
			aria-checked={settings.bannerCarouselEnabled}
			class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.bannerCarouselEnabled}
			onclick={settings.toggleBannerCarouselEnabled}
		>
			<Icon icon="material-symbols:view-carousel-outline" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-sm flex-1">{i18n(I18nKey.wallpaperCarousel)}</span>
			<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
				 class:bg-(--primary)={settings.bannerCarouselEnabled}
				 class:bg-(--btn-regular-bg-active)={!settings.bannerCarouselEnabled}>
				<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
					 class:left-0.5={!settings.bannerCarouselEnabled}
					 class:left-5={settings.bannerCarouselEnabled}></div>
			</div>
		</button>
		{/if}
		<!-- Waves Animation Switch（横幅模式和 classic 全屏模式） -->
		{#if settings.isWavesSwitchable && (settings.wallpaperMode === WALLPAPER_BANNER || (settings.wallpaperMode === WALLPAPER_FULLSCREEN && settings.fullscreenLayout === "classic"))}
		<button
			type="button"
			role="switch"
			aria-checked={settings.wavesEnabled}
			class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.wavesEnabled}
			onclick={settings.toggleWavesEnabled}
		>
			<Icon icon="material-symbols:airwave-rounded" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-sm flex-1">{i18n(I18nKey.wavesAnimation)}</span>
			<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
				 class:bg-(--primary)={settings.wavesEnabled}
				 class:bg-(--btn-regular-bg-active)={!settings.wavesEnabled}>
				<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
					 class:left-0.5={!settings.wavesEnabled}
					 class:left-5={settings.wavesEnabled}></div>
			</div>
		</button>
		{/if}
		<!-- Gradient Transition Switch（横幅模式和 classic 全屏模式） -->
		{#if settings.isGradientSwitchable && (settings.wallpaperMode === WALLPAPER_BANNER || (settings.wallpaperMode === WALLPAPER_FULLSCREEN && settings.fullscreenLayout === "classic"))}
		<button
			type="button"
			role="switch"
			aria-checked={settings.gradientEnabled}
			class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.gradientEnabled}
			onclick={settings.toggleGradientEnabled}
		>
			<Icon icon="material-symbols:gradient" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-sm flex-1">{i18n(I18nKey.gradientTransition)}</span>
			<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
				 class:bg-(--primary)={settings.gradientEnabled}
				 class:bg-(--btn-regular-bg-active)={!settings.gradientEnabled}>
				<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
					 class:left-0.5={!settings.gradientEnabled}
					 class:left-5={settings.gradientEnabled}></div>
			</div>
		</button>
		{/if}
	</div>
</div>
{/if}
