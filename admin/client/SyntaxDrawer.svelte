<script lang="ts">
import Icon from "./Icon.svelte";
import { syntaxCategories, syntaxSnippets } from "./syntax-snippets";
import type { SyntaxCategoryId, SyntaxSnippet } from "./syntax-snippets";

export let open: boolean;
export let oninsert: (item: SyntaxSnippet) => void;
export let onclose: () => void;

let category: SyntaxCategoryId | "" = "";
let query = "";
$: keyword = query.trim().toLowerCase();
$: items = syntaxSnippets.filter(
	(item) =>
		(!category || item.category === category) &&
		(!keyword || [item.label, item.description, item.snippet].some((value) => value.toLowerCase().includes(keyword))),
);

function keydown(event: KeyboardEvent) {
	if (open && event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
		event.preventDefault();
		onclose();
	}
}
</script>

<svelte:window onkeydown={keydown}/>

{#if open}
	<aside id="syntax-drawer" class="syntax-drawer" aria-labelledby="syntax-heading">
		<header>
			<h2 id="syntax-heading"><Icon name="book-open-text" size={18}/>语法速查</h2>
			<button class="icon" type="button" aria-label="关闭语法速查" onclick={onclose}><Icon name="close"/></button>
		</header>
		<label class="syntax-search">
			<Icon name="search" size={16}/>
			<input type="search" aria-label="搜索语法" placeholder="搜索语法" bind:value={query}/>
		</label>
		<div class="syntax-categories" role="group" aria-label="语法分类">
			<button type="button" class="plain" aria-pressed={category === ""} onclick={() => category = ""}>全部</button>
			{#each syntaxCategories as item (item.id)}
				<button type="button" class="plain" aria-pressed={category === item.id} onclick={() => category = item.id}>{item.label}</button>
			{/each}
		</div>
		<div class="syntax-results">
			{#each items as item (item.id)}
				<section class="syntax-item">
					<div class="syntax-item-heading">
						<h3>{item.label}</h3>
						<button type="button" class="soft" aria-label={"插入" + item.label} onmousedown={(event) => event.preventDefault()} onclick={() => oninsert(item)}><Icon name="add" size={16}/>插入</button>
					</div>
					<p>{item.description}</p>
					{#if item.needsFullPreview}<span class="syntax-preview-badge"><Icon name="eye" size={14}/>需完整预览核验</span>{/if}
					<pre><code>{item.snippet}</code></pre>
				</section>
			{:else}
				<p class="syntax-no-results">没有找到匹配的语法。</p>
			{/each}
		</div>
	</aside>
{/if}
