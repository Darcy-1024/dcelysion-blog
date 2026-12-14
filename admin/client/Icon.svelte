<script lang="ts">
import { icons } from "./desk-icons";
export let name: string;
export let size = 20;
</script>
<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">{@html icons[name] || ""}</svg>
