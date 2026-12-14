<script lang="ts">
import type { AnalyticsRange, Point } from "../shared/analytics";
import { bucket, dayMs } from "../shared/insights";
export let range: AnalyticsRange;
export let points: Point[];
// null means unavailable or switched off; [] means a measured zero.
export let comparison: Point[] | null = null;
export let label: string;
export let compareLabel = "上期";
export let complete = true;
export let from: number | null | undefined = undefined;
let hover = -1;
$: hourly = range.unit === "hour";
$: step = hourly ? 3600000 : dayMs;
$: total = Math.floor((range.endAt - range.startAt) / step) + 1;
$: ticks = Array.from({ length: total }, (_, i) =>
	bucket(range.startAt + i * step, hourly),
);
function align(
	list: Point[],
	start: number,
	times: string[],
	interval: number,
	fill: boolean,
	first: number | null | undefined,
) {
	const byTime = new Map(
		list.map((p) => [p.x.slice(0, interval === dayMs ? 10 : 13), p.y]),
	);
	return times.map(
		(_, i) =>
			byTime.get(bucket(start + i * interval, interval !== dayMs)) ??
			(fill && (!first || start + (i + 1) * interval > first) ? 0 : null),
	);
}
$: values = align(points, range.startAt, ticks, step, complete, from);
$: prior = align(
	comparison ?? [],
	compareLabel === "上期" ? range.previousStart : range.startAt,
	ticks,
	step,
	comparison !== null,
	from,
);
$: max = Math.max(
	4,
	Math.ceil(
		Math.max(
			...points.map((p) => p.y),
			...(comparison ?? []).map((p) => p.y),
			0,
		) / 4,
	) * 4,
);
$: stride = Math.max(1, Math.ceil(total / 7));
const x = (i: number, n: number) => (n === 1 ? 500 : (i * 1000) / (n - 1));
const y = (v: number, cap: number) => 210 - (v * 200) / cap;
function line(nums: (number | null)[], cap: number) {
	return nums
		.map((v, i) =>
			v === null
				? ""
				: (!i || nums[i - 1] === null ? "M" : "L") +
					x(i, nums.length) +
					" " +
					y(v, cap),
		)
		.join(" ");
}
function focus(e: PointerEvent) {
	const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
	hover = Math.min(
		total - 1,
		Math.max(
			0,
			Math.round(((e.clientX - rect.left) / rect.width) * (total - 1)),
		),
	);
}
</script>
<div class="legend"><b>{label}</b>{#if comparison !== null}<span>{compareLabel}</span>{/if}</div>
{#if points.length||complete}
<div class="graph">
 <div class="axis">{#each [4,3,2,1,0] as mark}<small>{(max*mark/4).toLocaleString()}</small>{/each}</div>
 <div class="plot" role="group" aria-label={label+"趋势"} onpointermove={focus} onpointerleave={()=>hover=-1}>
 <svg viewBox="0 0 1000 220" preserveAspectRatio="none" aria-hidden="true">
 <defs><linearGradient id="insight-fill" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".19"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
 {#each [10,60,110,160,210] as yy}<path d={"M0 "+yy+"H1000"} stroke="var(--line)" stroke-dasharray="4 4"/>{/each}
 {#if complete&&total>1&&!values.includes(null)}<path d={line(values,max)+" L1000 210 H0Z"} fill="url(#insight-fill)"/>{/if}
 {#if comparison !== null}<path d={line(prior,max)} stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="5 6" fill="none" opacity=".65"/>{/if}
 <path d={line(values,max)} stroke="currentColor" stroke-width="2.7" fill="none" stroke-linejoin="round"/>
 </svg>
 {#each ticks as t,i}
 {#if values[i]!==null&&(total<=31||hover===i)}<i style:left={x(i,total)/10+"%"} style:top={y(values[i]??0,max)/2.2+"%"}></i>{/if}
 {#if i%stride===0}<small class="date" style:left={x(i,total)/10+"%"}>{hourly?t.slice(11)+":00":t.slice(5).replace("-","/")}</small>{/if}
 {/each}
 {#if hover>=0&&hover<total}<div class="tip" style:left={Math.min(85,Math.max(15,x(hover,total)/10))+"%"}>{ticks[hover]}{hourly?":00":""}<br/>{label} · {values[hover]??"—"}{#if comparison !== null}<br/>{compareLabel} · {prior[hover]??"—"}{/if}</div>{/if}
 </div>
</div>
<details><summary>逐{hourly?"时":"日"}数据</summary><div class="table">{#each ticks as t,i}<span>{t}{hourly?":00":""}</span><b>{values[i]??"—"}</b><span>{comparison !== null?prior[i]??"—":""}</span>{/each}</div></details>
{:else}<p class="empty">暂无可用趋势</p>{/if}
<style>
.legend{margin:24px 0 16px;display:flex;justify-content:space-between;color:var(--muted);font-size:13px}.legend b{font-weight:500}.legend b:before,.legend span:before{content:"";display:inline-block;width:17px;height:3px;margin:0 7px 3px 0;background:var(--primary)}.legend span:before{height:0;background:none;border-top:2px dashed var(--muted)}
.graph{display:flex;gap:12px;height:245px;padding-right:20px;margin:0 0 32px}.axis{display:flex;flex-direction:column;justify-content:space-between;text-align:right;color:var(--muted);padding:3px 0;min-width:20px}.plot{position:relative;flex:1;color:var(--primary)}svg{width:100%;height:100%;overflow:visible}path{vector-effect:non-scaling-stroke}i{position:absolute;transform:translate(-50%,-50%);width:9px;height:9px;border:2px solid var(--primary);background:var(--card);border-radius:50%}.date{position:absolute;top:101%;transform:translateX(-50%);color:var(--muted)}.tip{position:absolute;pointer-events:none;top:8%;transform:translateX(-50%);background:var(--card);color:var(--ink);border:1px solid var(--line);box-shadow:0 6px 18px #0001;padding:10px 14px;border-radius:12px;white-space:nowrap;font-size:13px}summary{cursor:pointer;text-align:right;font-size:12px;color:var(--muted)}.table{display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;font-size:13px;padding:10px;max-height:200px;overflow:auto}
@media(max-width:620px){.graph{height:165px;gap:6px;padding-right:11px}.date,.axis small{font-size:10px}.date:nth-of-type(even){display:none}.tip{font-size:11px;padding:6px}.legend{margin:16px 0 10px}}
</style>
