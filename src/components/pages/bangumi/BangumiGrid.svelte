<script lang="ts">
import { onMount } from "svelte";
import TabNav from "@/components/common/TabNav.svelte";
import type { UserSubjectCollection } from "@/types/bangumi";
import type { NsfwMode } from "@/types/nsfw";
import BangumiSection from "./BangumiSection.svelte";

interface Props {
	tabs: Array<{ id: string; name: string; count: number }>;
	initialActiveTab: string;
	bangumiData: Partial<Record<string, UserSubjectCollection[]>>;
	subjectBaseUrl: string;
	nsfw: NsfwMode;
}

const { tabs, initialActiveTab, bangumiData, subjectBaseUrl, nsfw }: Props =
	$props();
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
    <BangumiSection
      sectionId={tab.id}
      items={bangumiData[tab.id] || []}
      isActive={tab.id === currentTab}
      itemsPerPage={24}
      {subjectBaseUrl}
      {nsfw}
    />
  {/each}
{/if}
