<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
</script>

<!-- Card Settings Section -->
{#if settings.isCardBorderSwitchable || settings.isCardFollowThemeSwitchable}
<div>
	<div class="section-title">
		{i18n(I18nKey.cardSettings)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.cardSettingsIsDefault} class:pointer-events-none={settings.cardSettingsIsDefault}
				disabled={settings.cardSettingsIsDefault} aria-hidden={settings.cardSettingsIsDefault ? "true" : undefined} onclick={settings.resetCardSettings}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<div class="space-y-1">
		{#if settings.isCardBorderSwitchable}
		<button
			type="button"
			role="switch"
			aria-checked={settings.cardBorderEnabled}
			class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.cardBorderEnabled}
			onclick={settings.toggleCardBorderEnabled}
		>
			<Icon icon="material-symbols:border-outer-rounded" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-sm flex-1">{i18n(I18nKey.cardBorder)}</span>
			<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
				 class:bg-(--primary)={settings.cardBorderEnabled}
				 class:bg-(--btn-regular-bg-active)={!settings.cardBorderEnabled}>
				<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
					 class:left-0.5={!settings.cardBorderEnabled}
					 class:left-5={settings.cardBorderEnabled}></div>
			</div>
		</button>
		{/if}
		{#if settings.isCardFollowThemeSwitchable}
		<button
			type="button"
			role="switch"
			aria-checked={settings.cardFollowThemeEnabled}
			class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
			class:bg-(--btn-regular-bg-hover)={settings.cardFollowThemeEnabled}
			onclick={settings.toggleCardFollowThemeEnabled}
		>
			<Icon icon="material-symbols:palette" class="text-[1.25rem] shrink-0"></Icon>
			<span class="text-sm flex-1">{i18n(I18nKey.cardFollowTheme)}</span>
			<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
				 class:bg-(--primary)={settings.cardFollowThemeEnabled}
				 class:bg-(--btn-regular-bg-active)={!settings.cardFollowThemeEnabled}>
				<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
					 class:left-0.5={!settings.cardFollowThemeEnabled}
					 class:left-5={settings.cardFollowThemeEnabled}></div>
			</div>
		</button>
		{/if}
	</div>
</div>
{/if}
