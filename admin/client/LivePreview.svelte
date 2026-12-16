<script lang="ts">
import { tick } from "svelte";
import { findBlockIndexForOffset, renderLivePreview, type LivePreviewResult } from "./live-preview.js";

type Props = {
	source: string;
	activeOffset: number;
	container?: HTMLDivElement;
	onscroll?: () => void;
	onjump?: (start: number, end: number) => void;
	onrender?: (result: LivePreviewResult, renderedSource: string) => void;
};
let { source, activeOffset, container = $bindable(), onscroll, onjump, onrender }: Props = $props();
let result = $state<LivePreviewResult>();
let first = true;
let activeIndex = $derived(result && activeOffset >= 0 ? findBlockIndexForOffset(result.blocks, activeOffset) : -1);

$effect(() => {
	const input = source;
	let current = true;
	function update() {
		const next = renderLivePreview(input);
		result = next;
		void tick().then(() => {
			if (current) onrender?.(next, input);
		});
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	if (first) {
		first = false;
		update();
	} else timer = setTimeout(update, 150);
	return () => { current = false; clearTimeout(timer); };
});

function jump(event: MouseEvent, start: number, end: number) {
	if (!onjump || !(event.target instanceof Element) ||
		event.target.closest("a, details, summary, input, button") ||
		!window.getSelection()?.isCollapsed) return;
	onjump(start, end);
}
</script>

<div class="lp-scroll" bind:this={container} {onscroll}>
	{#if result}
		<header class="lp-header">
			<h3>{result.title || "未命名文章"}</h3>
			<small>{result.wordCount} 字</small>
		</header>
		{#if result.isPrivateOrEncrypted}
			<p class="lp-notice">仅在当前授权会话内存即时渲染，不写入本地缓存</p>
		{/if}
		{#if result.missingFrontmatter}
			<p class="lp-notice">缺少完整的文章信息区，正在预览源码正文。</p>
		{/if}
		{#each result.blocks as block (block.index)}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (the adjacent button also exposes the jump action) -->
			<div class="lp-block" data-block-index={block.index} data-start={block.start} data-end={block.end}
				data-active={block.index === activeIndex ? "true" : undefined} onclick={(event) => jump(event, block.start, block.end)}>
				{@html block.html}
				{#if onjump}
					<button type="button" class="lp-jump plain" onclick={() => onjump?.(block.start, block.end)}>定位到正文</button>
				{/if}
			</div>
		{:else}
			<p class="lp-notice">正文预览会随编辑更新。</p>
		{/each}
	{/if}
</div>
