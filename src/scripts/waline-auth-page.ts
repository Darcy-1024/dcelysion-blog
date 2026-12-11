import { returnFromWalineAuth, saveWalineUser } from "./content-like-auth";

const OAUTH_KEY = "DC_WALINE_AUTH_OAUTH";

export function initWalineAuthPage(root: HTMLElement): void {
	const callback = new URL(window.location.href);
	const token = callback.searchParams.get("token");
	const nonce = callback.searchParams.get("dc_oauth");
	if (token !== null) {
		callback.searchParams.delete("token");
		callback.searchParams.delete("dc_oauth");
		history.replaceState(history.state, "", callback);
	}

	const server = (root.dataset.server as string).replace(/\/$/, "");
	const form = root.querySelector("[data-auth-form]") as HTMLFormElement;
	const email = root.querySelector("[data-auth-email]") as HTMLInputElement;
	const password = root.querySelector(
		"[data-auth-password]",
	) as HTMLInputElement;
	const code = root.querySelector<HTMLInputElement>("[data-auth-code]");
	const remember = root.querySelector(
		"[data-auth-remember]",
	) as HTMLInputElement;
	const submit = root.querySelector("[data-auth-submit]") as HTMLButtonElement;
	const status = root.querySelector("[data-auth-status]") as HTMLElement;
	const back = root.querySelector("[data-auth-back]") as HTMLElement;
	let busy = false;

	async function authenticate(
		request: RequestInit,
		persistent: boolean,
		bearer?: string,
	) {
		busy = true;
		submit.disabled = true;
		status.textContent = status.dataset.pending ?? "";
		const signal = AbortSignal.timeout(10000);
		try {
			let response: Response;
			try {
				response = await fetch(`${server}/api/token`, {
					...request,
					cache: "no-store",
					redirect: "error",
					signal,
				});
			} catch {
				status.textContent =
					(signal.aborted ? status.dataset.timeout : status.dataset.network) ??
					"";
				return;
			}
			if (response.status === 429) {
				status.textContent = status.dataset.rateLimited ?? "";
				return;
			}
			if (response.status >= 500) {
				status.textContent = status.dataset.unavailable ?? "";
				return;
			}
			if (!response.ok) {
				status.textContent =
					(!bearer && response.status === 401
						? status.dataset.credentials
						: status.dataset.rejected) ?? "";
				return;
			}
			const result = await response.json();
			if (typeof result?.errno === "number" && result.errno !== 0) {
				status.textContent =
					(bearer ? status.dataset.rejected : status.dataset.credentials) ?? "";
				return;
			}
			const user = result?.data;
			const verified = bearer
				? user?.objectId != null
				: typeof user?.token === "string" && user.token;
			if (result?.errno !== 0 || !verified)
				throw new Error("Invalid Waline response");
			saveWalineUser({ ...user, token: bearer ?? user.token }, persistent);
			returnFromWalineAuth();
		} catch {
			status.textContent =
				(signal.aborted ? status.dataset.timeout : status.dataset.failed) ?? "";
		} finally {
			busy = false;
			submit.disabled = false;
		}
	}

	form.addEventListener("submit", (event) => {
		event.preventDefault();
		if (busy) return;
		sessionStorage.removeItem(OAUTH_KEY);
		void authenticate(
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					email: email.value.trim(),
					password: password.value,
					code: code?.value.trim() ?? "",
				}),
			},
			remember.checked,
		);
	});
	back.addEventListener("click", (event) => {
		event.preventDefault();
		if (busy) return;
		sessionStorage.removeItem(OAUTH_KEY);
		returnFromWalineAuth();
	});
	for (const provider of root.querySelectorAll<HTMLElement>(
		"[data-auth-oauth]",
	)) {
		provider.addEventListener("click", (event) => {
			event.preventDefault();
			if (busy) return;
			const state = crypto.randomUUID();
			sessionStorage.setItem(
				OAUTH_KEY,
				(remember.checked ? "1:" : "0:") + state,
			);
			const redirect = new URL(callback.pathname, callback.origin);
			redirect.searchParams.set("dc_oauth", state);
			const oauth = new URL(`${server}/api/oauth`);
			oauth.searchParams.set("type", provider.dataset.authOauth as string);
			oauth.searchParams.set("redirect", redirect.href);
			window.location.assign(oauth.href);
		});
	}
	if (token !== null) {
		const flow = sessionStorage.getItem(OAUTH_KEY);
		sessionStorage.removeItem(OAUTH_KEY);
		// A valid bearer alone must not let an unsolicited link sign the reader into another account.
		if (!token || !nonce || flow?.slice(2) !== nonce) {
			status.textContent = status.dataset.rejected ?? "";
			return;
		}
		void authenticate(
			{
				method: "GET",
				headers: { Authorization: `Bearer ${token}` },
			},
			flow.startsWith("1:"),
			token,
		);
	}
}
