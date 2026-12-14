import { mount } from "svelte";
import "./icons";
const target = document.getElementById("app");
if (!target) throw new Error("后台入口不存在");
async function start(root: HTMLElement) {
	if (new URLSearchParams(location.search).get("legacy") === "1") {
		await import("./style.css");
		await import("./theme.css");
		const { default: Legacy } = await import("./App.svelte");
		mount(Legacy, { target: root });
	} else {
		const { default: Workspace } = await import("./Workspace.svelte");
		mount(Workspace, { target: root });
	}
}
void start(target);
