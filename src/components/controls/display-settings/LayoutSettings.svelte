<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import { POST_LIST_MIN_WIDTH } from "@/utils/post-list-layout";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
const isChinese =
	typeof document !== "undefined" &&
	/^zh(?:-|$)/i.test(document.documentElement.lang);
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
			type="button"
			aria-label={i18n(I18nKey.postListLayoutList)}
			aria-pressed={settings.currentLayout === 'list'}
			class="flex-1 btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden disabled:opacity-50"
			class:bg-(--btn-regular-bg-hover)={settings.currentLayout === 'list'}
			class:ring-1={settings.currentLayout === 'list'}
			class:ring-(--primary)={settings.currentLayout === 'list'}
			disabled={settings.isSwitching || settings.isListForcedGrid}
			aria-disabled={settings.isListForcedGrid ? "true" : undefined}
			aria-describedby={settings.isListForcedGrid ? "post-list-layout-width-hint" : undefined}
			onclick={() => settings.switchLayout("list")}
			title={i18n(I18nKey.postListLayoutList)}
		>
			<svg class="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
				<path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z"/>
			</svg>
			<span class="text-xs font-medium">{i18n(I18nKey.postListLayoutList)}</span>
		</button>
		<button
			type="button"
			aria-label={i18n(I18nKey.postListLayoutGrid)}
			aria-pressed={settings.currentLayout === 'grid'}
			class="flex-1 btn-regular rounded-md py-2 px-3 flex items-center justify-center gap-2 active:scale-95 transition-all relative overflow-hidden disabled:opacity-50"
			class:bg-(--btn-regular-bg-hover)={settings.currentLayout === 'grid'}
			class:ring-1={settings.currentLayout === 'grid'}
			class:ring-(--primary)={settings.currentLayout === 'grid'}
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
	{#if settings.isListForcedGrid}
		<p id="post-list-layout-width-hint" class="mt-2 text-xs text-50">
			{isChinese
				? `视口窄于 ${POST_LIST_MIN_WIDTH}px 时仅支持网格。加宽视口后会恢复已保存的列表偏好。`
				: `Only grid view is available below ${POST_LIST_MIN_WIDTH}px. Widen the viewport to restore your saved list preference.`}
		</p>
	{/if}
</div>
{/if}
