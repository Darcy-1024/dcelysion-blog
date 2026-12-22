<script lang="ts">
import { tick } from "svelte";
import Icon from "./Icon.svelte";
import { pages, navGroups, type Page } from "./routes";
export let go: (target: string) => boolean;
export let toggle: () => void;
export let dark: boolean;
export let blogOrigin = "";
export let openTasks: (() => void) | undefined = undefined;
let dialog: HTMLDialogElement;
let input: HTMLInputElement;
let query = "";
let index = 0;
let previous: HTMLElement | null = null;
const aliases: Record<Page, string> = {
	home: "shouye overview", posts: "wenzhang post article draft", notes: "dongtai memo dynamic",
	comments: "pinglun review", wallpapers: "bizhi wallpaper", music: "yinyue song",
	analytics: "fenxi insights", history: "fabu publish job release", settings: "shezhi config",
	users: "yonghu user", account: "geren profile", sessions: "huihua session", write: "xie new article",
};
type Command = { label: string; icon: string; keywords: string; run: () => boolean };
const orderedPages: Page[] = [
	...navGroups.flatMap((group) => group.keys),
	"account",
	"sessions",
	"write",
];
$: commands = [
	...orderedPages.map((key) => ({
		label: key === "write" ? "新建文章" : pages[key][0], icon: pages[key][1], keywords: key + " " + aliases[key], run: () => go(key),
	})),
	{ label: "新建动态", icon: "quill-pen", keywords: "new note dongtai", run: () => go("notes") },
	{ label: dark ? "切换浅色模式" : "切换深色模式", icon: dark ? "sun" : "moon", keywords: "theme dark light zhuti", run: () => { toggle(); return true; } },
	...(blogOrigin ? [{ label: "查看博客", icon: "external-link", keywords: "blog boke", run: () => { window.open(blogOrigin, "_blank", "noopener,noreferrer"); return true; } }] : []),
	...(openTasks ? [{ label: "任务中心", icon: "history", keywords: "job task publish renwu", run: () => { openTasks?.(); return true; } }] : []),
] satisfies Command[];
$: results = commands.filter(command => (command.label + " " + command.keywords).toLowerCase().includes(query.trim().toLowerCase()));
export async function open() {
	if (dialog.open) return;
	previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	query = "";
	index = 0;
	dialog.showModal();
	await tick();
	input.focus();
}
function close() {
	dialog.close();
	if (previous?.isConnected) previous.focus();
}
function run(command: Command | undefined) {
	if (command?.run()) close();
}
function keys(event: KeyboardEvent) {
	if (event.isComposing) return;
	if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
		event.preventDefault();
		if (dialog.open) close(); else void open();
	}
	if (!dialog.open) return;
	if (event.key === "ArrowDown" || event.key === "ArrowUp") {
		event.preventDefault();
		if (!results.length) return;
		index = (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
		void tick().then(() => dialog.querySelector(".command-active")?.scrollIntoView({ block: "nearest" }));
	} else if (event.key === "Enter" && document.activeElement === input) {
		event.preventDefault();
		run(results[index]);
	}
}
</script>
<svelte:window onkeydown={keys}/>
<dialog class="command-palette" bind:this={dialog} aria-label="命令面板" oncancel={event=>{event.preventDefault();close()}}>
 <div class="command-search"><Icon name="search"/><input bind:this={input} bind:value={query} oninput={()=>index=0} aria-label="搜索命令" placeholder="跳转页面或执行操作…"/><button class="icon" aria-label="关闭" onclick={close}><Icon name="close"/></button></div>
 <div class="command-results">
  {#each results as command, i}
   <button class="row" class:command-active={i===index} onclick={()=>run(command)}><Icon name={command.icon}/><span>{command.label}</span><Icon name="right" size={16}/></button>
  {:else}<p class="empty">没有匹配的命令</p>{/each}
 </div>
 <div class="command-hint"><span>↑↓ 选择</span><span>Enter 执行</span><span>Esc 关闭</span></div>
</dialog>
