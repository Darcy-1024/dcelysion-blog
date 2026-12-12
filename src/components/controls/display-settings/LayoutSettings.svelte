<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
</script>

<!-- Layout Switch Section -->
{#if settings.allowLayoutSwitch}
<div class="">
	<div class="section-title">
		{i18n(I18nKey.postListLayout)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.currentLayout === settings.effectiveDefaultLayout} class:pointer-events-none={settings.currentLayout === settings.effectiveDefaultLayout}
				disabled={settings.currentLayout === settings.effectiveDefaultLayout} aria-hidden={settings.currentLayout === settings.effectiveDefaultLayout ? "true" : undefined} onclick={settings.resetLayout}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<div class="flex gap-2">
		<button
			aria-label={i18n(I18nKey.postListLayoutList)}
			class="flex-1 btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:opacity-60={settings.currentLayout !== 'list'}
			class:bg-(--btn-regular-bg-hover)={settings.currentLayout === 'list'}
			disabled={settings.isSwitching}
			onclick={() => settings.switchLayout("list")}
			title={i18n(I18nKey.postListLayoutList)}
		>
			<svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
				<path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z"/>
			</svg>
			<span class="text-xs font-medium">{i18n(I18nKey.postListLayoutList)}</span>
		</button>
		<button
			aria-label={i18n(I18nKey.postListLayoutGrid)}
			class="flex-1 btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden"
			class:opacity-60={settings.currentLayout !== 'grid'}
			class:bg-(--btn-regular-bg-hover)={settings.currentLayout === 'grid'}
			disabled={settings.isSwitching}
			onclick={() => settings.switchLayout("grid")}
			title={i18n(I18nKey.postListLayoutGrid)}
		>
			<svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
				<path d="M3 3h7v7H3V3zm0 11h7v7H3v-7zm11-11h7v7h-7V3zm0 11h7v7h-7v-7z"/>
			</svg>
			<span class="text-xs font-medium">{i18n(I18nKey.postListLayoutGrid)}</span>
		</button>
	</div>
</div>
{/if}
