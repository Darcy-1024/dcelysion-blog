import { loginForLike } from "./content-like-auth";

export function bindWalineLogin(
	mount: HTMLElement,
	server: string,
	lang: string,
	path?: string,
	onLogout?: () => void,
): () => void {
	let pending: AbortController | null = null;
	const status = mount.parentElement?.querySelector<HTMLElement>(
		"[data-waline-login-status]",
	);
	const handleClick = (event: MouseEvent) => {
		if (!(event.target instanceof Element)) return;
		if (event.target.closest("button.wl-logout-btn")) {
			if (onLogout) queueMicrotask(onLogout);
			return;
		}
		const button = event.target.closest<HTMLButtonElement>(
			'.wl-footer .wl-info > button.wl-btn[type="button"]',
		);
		if (!button || !mount.contains(button)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		if (pending) return;
		const controller = new AbortController();
		pending = controller;
		if (status) status.textContent = "";
		void loginForLike(server, lang, controller.signal, path)
			.then((result) => {
				if (!controller.signal.aborted && status)
					status.textContent = status.dataset[result] ?? "";
			})
			.finally(() => {
				if (pending === controller) pending = null;
			});
	};
	mount.addEventListener("click", handleClick, true);
	return () => {
		mount.removeEventListener("click", handleClick, true);
		pending?.abort();
	};
}
