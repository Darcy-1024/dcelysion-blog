<script lang="ts">
import Icon from "@/components/common/Icon.svelte";
import CardSettings from "./display-settings/CardSettings.svelte";
import { DisplaySettings } from "./display-settings/display-settings.svelte";
import EffectsSettings from "./display-settings/EffectsSettings.svelte";
import FontSizeSettings from "./display-settings/FontSizeSettings.svelte";
import LayoutSettings from "./display-settings/LayoutSettings.svelte";
import MediaRoutingSettings from "./display-settings/MediaRoutingSettings.svelte";
import ThemeSettings from "./display-settings/ThemeSettings.svelte";
import WallpaperSettings from "./display-settings/WallpaperSettings.svelte";

const settings = new DisplaySettings();
</script>

{#if settings.hasAnyContent}
<div id="display-setting" class="float-panel float-panel-closed absolute w-80 max-w-[calc(100vw-2rem)] right-4 px-3 pt-0 pb-3 max-h-[80vh] overflow-y-auto custom-scrollbar" data-floating-panel data-floating-panel-trigger="display-settings-switch" inert aria-hidden="true">
	<!-- Tab Bar -->
	{#if settings.showTabBar}
	<div class="flex gap-1 border-b border-black/5 dark:border-white/10 pt-3 pb-1 mb-3">
		{#each settings.visibleTabs as tab (tab.key)}
			<button
				class="focus-ring-inset flex-1 flex flex-col items-center justify-center gap-1.5 py-2 px-2 text-xs font-medium transition-[color,background-color,transform] duration-150 ease-(--ease-snappy) active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100 rounded-lg min-w-0
					{settings.activeTab === tab.key
						? 'bg-(--btn-plain-bg-hover) text-(--primary)'
						: 'text-gray-500 dark:text-gray-400 hover:bg-(--btn-plain-bg-hover) hover:text-gray-700 dark:hover:text-gray-300'}"
				onclick={() => settings.activeTab = tab.key}
			>
				<Icon icon={tab.icon} class="text-[1.5rem] shrink-0"></Icon>
				<span class="truncate">{tab.label}</span>
			</button>
		{/each}
	</div>
	{/if}

	{#if settings.activeTab === "appearance"}
		<ThemeSettings {settings} />
		<LayoutSettings {settings} />
		<CardSettings {settings} />
		<FontSizeSettings {settings} />
	{/if}

	{#if settings.activeTab === "wallpaper"}
		<WallpaperSettings {settings} />
	{/if}

	{#if settings.activeTab === "effects"}
		<EffectsSettings {settings} />
	{/if}

	<MediaRoutingSettings {settings} />
</div>
{/if}
