import type { IncomingMessage, ServerResponse } from "node:http";
import { body, error, send } from "./api-http.js";
import {
	contentKind,
	DraftError,
	type DraftService,
	draftKind,
	uuid,
} from "./drafts.js";

export async function handleDrafts(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	ownerId: number,
	drafts: DraftService | null,
) {
	if (!drafts) return error(res, 503, "NOT_CONFIGURED", "草稿存储尚未配置");
	try {
		let data: unknown;
		if (url.pathname === "/api/media" && req.method === "GET")
			data = await drafts.media(contentKind(url.searchParams.get("kind")));
		else if (url.pathname === "/api/drafts" && req.method === "GET")
			data = await drafts.list(
				ownerId,
				draftKind(url.searchParams.get("kind")),
				Number(url.searchParams.get("page") || 1),
			);
		else if (url.pathname === "/api/drafts" && req.method === "POST")
			data = await drafts.create(ownerId, await body(req, 4 * 524288));
		else {
			const match = /^\/api\/drafts\/([0-9a-f-]+)(\/save|\/history)?$/iu.exec(
				url.pathname,
			);
			if (!match) return error(res, 404, "NOT_FOUND", "接口不存在");
			const id = uuid(match[1]);
			if (match[2] === "/history" && req.method === "GET")
				data = await drafts.settingsHistory(ownerId, id);
			else if (!match[2] && req.method === "GET")
				data = await drafts.detail(await drafts.get(id, ownerId));
			else if (!match[2] && req.method === "DELETE")
				data = await drafts.delete(ownerId, id);
			else if (match[2] === "/save" && req.method === "POST")
				data = await drafts.save(ownerId, id, await body(req, 4 * 524288));
			else return error(res, 405, "METHOD", "请求方法不支持");
		}
		return send(res, 200, { ok: true, data });
	} catch (cause) {
		if (cause instanceof DraftError)
			return send(res, cause.status, {
				ok: false,
				error: { code: cause.code, details: cause.details },
			});
		if (
			cause instanceof SyntaxError ||
			(cause instanceof Error &&
				["请求过大", "需要 JSON 请求", "JSON object required"].includes(
					cause.message,
				))
		)
			return error(res, 400, "INPUT", "请求格式无效或过大");
		return error(res, 503, "DRAFT_STORE", "草稿存储暂时不可用");
	}
}
