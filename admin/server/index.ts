import { readFile, stat } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { musicPaletteEndpoint } from "../shared/configuration.js";
import { createApi } from "./api.js";
import { body, error, send } from "./api-http.js";
import { createStudioService } from "./api-studio.js";
import { AuthService } from "./auth.js";
import { readConfig } from "./config.js";
import { adminCsp } from "./csp.js";
import { DraftService } from "./drafts.js";
import { productionMedia } from "./media-config.js";
import { extractMusicCover, MusicCoverUrlError } from "./music-palette.js";
import { productionPublishing } from "./publishing-config.js";

const config = readConfig();
const auth = config.ready ? new AuthService(config) : null;
const drafts = config.ready
	? new DraftService(config.contentRoot, config.databaseUrl)
	: null;
const media = drafts
	? productionMedia(config.contentRoot, config.databaseUrl)
	: null;
if (drafts) drafts.managedMedia = media;
const jobs = drafts
	? productionPublishing(
			config.contentRoot,
			config.databaseUrl,
			drafts,
			process.env,
			media,
		)
	: null;
const studio = createStudioService(drafts, config.databaseUrl, media, jobs);
const api = createApi(
	config,
	auth,
	drafts,
	jobs,
	media,
	undefined,
	undefined,
	undefined,
	studio,
);
media?.kick();
jobs?.kick();
const jobTimer = setInterval(() => {
	jobs?.kick();
	media?.kick();
	void jobs?.tickScheduled()?.catch((cause) => {
		if (cause?.code !== "TARGET_NOT_CONFIGURED")
			console.error("post scheduler failed", cause?.code || "POST_SCHEDULER");
	});
	void studio?.tickScheduled()?.catch((cause) => {
		if (cause?.code !== "TARGET_NOT_CONFIGURED")
			console.error(
				"studio scheduler failed",
				cause?.code || "STUDIO_SCHEDULER",
			);
	});
}, 3000);
jobTimer.unref();
const vite =
	process.env.NODE_ENV === "production"
		? null
		: await (async () => {
				const { createServer } = await import("vite");
				const { default: viteConfig } = await import("../vite.config.js");
				return createServer({
					...viteConfig,
					configFile: false,
					server: { middlewareMode: true },
				});
			})();
const dist = resolve(fileURLToPath(new URL("../dist/", import.meta.url)));
async function staticFile(res: ServerResponse, pathname: string) {
	const name = pathname === "/" ? "index.html" : pathname.slice(1);
	const file = resolve(dist, name);
	if (!file.startsWith(`${dist}${sep}`)) {
		res.writeHead(404);
		res.end();
		return;
	}
	try {
		if (!(await stat(file)).isFile()) throw new Error("not file");
		const mime: Record<string, string> = {
			".html": "text/html",
			".js": "text/javascript",
			".css": "text/css",
			".webmanifest": "application/manifest+json",
			".png": "image/png",
			".ttf": "font/ttf",
			".woff2": "font/woff2",
			".webp": "image/webp",
			".svg": "image/svg+xml",
		};
		const contents = await readFile(file);
		res.writeHead(200, {
			"content-type": `${mime[extname(file)] || "application/octet-stream"}; charset=utf-8`,
			"cache-control":
				pathname === "/sw.js" ? "no-cache, no-store" : "no-store",
		});
		res.end(contents);
	} catch {
		res.writeHead(404);
		res.end();
	}
}
async function musicPalette(req: IncomingMessage, res: ServerResponse) {
	if (!auth) return error(res, 503, "NOT_CONFIGURED", "后台服务尚未配置");
	if (req.method !== "POST") return error(res, 405, "METHOD", "请求方法不支持");
	if (req.headers.origin !== config.origin)
		return error(res, 403, "ORIGIN", "请求来源不匹配");
	const cookieName = config.cookieSecure ? "__Host-dc_admin" : "dc_admin_local";
	const cookie = req.headers.cookie
		?.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith(`${cookieName}=`));
	let owner: Awaited<ReturnType<AuthService["verify"]>>;
	try {
		owner = await auth.verify(cookie?.slice(cookieName.length + 1) ?? "");
	} catch {
		return error(res, 503, "AUTH_UPSTREAM", "身份状态暂时无法验证");
	}
	if (!owner) return error(res, 401, "UNAUTHORIZED", "请重新登录");
	let input: Record<string, unknown>;
	try {
		input = await body(req);
	} catch {
		return error(res, 400, "INPUT", "封面请求格式无效");
	}
	try {
		const data = await extractMusicCover(
			input.cover,
			owner.id,
			config.contentRoot,
			media,
		);
		return send(res, 200, { ok: true, data });
	} catch (cause) {
		if (cause instanceof MusicCoverUrlError)
			return error(res, 422, "COVER_URL", cause.message);
		return error(
			res,
			422,
			"COVER_PALETTE",
			"无法为该封面取色，请检查图片是否可读，或更换封面后重试",
		);
	}
}
const server = createServer(async (req, res) => {
	res.setHeader("x-robots-tag", "noindex, nofollow");
	res.setHeader("x-frame-options", "DENY");
	res.setHeader("cache-control", "no-store");
	if (process.env.NODE_ENV === "production") {
		res.setHeader("content-security-policy", adminCsp());
	}
	if (config.cookieSecure)
		res.setHeader("strict-transport-security", "max-age=31536000");
	res.setHeader("referrer-policy", "no-referrer");
	res.setHeader("x-content-type-options", "nosniff");
	if (req.headers.host !== new URL(config.origin).host) {
		res.writeHead(421);
		res.end();
		return;
	}
	const url = new URL(req.url || "/", config.origin);
	if (url.pathname.startsWith("/api/")) {
		try {
			if (url.pathname === musicPaletteEndpoint) await musicPalette(req, res);
			else await api(req, res, url);
		} catch {
			res.writeHead(500, { "content-type": "application/json" });
			res.end(JSON.stringify({ ok: false, error: { code: "SERVER" } }));
		}
		return;
	}
	if (vite) {
		vite.middlewares(req, res, () => {
			res.writeHead(404);
			res.end();
		});
		return;
	}
	await staticFile(res, url.pathname);
});
server.listen(config.port, config.host, () => {
	console.log(
		`管理后台：${config.origin}；配置：${config.ready ? "就绪" : `缺少 ${config.missing.join(", ")}`}；外源同步：${config.ready && config.externalSyncDir ? "已启用" : "只读"}`,
	);
});
const cleanup = setInterval(() => {
	void auth?.cleanup().catch(() => console.error("session cleanup failed"));
}, 60 * 60_000);
cleanup.unref();
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => {
		server.close();
		clearInterval(jobTimer);
		void (async () => {
			await jobs?.close();
			await studio?.close();
			await media?.close();
			await auth?.close();
			await drafts?.close();
			await vite?.close();
		})();
	});
