<script lang="ts">
import { onMount } from "svelte";
import { inspect, patchField } from "../shared/editor";
import Icon from "./Icon.svelte";
import { privateImage } from "./request";
export let source: string;
export let path: string;
export let fixed: boolean;
export let blocked: boolean;
export let onfield: (value: string) => void;
export let onpath: (name: string) => void;
export let oncover: () => void;
export let onclose: () => void;
let dialog: HTMLDialogElement;
$: info = inspect(source, "posts");
$: cover = privateImage(info.values.image);
const fields = [
	["category", "分类"],
	["tags", "标签"],
	["description", "摘要"],
	["published", "日期"],
];
function set(key: string, value: unknown) {
	onfield(patchField(source, "posts", key, value));
}
onMount(() => {
	dialog.showModal();
	return () => dialog?.close();
});
</script>
<dialog bind:this={dialog} class="side" oncancel={onclose}>
 <header><h2>文章设置</h2><button class="icon" aria-label="关闭设置" onclick={onclose}><Icon name="close"/></button></header>
 <div class="inside">
 <div class="cover-setting">
 {#if cover}<img class="cover" src={cover} alt="封面" referrerpolicy="no-referrer"/>{/if}
 <button class="soft" disabled={!info.editable.includes("image")} onclick={oncover}><Icon name="pic"/>{info.values.image?"更换封面":"选择封面"}</button>
 {#if info.values.image}<button class="icon" disabled={!info.editable.includes("image")} onclick={()=>set("image","")} aria-label="移除封面"><Icon name="close"/></button>{/if}
 </div>
 {#each fields as [key,label]}
 {@const enabled=info.editable.includes(key)}
 {@const value=String(info.values[key]??"")}
 <label class="field"><span>{label}{enabled?"":" · 请在源码中编辑"}</span>
 {#if key==="description"}<textarea rows="3" placeholder="留空时取正文开头" disabled={!enabled} {value} onchange={e=>set(key,e.currentTarget.value)}></textarea>
 {:else}<input type={key==="published"&&value.length===10?"date":"text"} disabled={!enabled} {value} placeholder={key==="tags"?"用逗号分隔":""} onchange={e=>set(key,key==="tags"?e.currentTarget.value.split(/[,，]/).map(t=>t.trim()).filter(Boolean):e.currentTarget.value)}/>{/if}
 </label>
 {/each}
 <label class="field"><span>发布时可见性</span>
 <select disabled={!info.editable.includes("draft")} value={info.values.draft===true?"private":"public"} onchange={e=>set("draft",e.currentTarget.value==="private")}>
 <option value="public">公开</option><option value="private">仅自己可见</option>
 </select></label>
 {#if blocked&&info.values.draft===true}<p class="error" role="alert">当前仅自己可见。如需发布，请先改为公开。</p>{/if}
 <details><summary>文章地址</summary><label class="field"><span>路径</span><input value={path} disabled={fixed} placeholder="根据标题自动生成" oninput={e=>onpath(e.currentTarget.value)}/></label>
 <small>{fixed?"首次保存后保留原链接。":"留空时根据标题生成，首次保存后固定。"}</small></details>
 </div>
 <footer><button class="primary" onclick={onclose}><Icon name="check"/>完成</button></footer>
</dialog>
