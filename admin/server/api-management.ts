import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { body, error, send } from "./api-http.js";
import type { AuthService, Owner } from "./auth.js";
import { uuid } from "./drafts.js";
import {
	ManagementError,
	type ManagementService,
	objectId,
} from "./management.js";

async function managedBody(req: IncomingMessage, limit = 4096) {
	try {
		return await body(req, limit);
	} catch {
		throw new ManagementError(400, "MANAGEMENT_INPUT");
	}
}

export async function handleManagement(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	owner: Owner,
	auth: AuthService,
	management: ManagementService | null,
	cookie: (req: IncomingMessage) => string,
	setCookie: (res: ServerResponse, value: string, maxAge: number) => void,
	allowPasswordAttempt: () => boolean,
) {
	if (!management)
		return error(res, 503, "WALINE_OVERLAY_REQUIRED", "评论管理尚未配置");
	try {
		let data: unknown;
		const path = url.pathname;
		const item =
			/^\/api\/manage\/(comments|users)\/([1-9][0-9]*)(?:\/(status|edit|reply|delete|state))?$/u.exec(
				path,
			);
		if (path === "/api/manage/info" && req.method === "GET")
			data = management.info();
		else if (path === "/api/manage/sessions" && req.method === "GET")
			data = await auth.sessions(cookie(req), owner);
		else if (path === "/api/manage/sessions/revoke" && req.method === "POST") {
			const input = await managedBody(req);
			if (
				typeof input.id !== "string" ||
				!/^[0-9a-f-]{36}$/iu.test(input.id) ||
				Object.keys(input).some((key) => !["id", "requestId"].includes(key))
			)
				throw new ManagementError(400, "MANAGEMENT_INPUT");
			const signedOut = await auth.revokeSession(input.id, cookie(req), owner);
			if (signedOut === null)
				throw new ManagementError(404, "MANAGEMENT_NOT_FOUND");
			await auth.managementAudit(
				owner.id,
				"session.revoke",
				"success",
				input.id,
				typeof input.requestId === "string"
					? uuid(input.requestId)
					: randomUUID(),
			);
			if (signedOut) setCookie(res, "", 0);
			data = { signedOut };
		} else if (path === "/api/manage/account" && req.method === "GET")
			data = await management.account(cookie(req), owner);
		else if (
			["/api/manage/account/profile", "/api/manage/account/password"].includes(
				path,
			) &&
			req.method === "POST"
		) {
			if (path.endsWith("/password") && !allowPasswordAttempt())
				throw new ManagementError(429, "RATE_LIMIT");
			data = await management.write(
				cookie(req),
				owner,
				"account",
				String(owner.id),
				path.endsWith("/profile") ? "profile" : "password",
				await managedBody(req, 32000),
			);
			if ((data as { signedOut: boolean }).signedOut) setCookie(res, "", 0);
		} else if (
			["/api/manage/comments", "/api/manage/users"].includes(path) &&
			req.method === "GET"
		)
			data = await management.list(
				cookie(req),
				owner,
				path.endsWith("comments") ? "comment" : "user",
				url.searchParams,
			);
		else if (item && req.method === "GET" && !item[3]) {
			const page = Number(url.searchParams.get("page") || 1);
			if (
				!Number.isSafeInteger(page) ||
				page < 1 ||
				page > 100000 ||
				[...url.searchParams.keys()].some((key) => key !== "page")
			)
				throw new ManagementError(400, "MANAGEMENT_INPUT");
			data = await management.detail(
				cookie(req),
				owner,
				item[1] === "comments" ? "comment" : "user",
				objectId(item[2]),
				page,
			);
		} else if (item && req.method === "POST" && item[3])
			data = await management.write(
				cookie(req),
				owner,
				item[1] === "comments" ? "comment" : "user",
				objectId(item[2]),
				item[3],
				await managedBody(req, 100000),
			);
		else return error(res, 404, "NOT_FOUND", "管理接口不存在");
		return send(res, 200, { ok: true, data });
	} catch (cause) {
		if (cause instanceof ManagementError) {
			if (cause.code === "WALINE_REAUTH") await auth.revoke(cookie(req));
			if (cause.status === 401) setCookie(res, "", 0);
			if (
				cause.code === "WRITE_UNKNOWN" &&
				url.pathname.endsWith("/account/password")
			)
				setCookie(res, "", 0);
			return error(res, cause.status, cause.code, cause.code);
		}
		return error(
			res,
			req.method === "GET" ? 503 : 409,
			req.method === "GET" ? "WALINE_RESPONSE" : "WRITE_UNKNOWN",
			"管理服务暂时无法确认结果",
		);
	}
}
