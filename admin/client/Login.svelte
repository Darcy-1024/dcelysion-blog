<script lang="ts">
import { tick } from "svelte";
import { request, message } from "./request";
import ThemeButton from "./ThemeButton.svelte";
import Icon from "./Icon.svelte";
export let logo: string;
export let dark: boolean;
export let toggle: () => void;
export let requireTotp = false;
export let expired = false;
export let onlogin: (user: { id: number; name: string }) => void;
let identity = "",
	password = "",
	code = "",
	error = "",
	busy = false,
	second = false;
let otp: HTMLInputElement;
async function login(event: SubmitEvent) {
	event.preventDefault();
	if (busy) return;
	if (!second && requireTotp) {
		second = true;
		await tick();
		otp.focus();
		return;
	}
	error = "";
	busy = true;
	try {
		const user = await request<{ id: number; name: string }>("/api/login", {
			identity,
			password,
			code,
		});
		password = code = "";
		onlogin(user);
	} catch (cause) {
		error = message(cause);
		code = "";
		otp?.focus();
	} finally {
		busy = false;
	}
}
</script>
<div class="signin">
 <div class="theme"><ThemeButton {dark} {toggle}/></div>
 <form class="loginbox card" onsubmit={login}>
 <img class="wordmark" src={logo} alt="DcElysion"/>
 <h1>{second?"二步验证":expired?"重新登录":"登录管理后台"}</h1>
 <p>{expired?"会话已过期，登录后继续当前操作。":second?"输入验证器中的动态验证码。":"使用管理员账号继续。"}</p>
 {#if !second}
 <label class="field"><span>邮箱或昵称</span><input autocomplete="username" required maxlength="255" bind:value={identity}/></label>
 <label class="field"><span>密码</span><input autocomplete="current-password" type="password" required maxlength="1024" bind:value={password}/></label>
 {/if}
 {#if second||!requireTotp}
 <label class="field"><span>{second?"二步验证码":"二步验证码（如已启用）"}</span><input bind:this={otp} autocomplete="one-time-code" inputmode="numeric" maxlength="16" required={second} bind:value={code}/></label>
 {/if}
 {#if error}<div class="error" role="alert"><Icon name="warning"/>{error}</div>{/if}
 <button class="primary" disabled={busy}>{busy?"正在验证…":second?"验证并登录":requireTotp?"下一步":"登录"}</button>
 {#if second}<button type="button" class="plain" disabled={busy} onclick={()=>{second=false;error=code=""}}>返回登录</button>{/if}
 </form>
</div>
