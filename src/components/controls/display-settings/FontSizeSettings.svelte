<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import {
	MAX_READING_FONT_PERCENT,
	MIN_READING_FONT_PERCENT,
	STEP_READING_FONT_PERCENT,
} from "@/utils/font-size-preference";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();

const presets: { value: number; label: string }[] = [
	{ value: 90, label: i18n(I18nKey.fontSizeSmall) },
	{ value: 100, label: i18n(I18nKey.fontSizeNormal) },
	{ value: 110, label: i18n(I18nKey.fontSizeLarge) },
	{ value: 120, label: i18n(I18nKey.fontSizeXLarge) },
];
</script>

<!-- Reading Font Size Settings Section -->
{#if settings.isFontSizeSwitchable}
<div>
	<div class="section-title">
		{i18n(I18nKey.fontSizeSettings)}
		<button
			type="button"
			aria-label={i18n(I18nKey.fontSizeReset)}
			class="btn-regular rounded-md active:scale-90"
			class:opacity-0={settings.fontSizeIsDefault}
			class:pointer-events-none={settings.fontSizeIsDefault}
			disabled={settings.fontSizeIsDefault}
			aria-hidden={settings.fontSizeIsDefault ? "true" : undefined}
			onclick={settings.resetReadingFontPercent}
		>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]" />
			</div>
		</button>
		<div class="ml-auto px-2 h-6 transition bg-(--btn-regular-bg) rounded-md flex justify-center font-bold items-center text-xs text-(--btn-content) tabular-nums">
			{settings.readingFontPercent}%
		</div>
	</div>

	<!-- 快速档位预设 -->
	<div class="flex gap-1.5">
		{#each presets as preset (preset.value)}
			<button
				type="button"
				class="flex-1 btn-regular rounded-md py-1.5 px-1.5 text-xs font-medium active:scale-95 transition-all motion-reduce:transition-none motion-reduce:active:scale-100"
				class:opacity-80={settings.readingFontPercent !== preset.value}
				class:bg-(--btn-regular-bg-hover)={settings.readingFontPercent === preset.value}
				class:text-(--primary)={settings.readingFontPercent === preset.value}
				class:font-semibold={settings.readingFontPercent === preset.value}
				class:ring-1={settings.readingFontPercent === preset.value}
				class:ring-(--primary)={settings.readingFontPercent === preset.value}
				aria-pressed={settings.readingFontPercent === preset.value}
				onclick={() => settings.setReadingFontPercent(preset.value)}
			>
				<span class="truncate">{preset.label}</span>
			</button>
		{/each}
	</div>

	<!-- 精细调节滑块 + 步进按钮 -->
	<div class="mt-2.5 flex items-center gap-2">
		<button
			type="button"
			aria-label={i18n(I18nKey.fontSizeDecrease)}
			disabled={settings.readingFontPercent <= MIN_READING_FONT_PERCENT}
			class="btn-regular rounded-md w-7 h-7 text-xs font-semibold shrink-0 active:scale-90 disabled:opacity-40 disabled:pointer-events-none transition"
			onclick={settings.decreaseReadingFontPercent}
		>
			A-
		</button>
		<input
			type="range"
			aria-label={i18n(I18nKey.fontSizeSettings)}
			min={MIN_READING_FONT_PERCENT}
			max={MAX_READING_FONT_PERCENT}
			step={STEP_READING_FONT_PERCENT}
			value={settings.readingFontPercent}
			oninput={(event) =>
				settings.setReadingFontPercent(
					Number((event.currentTarget as HTMLInputElement).value),
				)}
			class="overlay-slider flex-1 min-w-0 cursor-pointer"
		/>
		<button
			type="button"
			aria-label={i18n(I18nKey.fontSizeIncrease)}
			disabled={settings.readingFontPercent >= MAX_READING_FONT_PERCENT}
			class="btn-regular rounded-md w-7 h-7 text-xs font-semibold shrink-0 active:scale-90 disabled:opacity-40 disabled:pointer-events-none transition"
			onclick={settings.increaseReadingFontPercent}
		>
			A+
		</button>
	</div>
</div>
{/if}
