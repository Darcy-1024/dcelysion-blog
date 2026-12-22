<script lang="ts" generics="T">
import { connectionMessage } from "./i18n.js";
import { onDestroy } from "svelte";
import { beginNavigationProgress } from "./workspace-state";

export let loader: () => Promise<T>;
export let variant: "list" | "cards" | "studio" | "settings" | "analytics" | "history" | "generic" = "generic";
let finish = () => {};
function load() {
	finish();
	const done = beginNavigationProgress();
	finish = done;
	return Promise.resolve().then(loader).finally(done);
}
let pending = load();
onDestroy(() => finish());
</script>

{#await pending}
 <div class={"card skeleton "+variant} role="status" aria-label="正在加载">
  <div class="skeleton-title"></div>
  {#each Array(variant === "list" || variant === "history" ? 5 : 3) as _}
   <div class="skeleton-row"><span></span><span></span></div>
  {/each}
 </div>
{:then value}
 <slot {value} />
{:catch}
 <div class="feedback error" role="alert"><p>{connectionMessage()}</p><button onclick={() => pending = load()}>重试</button></div>
{/await}
