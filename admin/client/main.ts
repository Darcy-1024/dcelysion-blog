import { mount } from "svelte";
import "./icons";
const target = document.getElementById("app");
if (!target) throw new Error("后台入口不存在");
async function start(root: HTMLElement) {
	const params = new URLSearchParams(location.search);
	if (params.get("studio-preview") === "1") {
		const { default: DynamicStudio } = await import("./DynamicStudio.svelte");
		mount(DynamicStudio, { target: root });
	} else if (params.get("legacy") === "1") {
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
