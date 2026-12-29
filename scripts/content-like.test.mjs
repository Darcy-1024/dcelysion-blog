import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const compile = (name) =>
	ts.transpileModule(
		readFileSync(new URL(`../src/scripts/${name}.ts`, import.meta.url), "utf8"),
		{
			compilerOptions: {
				target: ts.ScriptTarget.ES2022,
				module: ts.ModuleKind.CommonJS,
			},
		},
	).outputText;
const source = compile("content-like");
const authSource = compile("content-like-auth");
const authPageSource = compile("waline-auth-page");
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("Waline login shows only safe, actionable reasons and permits retry", async () => {
	const cases = [
		[
			() => Response.json({ errno: 1000, errmsg: "private detail" }),
			"credentials",
		],
		[() => new Response(null, { status: 401 }), "credentials"],
		[() => new Response(null, { status: 403 }), "rejected"],
		[() => new Response(null, { status: 429 }), "rateLimited"],
		[() => new Response("unavailable", { status: 502 }), "unavailable"],
		[() => new Response("invalid response"), "failed"],
		[() => Promise.reject(new TypeError()), "network"],
		[() => Promise.reject(new DOMException()), "timeout"],
	];
	for (const [respond, reason] of cases) {
		const signal = { aborted: reason === "timeout" };
		const elements = new Map();
		const root = {
			dataset: { server: "https://comments.example" },
			querySelector(selector) {
				if (!elements.has(selector)) {
					const element = Object.assign(new EventTarget(), {
						value: "synthetic",
						dataset: { [reason]: reason },
					});
					elements.set(selector, element);
				}
				return elements.get(selector);
			},
			querySelectorAll: () => [],
		};
		const exports = {};
		vm.runInNewContext(authPageSource, {
			exports,
			require: () => ({ saveWalineUser: assert.fail }),
			URL,
			window: { location: { href: "https://blog.example/auth/waline/" } },
			sessionStorage: { removeItem() {} },
			AbortSignal: { timeout: () => signal },
			fetch: respond,
		});
		exports.initWalineAuthPage(root);
		root.querySelector("[data-auth-form]").dispatchEvent(new Event("submit"));
		await flush();
		assert.equal(root.querySelector("[data-auth-status]").textContent, reason);
		assert.equal(root.querySelector("[data-auth-submit]").disabled, false);
	}
});
function fixture() {
	const registry = new Map();
	const requests = [];
	const confirms = [];
	const storage = () => {
		const map = new Map();
		return {
			getItem: (k) => map.get(k) ?? null,
			setItem: (k, v) => map.set(k, v),
			removeItem: (k) => map.delete(k),
		};
	};
	const localStorage = storage();
	const sessionStorage = storage();
	class Node extends EventTarget {
		dataset = {
			path: "/dynamic/entry/",
			server: "https://comments.example",
			like: "Like",
			liked: "Liked",
			error: "Failed",
			loginPrompt: "Please sign in to like. Sign in now?",
			loginRequired: "Sign in required",
		};
		isConnected = true;
		nodes = new Map();
		attrs = {};
		children = [];
		textContent = "";
		showModal() {
			this.open = true;
		}
		close() {
			this.open = false;
		}
		setAttribute(k, v) {
			this.attrs[k] = v;
		}
		querySelector(k) {
			if (!this.nodes.has(k)) this.nodes.set(k, new Node());
			return this.nodes.get(k);
		}
		replaceChildren(...nodes) {
			this.children = nodes;
		}
		append(...nodes) {
			this.children.push(...nodes);
		}
		remove() {
			this.removed = true;
		}
	}
	const window = new EventTarget();
	Object.assign(window, {
		localStorage,
		sessionStorage,
		frames: [],
		matchMedia: () => ({ matches: false }),
		navigator: { userAgent: "" },
	});
	const popup = {
		closed: false,
		close() {
			this.closed = true;
		},
	};
	let confirmResult = false;
	let blockPopup = false;
	let failure = 0;
	let hold = null;
	let liked = false;
	window.confirm = (text) => {
		confirms.push(text);
		return confirmResult;
	};
	window.open = (url) => {
		window.opened = url;
		return blockPopup ? null : popup;
	};
	const users = [
		{
			id: 1,
			nick: "<img src=x onerror=alert(1)>",
			avatar: "javascript:alert(1)",
		},
		{ id: 2, nick: "Reader", avatar: "https://comments.example/avatar.png" },
	];
	const context = vm.createContext({
		exports: {},
		HTMLElement: Node,
		window,
		localStorage,
		sessionStorage,
		customElements: {
			get: (k) => registry.get(k),
			define: (k, v) => registry.set(k, v),
		},
		document: { createElement: () => new Node() },
		URL,
		Event,
		EventTarget,
		AbortSignal,
		AbortController,
		queueMicrotask,
		setInterval,
		clearInterval,
		setTimeout,
		clearTimeout,
		StorageEvent: class extends Event {
			constructor(type, options) {
				super(type);
				Object.assign(this, options);
			}
		},
		fetch: async (url, options) => {
			requests.push({ url, options });
			if (failure) return { ok: false, status: failure };
			if (options.method === "POST") {
				assert.equal(options.headers.Authorization, "Bearer valid-token");
				const body = JSON.parse(options.body);
				assert.equal(body.path, "/dynamic/entry");
				assert.equal(typeof body.liked, "boolean");
				if (hold) await hold;
				liked = body.liked;
			}
			const offset = Number(url.searchParams.get("offset") || 0);
			return {
				ok: true,
				status: 200,
				json: async () => ({
					errno: 0,
					data: {
						count: liked ? 3 : 2,
						liked,
						users: offset ? [users[1]] : [users[0]],
						hasMore: !offset,
						nextOffset: offset ? null : 20,
					},
				}),
			};
		},
	});
	vm.runInContext(authSource, context);
	const auth = context.exports;
	context.exports = {};
	context.require = (name) => {
		if (name === "../i18n/i18nKey") return { default: {} };
		if (name === "../i18n/translation") return { i18n: (key) => key };
		assert.equal(name, "./content-like-auth");
		return auth;
	};
	vm.runInContext(source, context);
	context.exports.registerContentLike();
	const make = () => {
		const el = new (registry.get("content-like"))();
		el.connectedCallback();
		return el;
	};
	return {
		make,
		auth,
		window,
		popup,
		requests,
		confirms,
		localStorage,
		sessionStorage,
		signed() {
			localStorage.setItem(
				"WALINE_USER",
				JSON.stringify({ token: "valid-token" }),
			);
		},
		confirm(v) {
			confirmResult = v;
		},
		fail(code) {
			failure = code;
		},
		block() {
			blockPopup = true;
		},
		hold() {
			let release;
			hold = new Promise((r) => (release = r));
			return release;
		},
		message(
			origin = "https://comments.example",
			sender = popup,
			remember = true,
		) {
			const e = new Event("message");
			Object.assign(e, {
				origin,
				source: sender,
				data: {
					type: "userInfo",
					data: { token: "valid-token", remember, nick: "Reader" },
				},
			});
			window.dispatchEvent(e);
		},
	};
}
const click = (el, selector = "[data-like-toggle]") =>
	el.querySelector(selector).dispatchEvent(new Event("click"));
const postCount = (f) =>
	f.requests.filter((r) => r.options.method === "POST").length;
test("anonymous click shows login prompt without POST, including failed API", async () => {
	const f = fixture();
	f.fail(503);
	const el = f.make();
	await flush();
	click(el);
	await flush();
	assert.equal(el.querySelector("[data-like-dialog]").open, true);
	click(el, "[data-like-cancel]");
	assert.equal(el.querySelector("[data-like-dialog]").open, false);
	assert.equal(postCount(f), 0);
	assert.equal(f.window.opened, undefined);
	el.isConnected = false;
	el.disconnectedCallback();
});
test("login rejects wrong origin/source, accepts owned popup; login never auto-likes", async () => {
	const f = fixture();
	const el = f.make();
	await flush();
	click(el);
	assert.equal(el.querySelector("[data-like-dialog]").open, true);
	click(el, "[data-like-login]");
	assert.equal(f.window.opened, "https://comments.example/ui/login?lng=zh-CN");
	f.message("https://evil.example");
	f.message("https://comments.example", {});
	assert.equal(f.auth.getLikeToken(), "");
	assert.equal(postCount(f), 0);
	f.message();
	await flush();
	assert.equal(f.auth.getLikeToken(), "valid-token");
	assert.equal(f.popup.closed, true);
	assert.equal(postCount(f), 0);
	click(el);
	await flush();
	assert.equal(postCount(f), 1);
	assert.equal(
		el.querySelector("[data-like-toggle]").attrs["aria-pressed"],
		"true",
	);
	el.isConnected = false;
	el.disconnectedCallback();
});
test("signed likes/cancellation are boolean writes; duplicate clicks stay locked; remount uses server state", async () => {
	const f = fixture();
	f.signed();
	const el = f.make();
	await flush();
	const release = f.hold();
	click(el);
	click(el);
	assert.equal(postCount(f), 1);
	release();
	await flush();
	assert.equal(el.querySelector("[data-count]").textContent, "3");
	click(el);
	await flush();
	assert.equal(el.querySelector("[data-count]").textContent, "2");
	el.isConnected = false;
	el.disconnectedCallback();
	click(el);
	assert.equal(postCount(f), 2);
	const next = f.make();
	await flush();
	assert.equal(
		next.querySelector("[data-like-toggle]").attrs["aria-pressed"],
		"false",
	);
	next.disconnectedCallback();
});
test("nickname is text, unsafe avatar falls back, pagination appends and hides more", async () => {
	const f = fixture();
	const el = f.make();
	await flush();
	let rows = el.querySelector("[data-like-users]").children;
	assert.equal(rows[0].children[1].textContent, "<img src=x onerror=alert(1)>");
	assert.equal(rows[0].children[0].children.length, 0);
	click(el, "[data-like-more]");
	await flush();
	rows = el.querySelector("[data-like-users]").children;
	assert.equal(rows.length, 2);
	assert.equal(
		rows[1].children[0].children[0].src,
		"https://comments.example/avatar.png",
	);
	assert.equal(el.querySelector("[data-like-more]").hidden, true);
	el.disconnectedCallback();
});
test("401 clears expired session, later anonymous click asks login and does not write", async () => {
	const f = fixture();
	f.signed();
	const el = f.make();
	await flush();
	f.fail(401);
	click(el);
	await flush();
	assert.equal(f.auth.getLikeToken(), "");
	const before = postCount(f);
	click(el);
	await flush();
	assert.equal(el.querySelector("[data-like-dialog]").open, true);
	assert.equal(postCount(f), before);
	el.disconnectedCallback();
});
test("popup blocked/abort resolves safely and removes message listener", async () => {
	const f = fixture();
	const c = new AbortController();
	const pending = f.auth.loginForLike(
		"https://comments.example",
		"zh-CN",
		c.signal,
	);
	c.abort();
	assert.equal(await pending, "cancelled");
	f.message();
	assert.equal(f.auth.getLikeToken(), "");
	f.block();
	assert.equal(
		await f.auth.loginForLike(
			"https://comments.example",
			"zh-CN",
			new AbortController().signal,
		),
		"blocked",
	);
});
test("current Waline account wins over an older session; expiry does not clear a newer account", () => {
	const f = fixture();
	f.sessionStorage.setItem(
		"WALINE_USER",
		JSON.stringify({ token: "old-token" }),
	);
	f.signed();
	assert.equal(f.auth.getLikeToken(), "valid-token");
	f.auth.clearLikeToken("old-token");
	assert.equal(f.auth.getLikeToken(), "valid-token");
});

test("temporary like login updates Waline's localStorage listener without persisting the account", async () => {
	const f = fixture();
	let commentUser = {};
	f.window.addEventListener("storage", (event) => {
		// Contract used by the installed Waline client's VueUse useStorage.
		if (event.storageArea === f.localStorage && event.key === "WALINE_USER")
			commentUser = JSON.parse(event.newValue);
	});
	const pending = f.auth.loginForLike(
		"https://comments.example",
		"zh-CN",
		new AbortController().signal,
	);
	f.message("https://comments.example", f.popup, false);
	assert.equal(await pending, "success");
	assert.equal(commentUser.token, "valid-token");
	assert.equal(f.localStorage.getItem("WALINE_USER"), null);
	assert.equal(
		JSON.parse(f.sessionStorage.getItem("WALINE_USER")).token,
		"valid-token",
	);
	f.auth.clearLikeToken("valid-token");
	assert.deepEqual(commentUser, {});
	assert.equal(f.auth.getLikeToken(), "");
});

test("comment mount restores a temporary login after reload and Swup replacement", async () => {
	const f = fixture();
	f.sessionStorage.setItem(
		"WALINE_USER",
		JSON.stringify({ token: "session-token" }),
	);
	const mount = new EventTarget();
	mount.dataset = {
		walineConfig: JSON.stringify({ serverURL: "https://comments.example" }),
	};
	const document = new EventTarget();
	document.documentElement = { lang: "zh-CN" };
	document.querySelector = () => mount;
	f.window.location = { search: "", pathname: "/dynamic/entry/" };
	const hooks = new Map();
	f.window.swup = {
		hooks: {
			before: (name, handler) => hooks.set(name, handler),
			on: (name, handler) => hooks.set(name, handler),
		},
	};
	let commentUser = {};
	let mounts = 0;
	f.window.addEventListener("storage", (event) => {
		if (event.storageArea === f.localStorage && event.key === "WALINE_USER")
			commentUser = JSON.parse(event.newValue);
	});
	const context = vm.createContext({
		exports: {},
		window: f.window,
		document,
		URLSearchParams,
		queueMicrotask,
		console,
		require(name) {
			if (name === "./content-like-auth") return f.auth;
			if (name === "./waline-login") {
				const loginContext = vm.createContext({
					exports: {},
					AbortController,
					console,
					require: () => f.auth,
				});
				vm.runInContext(compile("waline-login"), loginContext);
				return loginContext.exports;
			}
			if (name === "./waline-image-upload") {
				return { createWalineImageUploader: () => async () => "" };
			}
			if (name === "@waline/client/style") return {};
			assert.equal(name, "@waline/client");
			return {
				init() {
					mounts += 1;
					return { destroy() {}, update() {} };
				},
			};
		},
	});
	vm.runInContext(compile("waline-init"), context);
	context.exports.registerWaline();
	await flush();
	assert.equal(commentUser.token, "session-token");
	f.window.dispatchEvent(new Event("pagehide"));
	commentUser = {};
	f.window.dispatchEvent(new Event("pageshow"));
	await flush();
	assert.equal(mounts, 2);
	assert.equal(commentUser.token, "session-token");
	hooks.get("content:replace")();
	commentUser = {};
	hooks.get("page:view")();
	await flush();
	assert.equal(mounts, 3);
	assert.equal(commentUser.token, "session-token");
	assert.equal(f.localStorage.getItem("WALINE_USER"), null);
});
