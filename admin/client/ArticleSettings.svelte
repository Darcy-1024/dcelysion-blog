<script lang="ts">
import { onMount } from "svelte";
import {
	type ArticleCreationEnumField,
	articleCreationOptions,
	inspect,
	patchField,
} from "../shared/editor";
import Icon from "./Icon.svelte";
import { articleCreationWords as words } from "./i18n";
import { privateImage } from "./request";
import SourceDynamicPicker from "./SourceDynamicPicker.svelte";
export let source: string;
export let path: string;
export let fixed: boolean;
export let blocked: boolean;
export let onfield: (value: string) => void;
export let onpath: (name: string) => void;
export let oncover: () => void;
export let onclose: () => void;
export let deletable = false;
export let deleteLabel = "删除草稿";
export let ondelete: (() => void) | undefined = undefined;
export let withdrawable = false;
export let onwithdraw: (() => void) | undefined = undefined;
let dialog: HTMLDialogElement;
$: info = inspect(source, "posts");
$: cover = privateImage(info.values.image, path);
$: thresholdEditable = info.editable.includes("outdatedThreshold");
$: sourceDynamics = Array.isArray(info.values.sourceDynamics)
	? info.values.sourceDynamics.filter(
			(id): id is string => typeof id === "string",
		)
	: [];
const fields = [
	["category", "分类"],
	["tags", "标签"],
	["description", "摘要"],
	["published", "日期"],
];
const creationFields = Object.keys(
	articleCreationOptions,
) as ArticleCreationEnumField[];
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
 <SourceDynamicPicker selected={sourceDynamics} editable={info.editable.includes("sourceDynamics")} onchange={(ids) => set("sourceDynamics", ids)} />
 <details>
  <summary>{words.group}</summary>
  {#each creationFields as key}
   {@const enabled = info.editable.includes(key)}
   <label class="field">
    <span>{words.fields[key]}{enabled ? "" : ` · ${words.sourceOnly}`}</span>
    <select disabled={!enabled} value={String(info.values[key] ?? "")} onchange={e => set(key, e.currentTarget.value)}>
     <option value="">{words.unset}</option>
     {#each articleCreationOptions[key] as option}
      <option value={option}>{words.options[option]}</option>
     {/each}
    </select>
    {#if key === "aiUsage"}<small>{words.aiNotice}</small>{/if}
   </label>
  {/each}
  {#each ["spoiler", "outdated"] as key}
   {@const enabled = info.editable.includes(key)}
   <label class="field">
    <span>{key === "spoiler" ? words.fields.spoiler : words.fields.outdated}{enabled ? "" : ` · ${words.sourceOnly}`}</span>
    <select disabled={!enabled} value={String(info.values[key] ?? "")} onchange={e => set(key, e.currentTarget.value === "" ? undefined : e.currentTarget.value === "true")}>
     <option value="">{words.unset}</option>
     <option value="true">{words.options.true}</option>
     <option value="false">{words.options.false}</option>
    </select>
   </label>
  {/each}
  <label class="field">
   <span>{words.fields.outdatedThreshold}{thresholdEditable ? "" : ` · ${words.sourceOnly}`}</span>
   <input
    type="number" min="0" step="1" placeholder={words.unset}
    disabled={!thresholdEditable}
    value={String(info.values.outdatedThreshold ?? "")}
    onchange={e => {
     const input = e.currentTarget;
     if (input.reportValidity()) set("outdatedThreshold", input.value === "" ? undefined : input.valueAsNumber);
    }}
   />
  </label>
 </details>
 <details><summary>文章地址</summary><label class="field"><span>路径</span><input value={path} disabled={fixed} placeholder="根据标题自动生成" oninput={e=>onpath(e.currentTarget.value)}/></label>
 <small>{fixed?"首次保存后保留原链接。":"留空时根据标题生成，首次保存后固定。"}</small></details>
 {#if withdrawable&&onwithdraw}
 <details><summary>撤回公开文章</summary>
 <p class="notice">撤回将从公开站点移除这篇文章，但会完整保留后台私有草稿，后续仍可重新修改发布。</p>
 <button type="button" class="soft danger" onclick={onwithdraw}><Icon name="warning" size={16}/>检查并撤回文章</button>
 </details>
 {/if}
 </div>
 <footer>{#if deletable&&ondelete}<button type="button" class="text danger" onclick={ondelete}><Icon name="delete-2" size={16}/>{deleteLabel}</button>{/if}<button class="primary" onclick={onclose}><Icon name="check"/>完成</button></footer>
</dialog>

<style>
footer .danger{margin-right:auto;color:var(--red)}
</style>
