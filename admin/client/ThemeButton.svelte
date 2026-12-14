<script lang="ts">
import Icon from "./Icon.svelte";
export let dark: boolean;
export let toggle: () => void;
</script>
<button type="button" class="icon" aria-label={dark?"切换到浅色":"切换到深色"} onclick={toggle}><Icon name={dark?"sun":"moon"}/></button>
