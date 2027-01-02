<script lang="ts">
import { onMount } from "svelte";
import TabNav from "@/components/common/TabNav.svelte";
import type { NsfwMode } from "@/types/nsfw";
import type { VndbUlistEntry } from "@/types/vndb";
import { getVndbItemsForTab, type VndbTab } from "@/utils/vndb-utils";
import VndbSection from "./VndbSection.svelte";

interface Props {
	tabs: VndbTab[];
	initialActiveTab: string;
	vndbData: { all: VndbUlistEntry[] };
	vnBaseUrl: string;
	nsfw: NsfwMode;
}

const { tabs, initialActiveTab, vndbData, vnBaseUrl, nsfw }: Props = $props();
let activeTab = $state("");
let currentTab = $derived(activeTab || initialActiveTab);

function handleTabChange(tabId: string) {
	activeTab = tabId;
}

onMount(() => {
	const hash = window.location.hash.slice(1);
	if (hash) {
		try {
			const decoded = decodeURIComponent(hash);
			if (tabs.some((tab) => tab.id === decoded)) activeTab = decoded;
		} catch {
			// Ignore malformed URL fragments.
		}
	}
});
</script>

{#if tabs.length > 0}
  <TabNav {tabs} activeTab={currentTab} onTabChange={handleTabChange} />

  {#each tabs as tab (tab.id)}
    <VndbSection
      sectionId={tab.id}
      items={getVndbItemsForTab(vndbData.all, tab.id)}
      isActive={tab.id === currentTab}
      itemsPerPage={24}
      {vnBaseUrl}
	  {nsfw}
    />
  {/each}
{/if}
