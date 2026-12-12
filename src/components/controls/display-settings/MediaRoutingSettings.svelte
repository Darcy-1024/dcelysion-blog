<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@/components/common/Icon.svelte";
import type { DisplaySettings } from "./display-settings.svelte";

let { settings }: { settings: DisplaySettings } = $props();
</script>

<div class="media-routing mt-3 border-t border-black/5 dark:border-white/10 pt-2 text-xs">
	<button
		type="button"
		class="w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-neutral-500 dark:text-neutral-400 hover:bg-(--btn-plain-bg-hover) hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors focus-ring"
		aria-expanded={settings.routeExpanded}
		aria-controls="media-routing-panel"
		onclick={() => {
			settings.routeExpanded = !settings.routeExpanded;
		}}
	>
		<span>{i18n(I18nKey.mediaRouteToggle)}</span>
		<span class="inline-flex items-center gap-1.5 text-[0.7rem] font-medium text-neutral-600 dark:text-neutral-300">
			<span>{settings.routeSource === "tencent" ? i18n(I18nKey.mediaSourceTencent) : i18n(I18nKey.mediaSourceR2)}</span>
			<Icon icon="fa7-solid:chevron-right" class="text-[0.65rem] opacity-70 transition-transform duration-200 {settings.routeExpanded ? 'rotate-90' : ''}" />
		</span>
	</button>
	{#if settings.routeExpanded}
	<div id="media-routing-panel" class="pt-2">
		<div class="flex flex-wrap items-center gap-2">
			<div role="group" aria-label={i18n(I18nKey.mediaManualRoute)} class="flex flex-1 gap-1 rounded-xl bg-(--btn-plain-bg-hover) p-1">
				<button type="button" class="media-source btn-plain flex-1 rounded-lg px-2.5 py-1.5 focus-ring" disabled={settings.routePending} aria-pressed={settings.routeSource === "r2"} onclick={() => settings.chooseMediaSource("r2")}>{i18n(I18nKey.mediaSourceR2)}</button>
				<button type="button" class="media-source btn-plain flex-1 rounded-lg px-2.5 py-1.5 focus-ring" disabled={settings.routePending} aria-pressed={settings.routeSource === "tencent"} onclick={() => settings.chooseMediaSource("tencent")}>{i18n(I18nKey.mediaSourceTencent)}</button>
			</div>
			<button type="button" class="btn-plain gap-1.5 rounded-lg px-2 py-1.5 focus-ring" disabled={settings.routePending} onclick={settings.rerouteMedia}>
				<span class:animate-spin={settings.routePending} class="flex motion-reduce:animate-none" aria-hidden="true"><Icon icon="fa7-solid:arrow-rotate-left" class="text-xs" /></span>
				{i18n(I18nKey.mediaReroute)}
			</button>
		</div>
		<p class="mt-1.5 px-1 text-[0.7rem] text-black/50 dark:text-white/50 leading-relaxed">{i18n(I18nKey.mediaRouteFuture)}</p>
		<div role="status" class="text-black/60 dark:text-white/60 leading-relaxed">
			{#if settings.routePending}<span class="sr-only">{i18n(I18nKey.mediaRoutePending)}</span>{/if}
			{#if settings.routeUnavailable}<p class="mt-1.5 px-1">{i18n(I18nKey.mediaTencentUnavailable)}</p>{/if}
			{#if !settings.routeStorage}<p class="mt-1.5 px-1">{i18n(I18nKey.mediaStorageLimited)}</p>{/if}
		</div>
	</div>
	{/if}
</div>

<style>
	.media-source[aria-pressed="true"] {
		background-color: var(--card-bg);
		color: var(--primary);
		box-shadow: inset 0 0 0 1px var(--primary);
		font-weight: 600;
	}

	.media-routing button:disabled {
		cursor: wait;
		opacity: 0.6;
	}
</style>
