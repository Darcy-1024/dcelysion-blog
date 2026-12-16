<script lang="ts">
import { untrack } from "svelte";
import type { ContentItem, ContentPage } from "../server/content";
import { message, request } from "./request";

interface Props {
	selected: readonly string[];
	editable: boolean;
	onchange: (ids: string[]) => void;
}

const { selected, editable, onchange }: Props = $props();
let open = $state(false);
let search = $state("");
let page = $state(1);
let result = $state<ContentPage>();
let loading = $state(false);
let failure = $state("");
let selectedFailure = $state("");
let known = $state(new Map<string, ContentItem>());

function remember(items: readonly ContentItem[]) {
	const next = new Map(known);
	for (const item of items) next.set(item.slug, item);
	known = next;
}

$effect(() => {
	const missing = selected.filter((id) => !untrack(() => known.has(id)));
	if (!missing.length) return;
	const controller = new AbortController();
	selectedFailure = "";
	async function lookup() {
		try {
			for (let i = 0; i < missing.length; i += 20) {
				const params = new URLSearchParams({ pageSize: "20" });
				for (const id of missing.slice(i, i + 20)) params.append("slug", id);
				const value = await request<ContentPage>(
					`/api/content/dynamic?${params}`,
					undefined,
					controller.signal,
				);
				if (controller.signal.aborted) return;
				remember(value.items);
			}
		} catch (cause) {
			if (!controller.signal.aborted) selectedFailure = message(cause);
		}
	}
	void lookup();
	return () => controller.abort();
});

$effect(() => {
	if (!open || !editable) return;
	const query = search.trim();
	const currentPage = page;
	const chosen = selected;
	const controller = new AbortController();
	const params = new URLSearchParams({
		status: "published",
		page: String(currentPage),
		pageSize: "8",
		search: query,
	});
	if (query) for (const id of chosen) params.append("selectedSlug", id);
	loading = true;
	result = undefined;
	failure = "";
	const timer = setTimeout(async () => {
		try {
			const value = await request<ContentPage>(
				`/api/content/dynamic?${params}`,
				undefined,
				controller.signal,
			);
			if (!controller.signal.aborted) result = value;
		} catch (cause) {
			if (!controller.signal.aborted) failure = message(cause);
		} finally {
			if (!controller.signal.aborted) loading = false;
		}
	}, 180);
	return () => {
		clearTimeout(timer);
		controller.abort();
	};
});

function toggle(item: ContentItem) {
	if (!editable) return;
	if (selected.includes(item.slug)) {
		onchange(selected.filter((id) => id !== item.slug));
	} else {
		remember([item]);
		onchange([...selected, item.slug]);
	}
}

function addUnique() {
	const item = result?.uniqueSlugMatch;
	if (item && !loading && !selected.includes(item.slug)) toggle(item);
}
</script>

{#snippet dynamicInfo(item: ContentItem)}
	{#if item.thumbnail}
		<img src={item.thumbnail} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
	{/if}
	<span class="dynamic-info">
		<small>{item.publishedDate}{item.draft ? " · 草稿" : ""}</small>
		<span>{item.description || item.title}</span>
		<small class="dynamic-slug">{item.slug}</small>
	</span>
{/snippet}

<details ontoggle={(event) => { open = event.currentTarget.open; }}>
	<summary>前置动态{selected.length ? `（${selected.length}）` : ""}</summary>
	{#if selected.length}
		<ul class="dynamic-options" aria-label="已选动态">
			{#each selected as id, index (`${index}:${id}`)}
				<li>
					{#if known.get(id)}
						{@const item = known.get(id)}
						{#if item}{@render dynamicInfo(item)}{/if}
					{:else}
						<span class="dynamic-info dynamic-slug">{id}</span>
					{/if}
					<button
						class="soft"
						type="button"
						aria-label={`移除 ${id}`}
						disabled={!editable}
						onclick={() => onchange(selected.filter((value) => value !== id))}
					>移除</button>
				</li>
			{/each}
		</ul>
	{/if}
	{#if selectedFailure}<p class="error" role="alert">{selectedFailure}</p>{/if}
	{#if editable}
		<label class="field">
			<span>搜索公开动态</span>
			<input
				type="search"
				placeholder="输入正文或动态 ID"
				maxlength="150"
				value={search}
				oninput={(event) => {
					search = event.currentTarget.value;
					page = 1;
					result = undefined;
					loading = true;
				}}
				onkeydown={(event) => {
					if (event.key === "Enter" && !event.isComposing && result?.uniqueSlugMatch) {
						event.preventDefault();
						addUnique();
					}
				}}
			/>
		</label>
		{#if loading}
			<p role="status">正在查找动态…</p>
		{:else if failure}
			<p class="error" role="alert">{failure}</p>
		{:else if result}
			{#if result.uniqueSlugMatch}
				<button class="soft" type="button" onclick={addUnique}>添加唯一匹配 · {result.uniqueSlugMatch.slug}</button>
			{/if}
			{#if result.items.length}
				<ul class="dynamic-options" aria-label="搜索结果">
					{#each result.items as item (item.id)}
						<li>
							<label class="dynamic-option">
								<input type="checkbox" checked={selected.includes(item.slug)} onchange={() => toggle(item)} />
								{@render dynamicInfo(item)}
							</label>
						</li>
					{/each}
				</ul>
				{#if result.pages > 1}
					<div class="dynamic-pages">
						<button class="soft" type="button" disabled={page === 1} onclick={() => page--}>上一页</button>
						<small>{page} / {result.pages}</small>
						<button class="soft" type="button" disabled={page >= result.pages} onclick={() => page++}>下一页</button>
					</div>
				{/if}
			{:else}
				<p role="status">未找到公开动态。</p>
			{/if}
		{/if}
	{:else}
		<p>请在源码中编辑前置动态。</p>
	{/if}
</details>

<style>
.dynamic-options {
	display: grid;
	gap: 0.4rem;
	list-style: none;
	margin: 0.5rem 0;
	padding: 0;
}
.dynamic-options li,
.dynamic-option,
.dynamic-pages {
	display: flex;
	align-items: center;
	gap: 0.6rem;
}
.dynamic-option {
	width: 100%;
	cursor: pointer;
}
.dynamic-info {
	display: grid;
	flex: 1;
	min-width: 0;
	gap: 0.15rem;
	overflow-wrap: anywhere;
}
.dynamic-slug {
	overflow-wrap: anywhere;
}
img {
	flex: none;
	width: 2.75rem;
	height: 2.75rem;
	object-fit: cover;
	border-radius: 0.4rem;
}
input[type="checkbox"] {
	width: auto;
	flex: none;
}
</style>
