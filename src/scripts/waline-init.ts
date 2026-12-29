import {
	init,
	type WalineInitOptions,
	type WalineInstance,
} from "@waline/client";
import "@waline/client/style";
import {
	broadcastWalineAuth,
	getLikeToken,
	LIKE_AUTH_EVENT,
	syncWalineAuth,
} from "./content-like-auth";
import { createWalineImageUploader } from "./waline-image-upload";
import { bindWalineLogin } from "./waline-login";

type WalineOptions = Omit<WalineInitOptions, "el">;

let instance: WalineInstance | null = null;
let instanceElement: HTMLElement | null = null;
let listenersInstalled = false;
let hookedSwup: Window["swup"] | null = null;
let scheduleToken = 0;
let currentOptionsKey: string | null = null;
let unbindLogin: (() => void) | null = null;
let currentToken = "";

function normalizePath(path: string): string {
	return path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;
}

function getCurrentPath(configuredPath: string | undefined): string {
	const requestedPath = new URLSearchParams(window.location.search).get("path");
	if (requestedPath) return requestedPath;
	return normalizePath(configuredPath || window.location.pathname);
}

function getMountOptions(mountElement: HTMLElement): WalineOptions | null {
	const serializedConfig = mountElement.dataset.walineConfig;
	if (!serializedConfig) return null;

	try {
		const config = JSON.parse(serializedConfig) as WalineOptions;
		return { ...config, path: getCurrentPath(config.path) };
	} catch (error) {
		console.error("[Waline] Failed to parse configuration:", error);
		return null;
	}
}

function destroyWaline(): void {
	scheduleToken += 1;
	unbindLogin?.();
	unbindLogin = null;
	instance?.destroy();
	instance = null;
	instanceElement = null;
	currentOptionsKey = null;
}

function handleLogout(): void {
	// Waline itself refreshes the source instance on logout.
	currentToken = getLikeToken();
	broadcastWalineAuth();
}

function mountWaline(): void {
	const mountElement = document.querySelector<HTMLElement>(
		"#waline[data-waline-config]",
	);

	if (!mountElement) {
		destroyWaline();
		return;
	}

	const options = getMountOptions(mountElement);
	if (!options) {
		destroyWaline();
		return;
	}

	try {
		const optionsKey = JSON.stringify(options);
		const imageUploader = createWalineImageUploader(options.serverURL);
		if (instance && instanceElement === mountElement) {
			if (currentOptionsKey !== optionsKey) {
				instance.update({ ...options, imageUploader });
				unbindLogin?.();
				unbindLogin = bindWalineLogin(
					mountElement,
					options.serverURL,
					options.lang || document.documentElement.lang || "en",
					options.path,
					handleLogout,
				);
				currentOptionsKey = optionsKey;
			}
			return;
		}

		destroyWaline();
		currentToken = getLikeToken();
		syncWalineAuth();
		instance = init({ ...options, imageUploader, el: mountElement });
		if (instance) {
			unbindLogin = bindWalineLogin(
				mountElement,
				options.serverURL,
				options.lang || document.documentElement.lang || "en",
				options.path,
				handleLogout,
			);
			instanceElement = mountElement;
			currentOptionsKey = optionsKey;
		}
	} catch (error) {
		instance = null;
		instanceElement = null;
		currentOptionsKey = null;
		console.error("[Waline] Failed to initialize:", error);
	}
}

function refreshIdentity(): void {
	if (!instance || getLikeToken() === currentToken) return;
	const status = instanceElement?.parentElement?.querySelector(
		"[data-waline-login-status]",
	);
	if (status) status.textContent = "";
	// The Waline instance only reloads comments on a path or server change.
	destroyWaline();
	mountWaline();
}

function handleStorage(event: StorageEvent): void {
	if (event.isTrusted && event.key === "WALINE_USER") {
		syncWalineAuth();
		refreshIdentity();
	}
}

function scheduleMount(): void {
	const token = ++scheduleToken;
	queueMicrotask(() => {
		if (token === scheduleToken) mountWaline();
	});
}

function attachSwupHooks(): void {
	const { swup } = window;
	if (!swup?.hooks || swup === hookedSwup) return;

	hookedSwup = swup;
	swup.hooks.before("content:replace", destroyWaline);
	swup.hooks.on("page:view", scheduleMount);
}

function handleSwupEnable(): void {
	attachSwupHooks();
	scheduleMount();
}

export function registerWaline(): void {
	if (!listenersInstalled) {
		listenersInstalled = true;
		document.addEventListener("swup:enable", handleSwupEnable);
		document.addEventListener("astro:page-load", scheduleMount);
		window.addEventListener("pagehide", (event) => {
			if (!event.persisted) destroyWaline();
		});
		window.addEventListener("pageshow", () => {
			refreshIdentity();
			scheduleMount();
		});
		window.addEventListener("storage", handleStorage);
		window.addEventListener(LIKE_AUTH_EVENT, refreshIdentity);
	}

	attachSwupHooks();
	scheduleMount();
}
