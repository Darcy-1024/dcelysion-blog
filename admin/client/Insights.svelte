<script lang="ts">
import { onMount } from "svelte";
import {
	change,
	type DataState,
	type Rank,
	type Stats,
} from "../shared/analytics";
import {
	type ArticleInsight,
	dayMs,
	type FriendInsight,
	type Insights,
	localDate,
} from "../shared/insights";
import Icon from "./Icon.svelte";
import { message, request } from "./request";
import VisitTrend from "./VisitTrend.svelte";
export let params: URLSearchParams;
export let go: (path: string) => void;
const views = ["总览", "内容分析", "来源与友链", "访客与互动"];
const labels = {
	pageviews: "浏览量",
	visitors: "独立访客",
	visits: "访问次数",
};
const glyphs = { pageviews: "eye", visitors: "group", visits: "chart-bar" };
const metrics = Object.keys(labels) as (keyof Stats)[];
const periods = {
	today: "今日",
	yesterday: "昨日",
	"7d": "近 7 天",
	"30d": "近 30 天",
	custom: "自定义",
};
const states: Record<DataState, string> = {
	success: "",
	not_configured: "未配置",
	stale: "缓存数据 · 更新失败",
	partial: "部分数据不可用",
	error: "读取失败",
};
const palette = ["#9663b4", "#77a1d1", "#72bba5", "#efb676", "#bcaeca"];
let selected = params.get("article") || "";
let host = "";
let tab = selected ? 1 : 0;
let preset = "7d";
let start = localDate(Date.now() - 6 * dayMs);
let end = localDate(Date.now());
let category = "";
let tag = "";
let mode = 0;
let outgoing = false;
let metric: keyof Stats = "pageviews";
let reportData: Insights | undefined;
let loading = true;
let error = "";
let serial = 0;
let compare = true;
let abort: AbortController;
async function load() {
	const token = ++serial;
	abort?.abort();
	abort = new AbortController();
	error = "";
	loading = true;
	const q = new URLSearchParams({ range: preset });
	if (preset === "custom") {
		q.set("start", start);
		q.set("end", end);
	}
	try {
		const result = await request<Insights>(
			"/api/insights?" + q,
			undefined,
			abort.signal,
		);
		if (token === serial) reportData = result;
	} catch (e) {
		if (token === serial) error = message(e);
	} finally {
		if (token === serial) loading = false;
	}
}
onMount(() => {
	void load();
	return () => {
		serial++;
		abort.abort();
	};
});
function view(i: number) {
	selected = host = "";
	tab = i;
}
function num(n: number | null | undefined) {
	return n == null ? "—" : n.toLocaleString("zh-CN");
}
function difference(now?: number, then?: number) {
	if (now === undefined || then === undefined) return "";
	const delta = change(now, then);
	return delta === "new"
		? "新增"
		: delta === "no_comparison"
			? "持平"
			: (now > then ? "↑ " : now < then ? "↓ " : "") + delta.replace("-", "");
}
function share(n: number, total: number) {
	return total ? ((100 * n) / total).toFixed(1) + "%" : "—";
}
function ring(rows: Rank[]) {
	const total = rows.reduce((n, r) => n + r.y, 0);
	let count = 0;
	if (!total) return "var(--line)";
	return (
		"conic-gradient(" +
		rows
			.map((r, i) => {
				const a = count;
				count += r.y;
				return (
					palette[i % 5] +
					" " +
					(a * 100) / total +
					"% " +
					(count * 100) / total +
					"%"
				);
			})
			.join(",") +
		")"
	);
}
function facet(list: ArticleInsight[], type: "category" | "tags") {
	const map = new Map<string, number>();
	for (const a of list)
		for (const key of new Set(
			type === "category" ? [a.category || "未分类"] : a.tags,
		))
			map.set(key, (map.get(key) || 0) + a.pv);
	return [...map].map(([x, y]) => ({ x, y })).sort((a, b) => b.y - a.y);
}
$: report = reportData?.report;
$: d = reportData?.detail.data;
$: beforeStart = !!(d?.from && report && report.range.endAt < d.from);
$: priorAvailable = !!(
	d &&
	report &&
	(!d.from || d.from <= report.range.previousEnd)
);
$: partialPrior = !!(d?.from && report && report.range.previousStart < d.from);
$: articles = d?.articles || [];
$: article = articles.find((v) => v.id === selected);
$: friend = d?.friends.find((v) => v.host === host);
$: categories = facet(articles, "category");
$: tags = facet(articles, "tags");
$: points =
	d?.series[metric] ??
	(metric === "visits" ? undefined : report?.trend.data?.[metric]);
$: peak = points?.reduce(
	(best, p) => (!best || p.y > best.y ? p : best),
	points[0],
);
$: filtered = articles
	.filter(
		(a) =>
			(!category || category === (a.category || "未分类")) &&
			(!tag || a.tags.includes(tag)) &&
			(!mode ||
				(a.published &&
					(mode === 1
						? Date.parse(a.published) >= (report?.range.startAt || 0)
						: Date.parse(a.published) <
								(report?.range.startAt || 0) - 30 * dayMs && a.pv > 0))),
	)
	.sort((a, b) =>
		mode === 1
			? String(b.published).localeCompare(String(a.published))
			: b.pv - a.pv,
	);
$: sites = (d?.friends || [])
	.slice()
	.sort((a, b) =>
		outgoing ? (b.outgoing ?? 0) - (a.outgoing ?? 0) : b.incoming - a.incoming,
	);
$: maxHeat = Math.max(1, ...(d?.heat.flat() || []));
$: summaryTotal = d?.sources.reduce((n, r) => n + r.y, 0) ?? 0;
$: missing =
	reportData?.detail.state === "not_configured"
		? "未配置自建统计明细"
		: "统计明细暂时无法读取";
$: noEvents = reportData?.eventsFrom
	? "此区间未完整覆盖互动采集，起始日为 " + localDate(reportData.eventsFrom)
	: "未设置互动采集起点";
</script>
<div class="insights">
 <header class="bar">
 <nav>{#each views as v,i}<button class:active={tab===i} onclick={()=>view(i)}>{v}</button>{/each}</nav>
 <div class="dates">
 <small>{report?.source||"北京时间"}</small>
 <select aria-label="统计时段" bind:value={preset} onchange={()=>queueMicrotask(()=>{if(preset!=="custom")void load()})}>{#each Object.entries(periods) as [value,name]}<option {value}>{name}</option>{/each}</select>
 <button class="icon" aria-label="刷新统计" disabled={loading} onclick={load}><Icon name="refresh-1" size={17}/></button>
 </div></header>
 {#if preset==="custom"}<form class="dates" onsubmit={e=>{e.preventDefault();void load()}}><input aria-label="开始日期" type="date" required max={end} bind:value={start}/>至<input aria-label="结束日期" type="date" required min={start} max={localDate(Date.now())} bind:value={end}/><button class="soft">查询</button><small>北京时间 · 最长 90 天</small></form>{/if}
 {#if loading}<div class="empty" role="status">正在读取统计…</div>
 {:else if error}<p role="alert" class="error"><Icon name="warning"/>{error}<button class="soft" onclick={load}>重试</button></p>
 {:else if report&&reportData}
 {#if beforeStart&&d?.from}<section class="card empty">所选时段早于最早浏览记录（{localDate(d.from)}），无法判断当时的访问量。</section>
 {:else}
 {#if partialPrior&&d?.from}<p class="notice">最早浏览记录为 {localDate(d.from)}，较早时段可能不完整。</p>{/if}
 {#if report.state!=="success"||!d}
 <p class="notice"><Icon name="warning" size={17}/>{report.state!=="success"?"Umami · "+states[report.state]+"。":""}{!d?missing+"。":""}{#if report.state==="stale"}请按各指标的采样时间核对。{/if}</p>
 {/if}
 {#if tab===0}
 <section class="card">
 <div class="metrics">
 {#each metrics as m}
 {@const current=report.stats.data?.[m]}
 <button class:chosen={metric===m} onclick={()=>metric=m}>
 <span><Icon name={glyphs[m]} size={17}/>{labels[m]}</span>
 <div><strong>{num(current)}</strong><small class:fall={(current??0)<(report.previous.data?.[m]??0)}>{partialPrior?"":difference(current,report.previous.data?.[m])}</small></div>
 </button>
 {/each}
 </div>
 {#if report.stats.state!=="success"||report.previous.state!=="success"}<small>本期：{states[report.stats.state]||"已读取"} {report.stats.sampledAt||""} · 上期：{states[report.previous.state]||"已读取"} {report.previous.sampledAt||""}</small>{/if}
 {#if priorAvailable}<label class="compare"><input type="checkbox" bind:checked={compare}/>对比上期</label>{/if}
 {#if !d&&report.trend.state==="stale"}<small>趋势为缓存数据 · {report.trend.sampledAt}</small>{/if}
 {#if points}<VisitTrend label={labels[metric]+" · "+localDate(report.range.startAt).slice(5)+" 至 "+localDate(report.range.endAt).slice(5)} range={report.range} {points} comparison={compare&&priorAvailable&&d?d.prior[metric]:null} complete={!!d} from={d?.from}/>
 {:else}<p class="empty">{metric==="visits"?missing:states[report.trend.state]}</p>{/if}
 {#if peak&&peak.y>0}<div class="note"><Icon name="sparkles" size={17}/>{peak.x.slice(5,13)}{report.range.unit==="hour"?":00":""} {labels[metric]}最高，达到 {num(peak.y)}。{articles[0]?.pv?"访问最多的文章是《"+articles[0].title+"》。":""}</div>
 {:else if report.stats.data?.[metric]===0}<div class="note">这段时间没有记录到访问。</div>{/if}
 </section>
 <div class="columns"><section class="card"><div class="heading"><h2>{d?"热门文章":"热门页面"}</h2><button class="text" onclick={()=>view(1)}>全部文章 <Icon name="right" size={14}/></button></div>
 {#if d}{@render posts(articles.slice(0,5))}{:else}{@render ranks(report.ranks.path.data,states[report.ranks.path.state])}{/if}
 </section><section class="card"><div class="heading"><h2>访问来源</h2><button class="text" onclick={()=>view(2)}>查看详情 <Icon name="right" size={14}/></button></div>
 {#if d}{@render channels(d.sources,summaryTotal)}{:else}{@render ranks(report.ranks.referrer.data,states[report.ranks.referrer.state])}{/if}</section></div>
 {:else if tab===1}
 {#if selected}
 <section class="card"><button class="text" onclick={()=>selected=""}><Icon name="arrow-left" size={16}/>全部文章</button>
 {#if article}{@render articleDetail(article)}{:else}<p class="empty">{d?"所选时段没有可关联的公开文章数据":missing}</p>{/if}</section>
 {:else}
 <section class="card"><div class="heading"><div class="seg">{#each ["热门","新文章","长尾"] as name,i}<button class:chosen={mode===i} onclick={()=>mode=i}>{name}</button>{/each}</div>
 <div class="dates"><select aria-label="分类" bind:value={category}><option value="">全部分类</option>{#each categories as v}<option>{v.x}</option>{/each}</select>
 <select aria-label="标签" bind:value={tag}><option value="">全部标签</option>{#each tags as v}<option>{v.x}</option>{/each}</select></div></div>
 {#if mode}<small>{mode===1?"所选时段内首次公开":"时段开始前已公开超过 30 天，且本期仍有访问"} · 不含首次公开时间未知的文章</small>{/if}
 {#if d&&mode&&!d.ledger}<p class="empty">未配置首次公开记录，无法按文章年龄筛选。</p>{:else if d}{@render posts(filtered)}{:else}<p class="empty">{missing}</p>{/if}</section>
 <div class="columns"><section class="card"><h2>热门分类</h2>{@render ranks(d?categories:null,d?"":missing)}</section><section class="card"><h2>热门标签</h2>{@render ranks(d?tags:null,d?"":missing)}</section></div>
 {/if}
 {:else if tab===2}
 {#if host}<section class="card"><button class="text" onclick={()=>host=""}><Icon name="arrow-left" size={16}/>全部友链</button>
 {#if friend}{@render friendDetail(friend)}{:else}<p class="empty">无可用站点数据</p>{/if}</section>
 {:else}
 <div class="columns"><section class="card"><h2>{d?"来源占比":"来源排行"}</h2>{#if d}{@render channels(d.sources,summaryTotal)}{:else}{@render ranks(report.ranks.referrer.data,states[report.ranks.referrer.state])}{/if}</section>
 <section class="card"><h2>渠道变化</h2>
 {#if d}
 {#each [...new Set([...d.sources,...d.priorSources].map(r=>r.x))] as k}
 {@const n=d.sources.find(r=>r.x===k)?.y??0}
 <div class="rank"><span>{k}</span><b>{num(n)}</b><small>{partialPrior?"":difference(n,d.priorSources.find(r=>r.x===k)?.y??0)}</small></div>
 {:else}<p class="empty">未记录到访问</p>{/each}
 {:else}<p class="empty">{missing}</p>{/if}</section></div>
 <section class="card"><div class="heading"><h2>友链往来</h2><div class="seg"><button class:chosen={!outgoing} onclick={()=>outgoing=false}>按来访</button><button class:chosen={outgoing} onclick={()=>outgoing=true}>按送出</button></div></div>
 <small>来访按来源域名归属浏览量，送出按站点点击次数。{d&&!d.events?noEvents+"。":""}</small>
 <div class="friend labels"><span>站点</span><span>来访</span><span>送出点击</span></div>
 {#each sites as f}<button class="friend" onclick={()=>host=f.host}><span><b>{f.title}</b><small>{f.host}</small></span><b>{num(f.incoming)}</b><b>{num(f.outgoing)}</b><Icon name="right" size={16}/></button>
 {:else}<p class="empty">{d?"暂无已启用站点":missing}</p>{/each}
 <button class="text" onclick={()=>go("settings?tab=friends")}>管理友链 <Icon name="arrow-right" size={16}/></button></section>
 {/if}
 {:else}
 <section class="card"><div class="heading"><h2>访问时段</h2><small>北京时间 · 浏览量</small></div>
 {#if d}<div class="heat">
 {#each d.heat as row,i}<small>周{"一二三四五六日"[i]}</small>
 {#each row as n,j}<span title={"周"+"一二三四五六日"[i]+" "+j+" 时 · "+n+" 次"} style:opacity={.08+.92*n/maxHeat}></span>{/each}{/each}
 <small></small>{#each d.heat[0] as _,i}<small>{i%4===0?i:""}</small>{/each}</div>
 {:else}<p class="empty">{missing}</p>{/if}</section>
 <div class="columns">
 {#each ["device","country","region","browser","os"] as key,i}
 {@const group=key==="os"?null:report.ranks[key as "device"|"country"|"region"|"browser"]}
 <section class="card"><h2>{["设备","国家 / 地区","地区","浏览器","操作系统"][i]}</h2>
 {@render ranks(group?group.data:d?.os||null,group?states[group.state]:d?"":missing)}</section>
 {/each}
 <section class="card"><h2>站内互动</h2>
 {#if d?.events}{#each [["dc-search","站内搜索"],["dc-music","音乐播放"],["dc-wallpaper-view","壁纸查看"],["dc-wallpaper-download","壁纸下载点击"],["dc-rss","RSS 入口点击"]] as pair}
 <div class="rank"><span>{pair[1]}</span><b>{num(d.events[pair[0]])}</b></div>{/each}
 <small>点击不代表下载完成或已订阅。</small>{:else}<p class="empty">{d?noEvents:missing}</p>{/if}</section>
 {#each ["terms","emptyTerms","songs"] as k,i}<section class="card"><h2>{["搜索词","无结果词","热门歌曲"][i]}</h2>
 {@render ranks(d?.events?d[k as "terms"|"emptyTerms"|"songs"]:null,d?.events?"":d?noEvents:missing)}
 {#if i<2}<small>仅显示至少出现两次的公开分类或标签。</small>{/if}</section>{/each}
 </div>
 {/if}
 {/if}
 <footer>北京时间 · {localDate(report.range.startAt)} 至 {localDate(report.range.endAt)} · 更新于 {new Date(report.refreshedAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}
 {#if d?.from} · 最早浏览记录 {localDate(d.from)}{/if}
 {#if reportData.eventsFrom} · 互动采集自  {localDate(reportData.eventsFrom)}{/if}</footer>
 {/if}
</div>
{#snippet posts(rows:ArticleInsight[])}
 {#each rows as a,i}<button class="rank" onclick={()=>{tab=1;selected=a.id}}><small>{String(i+1).padStart(2,"0")}</small><span>{a.title}</span><b>{num(a.pv)}</b><Icon name="right" size={16}/></button>
 {:else}<p class="empty">暂无符合条件的公开文章</p>{/each}
{/snippet}
{#snippet ranks(rows:Rank[]|null,reason:string)}
 {#if rows}
 {#if reason}<small>{reason}</small>{/if}
 {#each rows.slice(0,8) as r}<div class="rank"><span>{r.title||r.x||"未知"}</span><b>{num(r.y)}</b></div>{:else}<p class="empty">暂无符合条件的记录</p>{/each}
 {:else}<p class="empty">{reason||"暂无数据"}</p>{/if}
{/snippet}
{#snippet channels(rows:Rank[],total:number)}
 <div class="channels"><div class="ring" style:background={ring(rows)}><div><strong>{num(total)}</strong><small>浏览量</small></div></div>
 <div class="keys">{#each rows as r,i}<div class="rank"><i style:background={palette[i%5]}></i><span>{r.x}</span><b>{share(r.y,total)}</b></div>{:else}<small>未记录到访问</small>{/each}</div></div>
{/snippet}
{#snippet articleDetail(a:ArticleInsight)}
 <h2 class="title">{a.title}</h2>
 <small>{a.category||"未分类"} · {a.tags.join(" / ")} · {a.published?"首次公开 "+localDate(Date.parse(a.published)):"首次公开时间未核实"}</small>
 <div class="stats">{#each [["浏览量",num(a.pv)],["首日",num(a.firstDay)],[a.weekOpen?"首周 · 未满":"首周",num(a.firstWeek)],["阅读完成率",a.reads?share(a.completed??0,a.reads):"—"],["平均有效阅读",a.reads?Math.round((a.seconds??0)/a.reads)+" 秒":"—"]] as item}
 <div><small>{item[0]}</small><strong>{item[1]}</strong></div>{/each}</div>
 <small>{a.reads===null?noEvents:"已结算 "+num(a.reads)+" 次阅读 · 到达正文末尾计完成，不含后台和闲置时长"}。首日、首周按首次公开后 24、168 小时统计。</small>
 {#if report}<VisitTrend range={report.range} points={a.trend} from={d?.from} label="浏览量"/>{/if}
 <h2>文章来源</h2>{@render channels(a.sources,a.pv)}
{/snippet}
{#snippet friendDetail(f:FriendInsight)}
 <h2 class="title">{f.title}</h2><small>{f.host}</small>
 <div class="stats"><div><small>来访浏览量</small><strong>{num(f.incoming)}</strong></div><div><small>送出点击</small><strong>{num(f.outgoing)}</strong></div></div>
 {#if f.outgoing===null}<small>{noEvents}</small>{/if}
 {#if report}<VisitTrend range={report.range} points={f.inTrend} from={d?.from} comparison={f.outgoing===null?null:f.outTrend} label="来访" compareLabel="送出点击"/>{/if}
{/snippet}
<style>
.insights{display:grid;gap:20px;min-width:0;grid-template-columns:minmax(0,1fr)}.bar,.heading,.dates,.seg,nav,.metrics span,.note,.rank,.notice{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.bar,.heading{justify-content:space-between}.bar nav{gap:24px}nav button{height:44px;color:var(--muted);border-radius:0;border-bottom:3px solid transparent;padding:0;font-weight:600}nav button.active{color:var(--primary);border-color:currentColor}
.dates select,.dates input{width:auto;max-width:165px;font-size:14px;padding:8px 12px}.dates{justify-content:flex-end}small,footer{font-size:13px;color:var(--muted)}footer{text-align:center;line-height:1.8}.card{padding:24px 28px}.card h2{font-size:18px;margin:0 0 14px}.heading{margin-bottom:14px}.heading h2{margin:0}.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}.metrics button{display:block;text-align:left;padding:16px 22px;border:1px solid transparent;border-radius:14px}.metrics span{font-weight:500;gap:7px}.metrics button div{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:5px}.metrics strong{font-size:clamp(24px,2.55vw,36px);line-height:1.2}.metrics small{font-weight:600;color:var(--green)}.metrics .fall{color:var(--red)}.metrics .chosen,.seg .chosen{color:var(--primary);background:var(--soft);border-color:color-mix(in srgb,var(--primary) 23%,transparent)}.metrics button:hover,.rank:is(button):hover,.friend:is(button):hover{background:var(--hover)}.compare{display:flex;align-items:center;gap:5px;justify-content:flex-end;font-size:12px;color:var(--muted);margin:13px 0 -12px}.compare input{width:14px}.note,.notice{background:var(--soft);padding:14px 16px;border-radius:12px;margin:12px 0 0;font-size:13px;color:var(--body)}.notice{margin:0}.columns{display:grid;gap:20px;grid-template-columns:repeat(2,minmax(0,1fr))}.rank{width:100%;text-align:left;padding:12px 0;flex-wrap:nowrap;font-variant-numeric:tabular-nums}.rank span{flex:1;overflow-wrap:anywhere}.rank b,.friend b{font-weight:600}.rank small{color:var(--primary);font-weight:600}.rank i{width:10px;height:10px;border-radius:3px}.channels{display:flex;gap:8%;align-items:center;margin:24px 0 10px}.ring{width:38%;max-width:194px;aspect-ratio:1;border-radius:50%;display:grid;place-items:center}.ring div{width:70%;height:70%;background:var(--card);display:grid;place-content:center;text-align:center;border-radius:50%}.ring strong,.stats strong{font-size:clamp(19px,1.8vw,26px)}.keys{flex:1}.keys .rank{padding:8px 0}.seg{gap:2px;background:var(--hover);border-radius:12px;padding:4px}.seg button{padding:8px 14px;border-radius:9px}.friend{display:grid;width:100%;grid-template-columns:1fr 18% 19% 18px;gap:8px;text-align:right;align-items:center;padding:15px 0;border-bottom:1px solid var(--line)}.friend>span:first-child{text-align:left;overflow-wrap:anywhere}.friend small,.stats strong{display:block;margin-top:6px}.labels{color:var(--muted);font-size:13px}.title{margin:20px 0 8px!important;overflow-wrap:anywhere}.stats{display:flex;gap:24px;flex-wrap:wrap;padding:20px;background:var(--hover);border-radius:14px;margin:20px 0}.stats div{flex:1;min-width:100px}.heat{display:grid;grid-template-columns:36px repeat(24,minmax(0,1fr));gap:5px;align-items:center}.heat span{border-radius:4px;background:var(--primary);height:22px}.heat small{font-size:12px}.card>.text{margin-top:12px}
@media(max-width:1120px){.metrics button{padding:12px}.card{padding:20px}.channels{gap:5%}.metrics button div{gap:5px}.columns{gap:14px}}
@media(max-width:900px){.columns{grid-template-columns:1fr}.channels{max-width:580px}.bar{gap:4px}.bar nav{gap:18px}}
@media(max-width:620px){.insights{gap:13px}.bar nav{gap:0;width:100%;justify-content:space-between}.bar nav button{font-size:13px;white-space:nowrap}.dates{gap:6px}.bar .dates{justify-content:space-between;width:100%;margin-top:8px}.bar small{flex:1;font-size:11px}.card{padding:16px 13px}.metrics{gap:2px}.metrics button{padding:8px 5px;border-radius:10px}.metrics span{font-size:12px;gap:3px}.metrics span :global(svg){width:13px}.metrics button div{display:grid;gap:4px}.metrics strong{font-size:clamp(16px,5vw,23px)}.metrics small{font-size:11px}.heat{gap:2px;grid-template-columns:27px repeat(24,minmax(0,1fr))}.heat small{font-size:10px}.heat span{border-radius:2px;height:16px}.rank,.keys,.friend{font-size:13px}.ring strong{font-size:18px}.card h2{font-size:16px}.dates select,.dates input{font-size:13px;max-width:138px;padding:8px}.seg button{font-size:13px;padding:8px}.heading{gap:8px}.stats{gap:15px}.note{display:block;line-height:1.8}}
</style>
