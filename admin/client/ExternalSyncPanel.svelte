<script lang="ts">
import { onMount } from "svelte";
import type { ExternalSyncSummary } from "../../scripts/external/sync";
import type { ExternalSource } from "../../src/config/externalSources";
import type { ExternalSyncStatus } from "../shared/external-sync";
import { ApiFailure, decode, request } from "./request";

export let pages: Partial<Record<ExternalSource, boolean>>;
export let labels: Record<ExternalSource, string>;

const date = new Intl.DateTimeFormat("zh-CN", {
	dateStyle: "medium",
	timeStyle: "short",
	timeZone: "Asia/Shanghai",
});
const endpoint = "/api/external-sync";
const lifetime = new AbortController();
let status: ExternalSyncStatus | null = null;
let loading = true;
let statusError = "";
let pending: ExternalSource | null = null;
let results: Partial<Record<ExternalSource, { text: string; failed: boolean }>> = {};
let needsStatus = false;
$: sources = status?.sources.filter(({ source }) => pages[source] !== false) ?? [];

async function load() {
	loading = true;
	statusError = "";
	try {
		status = await request<ExternalSyncStatus>(endpoint, undefined, lifetime.signal);
		needsStatus = false;
	} catch (cause) {
		if (lifetime.signal.aborted) return;
		statusError = cause instanceof ApiFailure
			? cause.message
			: "暂时无法读取收藏同步状态，请稍后重试。";
	} finally {
		loading = false;
	}
}

async function sync(source: ExternalSource) {
	if (!status?.syncEnabled || pending || loading || pages[source] === false) return;
	pending = source;
	results[source] = undefined;
	try {
		const result = await decode<ExternalSyncSummary>(
			await fetch(endpoint + "/" + source, {
				method: "POST",
				credentials: "same-origin",
				cache: "no-store",
				signal: lifetime.signal,
			}),
		);
		const { fetchedAt, itemCount, added, changed, removed } = result;
		status = {
			...status,
			sources: status.sources.map((row) => row.source === source
				? { source, snapshot: { source, fetchedAt, itemCount }, running: false, unreadable: false }
				: row),
		};
		results[source] = {
			text: `已同步 · 新增 ${added} · 变更 ${changed} · 移除 ${removed}`,
			failed: false,
		};
	} catch (cause) {
		if (lifetime.signal.aborted) return;
		needsStatus = !(cause instanceof ApiFailure) || cause.code === "EXTERNAL_SYNC_RUNNING";
		results[source] = {
			text: cause instanceof ApiFailure
				? cause.message
				: "暂时无法确认同步结果，请重新读取状态。",
			failed: true,
		};
	} finally {
		pending = null;
	}
}

onMount(() => {
	void load();
	return () => lifetime.abort();
});
</script>

<section aria-labelledby="external-sync-heading" class="external-sync">
	<div class="heading">
		<h3 id="external-sync-heading">外部收藏同步</h3>
		{#if statusError || needsStatus || sources.some((row) => row.running)}
			<button type="button" class="plain" onclick={load} disabled={loading || !!pending}>重新读取状态</button>
		{/if}
	</div>
	<p>刷新仅更新收藏和封面的离线快照。快照纳入正式构建并发布后，博客才会更新。</p>
	{#if statusError}
		<p role="alert" class="error">{statusError}</p>
	{:else if loading && !status}
		<p role="status">正在读取快照状态…</p>
	{:else if !sources.length}
		<p>暂无已启用并配置账号的收藏页面。</p>
	{:else}
		{#if !status?.syncEnabled}<p>当前环境未启用手动同步。</p>{/if}
		<ul>
			{#each sources as row (row.source)}
				<li>
					<div class="source">
						<strong>{labels[row.source]}</strong>
						{#if row.snapshot}
							<small>上次同步 <time datetime={row.snapshot.fetchedAt}>{date.format(new Date(row.snapshot.fetchedAt))}</time> · {row.snapshot.itemCount} 条</small>
						{:else}
							<small>{row.unreadable ? "快照暂时无法读取" : "尚无同步快照"}</small>
						{/if}
					</div>
					<button
						type="button"
						class="soft"
						aria-label={"刷新 " + labels[row.source] + " 收藏"}
						disabled={!status?.syncEnabled || loading || !!pending || row.running}
						onclick={() => sync(row.source)}
					>{pending === row.source || row.running ? "同步中…" : "刷新"}</button>
					{#if results[row.source]}
						<p class:error={results[row.source]?.failed} class="result" role="status">{results[row.source]?.text}</p>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.external-sync { border-top: 1px solid var(--line); padding-top: 22px; min-width: 0; }
	.heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
	h3 { font-size: 16px; margin: 0; }
	p { color: var(--body); font-size: 13px; margin: 8px 0; }
	ul { list-style: none; padding: 0; margin: 12px 0 0; }
	li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 6px 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
	.source { display: grid; gap: 4px; }
	.result { grid-column: 1 / -1; margin: 0; }
</style>
