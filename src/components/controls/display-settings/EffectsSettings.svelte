<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
</script>

{#if settings.isSakuraSwitchable}
<div class="">
	<div class="section-title">
		{i18n(I18nKey.effectsSettings)}
		<button aria-label="Reset to Default" class="btn-regular rounded-md active:scale-90"
				class:opacity-0={settings.sakuraEnabled === settings.defaultSakuraEnabled} class:pointer-events-none={settings.sakuraEnabled === settings.defaultSakuraEnabled}
				disabled={settings.sakuraEnabled === settings.defaultSakuraEnabled} aria-hidden={settings.sakuraEnabled === settings.defaultSakuraEnabled ? "true" : undefined}
				onclick={settings.resetSakura}>
			<div class="text-(--btn-content)">
				<Icon icon="fa7-solid:arrow-rotate-left" class="text-[0.75rem]"></Icon>
			</div>
		</button>
	</div>
	<button
		type="button"
		role="switch"
		aria-checked={settings.sakuraEnabled}
		class="w-full btn-regular rounded-md py-2 px-3 flex items-center gap-3 text-left active:scale-95 transition-all relative overflow-hidden"
		class:bg-(--btn-regular-bg-hover)={settings.sakuraEnabled}
		onclick={settings.toggleSakuraEnabled}
	>
		<Icon icon="mdi:flower-poppy" class="text-[1.25rem] shrink-0"></Icon>
		<span class="text-sm flex-1">{i18n(I18nKey.sakuraEffect)}</span>
		<div class="w-10 h-5 rounded-full transition-all duration-200 relative"
			 class:bg-(--primary)={settings.sakuraEnabled}
			 class:bg-(--btn-regular-bg-active)={!settings.sakuraEnabled}>
			<div class="absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all duration-200"
				 class:left-0.5={!settings.sakuraEnabled}
				 class:left-5={settings.sakuraEnabled}></div>
		</div>
	</button>
</div>
{/if}
