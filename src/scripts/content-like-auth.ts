const USER_KEY = "WALINE_USER";
const AUTH_PATH = "/auth/waline/";
const RETURN_KEY = "DC_WALINE_AUTH_RETURN";
const RETURN_TTL = 30 * 60 * 1000;
export const LIKE_AUTH_EVENT = "content-like-auth";

export type LoginResult =
	| "success"
	| "redirected"
	| "blocked"
	| "cancelled"
	| "timeout"
	| "failed";

export interface DynamicAuthReturn {
	path?: string;
	cardId: string;
	page: number;
	year: string;
	search: string;
	topic?: string;
}

interface AuthReturn {
	returnTo: string;
	createdAt: number;
	dynamic?: DynamicAuthReturn;
	returning?: boolean;
}

type LoginHost = (
	server: string,
	lang: string,
	path?: string,
) => Promise<LoginResult>;
type AuthWindow = Window & { dcWalineLogin?: LoginHost };
let captureDynamic:
	| ((path: string) => DynamicAuthReturn | undefined)
	| undefined;

function readUser(storage: Storage): string | null {
	try {
		const raw = storage.getItem(USER_KEY);
		const user = JSON.parse(raw || "null");
		return typeof user?.token === "string" && user.token ? raw : null;
	} catch {
		return null;
	}
}

export function getLikeToken(): string {
	const raw = readUser(window.localStorage) ?? readUser(window.sessionStorage);
	return raw ? JSON.parse(raw).token : "";
}

// Waline listens to localStorage events, even for temporary logins.
export function syncWalineAuth(target: Window = window): void {
	const value =
		readUser(target.localStorage) ?? readUser(target.sessionStorage) ?? "{}";
	target.dispatchEvent(
		new StorageEvent("storage", {
			key: USER_KEY,
			newValue: value,
			storageArea: target.localStorage,
		}),
	);
}

function isSameOrigin(target: Window): boolean {
	try {
		return (
			target === window || target.location.origin === window.location.origin
		);
	} catch {
		return false;
	}
}

export function broadcastWalineAuth(): void {
	const visit = (target: Window) => {
		if (!isSameOrigin(target)) return;
		syncWalineAuth(target);
		target.dispatchEvent(new Event(LIKE_AUTH_EVENT));
		for (let index = 0; index < target.frames.length; index++)
			visit(target.frames[index]);
	};
	const top = window.top;
	visit(top && isSameOrigin(top) ? top : window);
}

export function clearLikeToken(token: string): void {
	if (!token) return;
	let changed = false;
	for (const storage of [sessionStorage, localStorage]) {
		const raw = readUser(storage);
		if (raw && JSON.parse(raw).token === token) {
			storage.removeItem(USER_KEY);
			changed = true;
		}
	}
	if (changed) broadcastWalineAuth();
}

export function saveWalineUser(
	user: Record<string, unknown>,
	remember: boolean,
): void {
	const storage = remember ? localStorage : sessionStorage;
	const otherStorage = remember ? sessionStorage : localStorage;
	// Do not persist server-only fields such as the two-factor secret.
	const { token, display_name, email, url, avatar, objectId, type } = user;
	storage.setItem(
		USER_KEY,
		JSON.stringify({
			token,
			display_name,
			email,
			url,
			avatar,
			objectId,
			type,
			remember,
		}),
	);
	otherStorage.removeItem(USER_KEY);
	broadcastWalineAuth();
}

function safeReturnTo(value: unknown): string | null {
	if (
		typeof value !== "string" ||
		!value.startsWith("/") ||
		value.startsWith("//") ||
		value.includes("\\")
	)
		return null;
	try {
		const url = new URL(value, window.location.origin);
		const path = decodeURIComponent(url.pathname)
			.replace(/\/+$/, "")
			.toLowerCase();
		if (
			url.origin !== window.location.origin ||
			url.pathname.startsWith("//") ||
			path === "/auth/waline" ||
			path === "/dynamic/comments"
		)
			return null;
		return url.pathname + url.search + url.hash;
	} catch {
		return null;
	}
}

function readAuthReturn(): AuthReturn | null {
	const raw = sessionStorage.getItem(RETURN_KEY);
	if (!raw) return null;
	let entry: AuthReturn;
	try {
		entry = JSON.parse(raw);
		const returnTo = safeReturnTo(entry.returnTo);
		const age = Date.now() - entry.createdAt;
		if (returnTo && Number.isFinite(age) && age >= 0 && age <= RETURN_TTL)
			return { ...entry, returnTo };
	} catch {
		// Discard malformed session data.
	}
	sessionStorage.removeItem(RETURN_KEY);
	return null;
}

export function returnFromWalineAuth(): void {
	const entry = readAuthReturn();
	if (entry?.dynamic)
		sessionStorage.setItem(
			RETURN_KEY,
			JSON.stringify({ ...entry, returning: true }),
		);
	else sessionStorage.removeItem(RETURN_KEY);
	window.location.replace(entry?.returnTo ?? "/");
}

export function consumeDynamicAuthReturn(): DynamicAuthReturn | undefined {
	const entry = readAuthReturn();
	const { pathname, search, hash } = window.location;
	if (!entry?.returning || entry.returnTo !== pathname + search + hash) return;
	sessionStorage.removeItem(RETURN_KEY);
	return entry.dynamic;
}

function redirectForLogin(path?: string): LoginResult {
	const { pathname, search, hash } = window.location;
	const entry: AuthReturn = {
		returnTo: safeReturnTo(pathname + search + hash) ?? "/",
		createdAt: Date.now(),
		dynamic: path ? captureDynamic?.(path) : undefined,
	};
	try {
		sessionStorage.setItem(RETURN_KEY, JSON.stringify(entry));
		window.top?.location.assign(AUTH_PATH);
		return "redirected";
	} catch {
		return "blocked";
	}
}

export function registerWalineLoginHost(
	capture: (path: string) => DynamicAuthReturn | undefined,
): void {
	captureDynamic = capture;
	(window as AuthWindow).dcWalineLogin = (server, lang, path) =>
		startLogin(server, lang, undefined, path);
}

export function loginForLike(
	server: string,
	lang: string,
	signal: AbortSignal,
	path?: string,
): Promise<LoginResult> {
	if (signal.aborted) return Promise.resolve("cancelled");
	const top = window.top;
	if (top && top !== window) {
		const host = isSameOrigin(top)
			? (top as AuthWindow).dcWalineLogin
			: undefined;
		// The top owns the popup even if the requesting iframe is removed.
		return host?.(server, lang, path) ?? Promise.resolve("blocked");
	}
	return startLogin(server, lang, signal, path);
}

function startLogin(
	server: string,
	lang: string,
	signal?: AbortSignal,
	path?: string,
): Promise<LoginResult> {
	if (
		window.matchMedia("(pointer: coarse)").matches ||
		/Android|iPhone|iPad|iPod|Mobile/i.test(window.navigator.userAgent)
	)
		return Promise.resolve(redirectForLogin(path));

	const url = new URL(`${server.replace(/\/$/, "")}/ui/login`);
	url.searchParams.set("lng", lang);
	const popup = window.open(
		url.href,
		"_blank",
		"width=800,height=640,scrollbars=yes,resizable=yes",
	);
	if (!popup) return Promise.resolve("blocked");
	return new Promise((resolve) => {
		const finish = (result: LoginResult) => {
			window.removeEventListener("message", onMessage);
			signal?.removeEventListener("abort", onAbort);
			clearInterval(closedTimer);
			clearTimeout(expiryTimer);
			if (!popup.closed) popup.close();
			resolve(result);
		};
		const onAbort = () => finish("cancelled");
		const onMessage = (event: MessageEvent) => {
			if (
				event.origin !== url.origin ||
				event.source !== popup ||
				event.data?.type !== "userInfo"
			)
				return;
			const user = event.data.data;
			if (
				typeof user?.token !== "string" ||
				!user.token ||
				user.token.length > 16384
			)
				return;
			// Sync may remount the requesting comment box and abort its listeners.
			signal?.removeEventListener("abort", onAbort);
			try {
				saveWalineUser(user, user.remember === true);
			} catch {
				finish("failed");
				return;
			}
			finish("success");
		};
		const closedTimer = setInterval(() => {
			if (popup.closed) finish("cancelled");
		}, 500);
		const expiryTimer = setTimeout(() => finish("timeout"), 300000);
		window.addEventListener("message", onMessage);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
