<script lang="ts">
import { onMount } from "svelte";
import type { Media } from "../shared/media";
import { mediaMarker } from "../shared/media";
import { request, message } from "./request";
import Icon from "./Icon.svelte";
export let cover: boolean;
export let onpick: (url: string) => void;
export let onfiles: (files: File[]) => void;
export let onclose: () => void;
let dialog: HTMLDialogElement, input: HTMLInputElement;
let hasNext = false,
	images: Media[] = [],
	loading = true,
	error = "",
	page = 1;
async function load() {
	loading = true;
	error = "";
	try {
		const data = await request<{ items: Media[] }>(
			"/api/library?type=image&purpose=article&page=" + page,
		);
		hasNext = data.items.length === 30;
		images = data.items.filter((m) => m.local === "ready" && !m.deleted);
	} catch (cause) {
		error = message(cause);
	} finally {
		loading = false;
	}
}
onMount(() => {
	dialog.showModal();
	void load();
	return () => dialog?.close();
});
</script>
<dialog bind:this={dialog} class="picker" oncancel={onclose}>
 <header><h2>{cover?"选择封面":"插入图片"}</h2><button class="icon" aria-label="关闭选图" onclick={onclose}><Icon name="close"/></button></header>
 <div class="inside">
 <input type="file" hidden bind:this={input} accept="image/jpeg,image/png,image/webp,image/avif,image/gif" multiple={!cover} onchange={()=>{if(input.files?.length)onfiles([...input.files])}}/>
 <button class="primary" onclick={()=>input.click()}><Icon name="add"/>从设备上传</button>
 {#if loading}<p class="empty">正在读取…</p>{:else if error}<p class="error">{error}</p>
 {:else if images.length}<div class="gallery">{#each images as m}
 <button class="thumb" onclick={()=>onpick(mediaMarker(m.id))}><img class="thumbpic" loading="lazy" alt="" src={"/api/library/"+m.id+"/"+(m.preview?"preview":"original")}/><span>{m.name}</span></button>
 {/each}</div>
 {:else}<p class="empty">还没有可选图片</p>{/if}
 {#if page>1||hasNext}<div class="pager"><button class="soft" disabled={page===1} onclick={()=>{page--;void load()}}>上一页</button>{page}<button class="soft" disabled={!hasNext} onclick={()=>{page++;void load()}}>下一页</button></div>{/if}
 </div>
</dialog>
