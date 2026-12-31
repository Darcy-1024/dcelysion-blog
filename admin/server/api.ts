import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { posix as posixPath } from "node:path";
import {
	configurationPaths,
	parseConfiguration,
} from "../shared/configuration.js";
import {
	AnalyticsInputError,
	AnalyticsService,
	analyticsSettings,
} from "./analytics.js";
import { handleDrafts } from "./api-drafts.js";
import {
	handleExternalSync,
	handleExternalSyncStatus,
} from "./api-external-sync.js";
import { body, error, send } from "./api-http.js";
import { handleManagement } from "./api-management.js";
import { handleMedia } from "./api-media.js";
import { handlePublishing } from "./api-publishing.js";
import { createStudioService, handleStudio } from "./api-studio.js";
import { articles } from "./articles.js";
import type { AuthService } from "./auth.js";
import type { AdminConfig } from "./config.js";
import {
	type ContentQuery,
	dynamicMediaDirectory,
	dynamicMediaType,
	listContent,
} from "./content.js";
import { controlledPath, DraftError, type DraftService } from "./drafts.js";
import { safeFile } from "./executor.js";
import type { JobService } from "./jobs.js";
import { ManagementService } from "./management.js";
import type { MediaService } from "./media.js";
import { OverviewService } from "./overview.js";
import { inspectFriend, siteDefaults } from "./site-settings.js";
import { releaseReader } from "./verified.js";

export function createApi(
	config: AdminConfig,
	auth: AuthService | null,
	drafts: DraftService | null,
	jobs: JobService | null = null,
	media: MediaService | null = null,
	management: ManagementService | null = auth
		? new ManagementService(config, auth)
		: null,
	analytics: AnalyticsService = new AnalyticsService(
		analyticsSettings(),
		config.contentRoot,
	),
	overview: OverviewService = new OverviewService(
		config.contentRoot,
		drafts,
		management,
	),
	studio = createStudioService(drafts, config.databaseUrl, media),
) {
	const verified = releaseReader(config.contentRoot, config.verifiedMount);
	const cookieName = config.cookieSecure ? "__Host-dc_admin" : "dc_admin_local";
	const attempts = new Map<string, { count: number; until: number }>();
	function cookie(req: IncomingMessage) {
		const part = (req.headers.cookie || "")
			.split(";")
			.map((entry) => entry.trim())
			.find((entry) => entry.startsWith(`${cookieName}=`));
		return part?.slice(cookieName.length + 1) || "";
	}
	function setCookie(res: ServerResponse, value: string, maxAge: number) {
		res.setHeader(
			"set-cookie",
			`${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.cookieSecure ? "; Secure" : ""}`,
		);
	}
	function rateKey(req: IncomingMessage, identity: string) {
		return createHash("sha256")
			.update(
				`${req.socket.remoteAddress || "unknown"}\0${identity.toLocaleLowerCase()}`,
			)
			.digest("hex");
	}
	function allowLogin(key: string) {
		const now = Date.now();
		for (const [entry, value] of attempts)
			if (value.until < now) attempts.delete(entry);
		if (attempts.size >= 10000 && !attempts.has(key)) return false;
		const row = attempts.get(key);
		if (!row || row.until < now) {
			attempts.set(key, { count: 1, until: now + 15 * 60_000 });
			return true;
		}
		row.count++;
		return row.count <= 5;
	}
	function parseQuery(url: URL): ContentQuery {
		const kind = url.pathname.endsWith("/posts") ? "posts" : "dynamic";
		const status = url.searchParams.get("status") || "all";
		const page = Number(url.searchParams.get("page") || 1);
		const pageSize = Number(url.searchParams.get("pageSize") || 15);
		const search = url.searchParams.get("search") || "";
		const slugs = url.searchParams.getAll("slug");
		const selectedSlugs = url.searchParams.getAll("selectedSlug");
		const hasPhotosParam = url.searchParams.get("hasPhotos");
		if (
			!["all", "published", "draft"].includes(status) ||
			(hasPhotosParam !== null &&
				!["1", "true", "0", "false"].includes(hasPhotosParam)) ||
			!Number.isSafeInteger(page) ||
			page < 1 ||
			!Number.isSafeInteger(pageSize) ||
			pageSize < 1 ||
			pageSize > 50 ||
			search.length > 150 ||
			slugs.length > 50 ||
			[...slugs, ...selectedSlugs].some((slug) => !slug || slug.length > 200)
		)
			throw new Error("筛选参数无效");
		return {
			kind,
			status: status as ContentQuery["status"],
			page,
			pageSize,
			slugs,
			selectedSlugs,
			search,
			...(hasPhotosParam === "1" || hasPhotosParam === "true"
				? { hasPhotos: true }
				: {}),
		};
	}
	async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
		if (url.pathname === "/api/status" && req.method === "GET") {
			return send(res, 200, {
				ok: true,
				data: {
					configured: config.ready,
					requireTotp: !!config.requireTotp,
					missing: config.missing,
					blogOrigin: config.blogOrigin,
				},
			});
		}
		if (!auth) return error(res, 503, "NOT_CONFIGURED", "后台服务尚未配置");
		if (!["GET", "POST", "DELETE"].includes(req.method || ""))
			return error(res, 405, "METHOD", "请求方法不支持");
		if (
			(req.method === "POST" || req.method === "DELETE") &&
			req.headers.origin !== config.origin
		)
			return error(res, 403, "ORIGIN", "请求来源不匹配");
		if (url.pathname === "/api/login" && req.method === "POST") {
			let input: Record<string, unknown>;
			try {
				input = await body(req);
			} catch {
				return error(res, 400, "INPUT", "登录信息格式无效");
			}
			const identity = input.identity;
			const password = input.password;
			const code = input.code || "";
			if (
				typeof identity !== "string" ||
				typeof password !== "string" ||
				typeof code !== "string" ||
				identity.length < 1 ||
				identity.length > 255 ||
				password.length < 1 ||
				password.length > 1024 ||
				code.length > 16
			) {
				return error(res, 400, "INPUT", "登录信息格式无效");
			}
			const key = rateKey(req, identity);
			const ipKey = rateKey(req, "*");
			const identityAllowed = allowLogin(key);
			const ipAllowed = allowLogin(ipKey);
			if (!identityAllowed || !ipAllowed)
				return error(res, 429, "RATE_LIMIT", "尝试过多，请稍后重试");
			try {
				const session = await auth.login(identity, password, code);
				if (!session)
					return error(res, 401, "LOGIN_FAILED", "账号或验证信息不正确");
				attempts.delete(key);
				attempts.delete(ipKey);
				setCookie(res, session.token, 8 * 60 * 60);
				return send(res, 200, {
					ok: true,
					data: {
						id: session.owner.id,
						name: session.owner.name,
						expires: session.expires.toISOString(),
					},
				});
			} catch {
				return error(res, 503, "AUTH_UPSTREAM", "身份服务暂时不可用");
			}
		}
		if (url.pathname === "/api/logout" && req.method === "POST") {
			try {
				await auth.revoke(cookie(req));
				await auth.audit(null, "logout", "success");
				setCookie(res, "", 0);
				return send(res, 200, { ok: true, data: null });
			} catch {
				setCookie(res, "", 0);
				return error(res, 503, "SESSION_STORE", "会话撤销失败，请稍后重试");
			}
		}
		let owner: Awaited<ReturnType<AuthService["verify"]>>;
		try {
			owner = await auth.verify(cookie(req));
		} catch {
			return error(res, 503, "AUTH_UPSTREAM", "身份状态暂时无法验证");
		}
		if (!owner) return error(res, 401, "UNAUTHORIZED", "请重新登录");
		if (/^\/api\/studio(?:\/|$)/u.test(url.pathname))
			return handleStudio(req, res, url, owner.id, studio);
		if (req.method === "GET" && url.pathname === "/api/content/dynamic-media") {
			const path = url.searchParams.get("path") ?? "";
			const type = dynamicMediaType(path);
			if (!path || !type || url.searchParams.getAll("path").length !== 1)
				return error(res, 404, "NOT_FOUND", "动态图片不存在");
			try {
				const bytes = await readFile(
					await safeFile(
						config.contentRoot,
						`${dynamicMediaDirectory}/${path}`,
					),
				);
				res.writeHead(200, {
					"cache-control": "private, no-store",
					"content-type": type,
					"content-length": bytes.length,
					"content-security-policy": "default-src 'none'; sandbox",
					"cross-origin-resource-policy": "same-origin",
					"x-content-type-options": "nosniff",
				});
				res.end(bytes);
				return;
			} catch {
				return error(res, 404, "NOT_FOUND", "动态图片不存在");
			}
		}
		if (req.method === "GET" && url.pathname === "/api/content/post-media") {
			const article = url.searchParams.get("article") ?? "";
			const rawPath = url.searchParams.get("path") ?? "";
			if (
				!article ||
				!rawPath ||
				url.searchParams.getAll("article").length !== 1 ||
				url.searchParams.getAll("path").length !== 1
			)
				return error(res, 404, "NOT_FOUND", "文章图片不存在");
			try {
				const safeArticle = controlledPath(article, "posts");
				const decoded = decodeURIComponent(rawPath);
				if (
					!decoded ||
					decoded.startsWith("/") ||
					decoded.includes("\\") ||
					decoded.includes("\0")
				)
					return error(res, 404, "NOT_FOUND", "文章图片不存在");
				const dir = posixPath.dirname(safeArticle);
				const joined = posixPath.normalize(
					dir === "." ? decoded : `${dir}/${decoded}`,
				);
				if (
					!joined ||
					joined === "." ||
					joined === ".." ||
					joined.startsWith("../") ||
					joined.startsWith("/")
				)
					return error(res, 404, "NOT_FOUND", "文章图片不存在");
				const type = dynamicMediaType(joined);
				if (!type) return error(res, 404, "NOT_FOUND", "文章图片不存在");
				const bytes = await readFile(
					await safeFile(config.contentRoot, `src/content/posts/${joined}`),
				);
				res.writeHead(200, {
					"cache-control": "private, no-store",
					"content-type": type,
					"content-length": bytes.length,
					"content-security-policy": "default-src 'none'; sandbox",
					"cross-origin-resource-policy": "same-origin",
					"x-content-type-options": "nosniff",
				});
				res.end(bytes);
				return;
			} catch {
				return error(res, 404, "NOT_FOUND", "文章图片不存在");
			}
		}
		if (req.method === "GET" && url.pathname === "/api/external-sync")
			return handleExternalSyncStatus(res, url, config);
		if (
			req.method === "POST" &&
			url.pathname.startsWith("/api/external-sync/")
		) {
			return handleExternalSync(req, res, url, owner, config, auth);
		}
		if (req.method === "GET" && url.pathname === "/api/settings/defaults")
			return send(res, 200, { ok: true, data: await siteDefaults(config) });
		if (req.method === "POST" && url.pathname === "/api/settings/inspect") {
			if (!config.friendProbe)
				return error(res, 503, "NOT_CONFIGURED", "未启用站点检查");
			try {
				return send(res, 200, {
					ok: true,
					data: await inspectFriend((await body(req)).url),
				});
			} catch {
				return error(
					res,
					422,
					"FRIEND_CHECK",
					"无法访问，请核对公开 HTTPS 网址或稍后重试",
				);
			}
		}
		if (req.method === "GET" && url.pathname === "/api/album") {
			const index = await verified();
			return send(res, 200, {
				ok: true,
				data: {
					verified: index?.albumAvailable === true,
					photos: index?.photos ?? [],
				},
			});
		}
		if (req.method === "GET" && url.pathname === "/api/articles") {
			if (!drafts) return error(res, 503, "NOT_CONFIGURED", "草稿存储尚未配置");
			try {
				return send(res, 200, {
					ok: true,
					data: await articles(
						drafts,
						owner.id,
						url.searchParams,
						await verified(),
					),
				});
			} catch (cause) {
				if (cause instanceof DraftError)
					return error(res, cause.status, cause.code, "无法读取文章");
				return error(res, 503, "CONTENT_READ", "文章暂时无法读取");
			}
		}
		if (url.pathname === "/api/configuration/current" && req.method === "GET") {
			const kind = url.searchParams.get("kind");
			if (kind !== "music" && kind !== "gallery")
				return error(res, 400, "INVALID_INPUT", "不支持的配置类型");
			try {
				const source = await readFile(
					await safeFile(config.contentRoot, configurationPaths[kind]),
					"utf8",
				);
				return send(res, 200, {
					ok: true,
					data: parseConfiguration(kind, source),
				});
			} catch {
				return error(
					res,
					503,
					"CONFIG_UNAVAILABLE",
					"当前配置暂时无法读取，请重试",
				);
			}
		}
		if (
			req.method === "GET" &&
			[
				"/api/insights",
				"/api/analytics",
				"/api/overview",
				"/api/overview/host",
			].includes(url.pathname)
		) {
			try {
				if (
					url.pathname !== "/api/analytics" &&
					url.pathname !== "/api/insights" &&
					url.search
				)
					throw new AnalyticsInputError();
				const data =
					url.pathname === "/api/insights"
						? await analytics.insights(url.searchParams, await verified())
						: url.pathname === "/api/analytics"
							? await analytics.report(url.searchParams)
							: url.pathname === "/api/overview/host"
								? await overview.host()
								: await overview.report(owner, cookie(req));
				return send(res, 200, { ok: true, data });
			} catch (cause) {
				return error(
					res,
					cause instanceof AnalyticsInputError ? 400 : 503,
					cause instanceof AnalyticsInputError
						? "ANALYTICS_INPUT"
						: "ANALYTICS_UNAVAILABLE",
					"统计参数无效或数据源暂时不可用",
				);
			}
		}
		if (url.pathname === "/api/me" && req.method === "GET")
			return send(res, 200, {
				ok: true,
				data: { id: owner.id, name: owner.name },
			});
		if (url.pathname.startsWith("/api/manage/")) {
			return handleManagement(
				req,
				res,
				url,
				owner,
				auth,
				management,
				cookie,
				setCookie,
				() => allowLogin(rateKey(req, "account-password")),
			);
		}
		if (url.pathname.startsWith("/api/library")) {
			return handleMedia(req, res, url, owner.id, media, config.contentRoot);
		}
		if (
			/^\/api\/(?:publishing|jobs|schedules|releases|previews)(?:\/|$)/u.test(
				url.pathname,
			)
		) {
			return handlePublishing(
				req,
				res,
				url,
				owner.id,
				jobs,
				config.origin,
				verified,
			);
		}
		if (
			["/api/content/posts", "/api/content/dynamic"].includes(url.pathname) &&
			req.method === "GET"
		) {
			try {
				return send(res, 200, {
					ok: true,
					data: await listContent(config.contentRoot, parseQuery(url)),
				});
			} catch (cause) {
				if (cause instanceof Error && cause.message === "筛选参数无效")
					return error(res, 400, "QUERY", cause.message);
				console.error(
					"admin content read failed",
					cause instanceof Error ? cause.message : "unknown",
				);
				return error(
					res,
					500,
					"CONTENT_READ",
					"内容读取失败，请检查服务端日志",
				);
			}
		}
		if (
			url.pathname.startsWith("/api/drafts") ||
			url.pathname === "/api/media"
		) {
			return handleDrafts(req, res, url, owner.id, drafts);
		}
		return error(res, 404, "NOT_FOUND", "接口不存在");
	}
	return api;
}
