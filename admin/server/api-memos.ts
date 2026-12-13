import type { IncomingMessage, ServerResponse } from "node:http";
import { memoImagesLimit } from "../shared/memos.js";
import { body, error, send } from "./api-http.js";
import type { Owner } from "./auth.js";
import type { MemosBridge } from "./memos-bridge.js";
import {
	deskMemoImage,
	deskWriteInput,
	historyCursor,
	listDeskMemos,
	MemosDeskError,
	sendDeskMemo,
} from "./memos-desk.js";

const endpointMessages: Record<string, string> = {
	MEMOS_INPUT: "请检查正文和配图格式及大小。",
	MEMOS_UNAVAILABLE: "暂时无法验证 Memos 连接，请重试或使用备用入口。",
	MEMOS_TEXT_LIMIT: "正文和配图链接超过 Memos 字数限制，请缩短后重试。",
	MEMOS_ATTACHMENT_REJECTED: "Memos 拒绝了配图，请检查图片大小和格式。",
	MEMOS_ATTACHMENT_RETRY: "Memos 未确认配图，请使用原内容重试。",
	MEMOS_SEND_REJECTED: "Memos 拒绝了发送请求，请检查内容后重试。",
	MEMOS_WRITE_UNKNOWN: "Memos 暂未确认发送结果。使用原内容重试将先核对记录。",
	MEMOS_IMAGE_MISSING: "找不到这张配图。",
	UNAUTHORIZED: "请重新登录。",
};

let activeWrites = 0;
export async function handleMemosDesk(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	token: string,
	owner: Owner,
	bridge: MemosBridge | null,
) {
	if (!bridge)
		return error(
			res,
			503,
			"MEMOS_UNAVAILABLE",
			endpointMessages.MEMOS_UNAVAILABLE,
		);
	const params = url.searchParams;
	const matches = (...keys: string[]) =>
		[...params.keys()].every(
			(name) => keys.includes(name) && params.getAll(name).length === 1,
		);
	try {
		if (
			req.method === "GET" &&
			params.has("image") &&
			matches("image", "memo")
		) {
			const image = await bridge.desk(token, owner, (upstream, creator) =>
				deskMemoImage(
					upstream,
					creator,
					params.get("memo") ?? "",
					params.get("image") ?? "",
				),
			);
			res.writeHead(200, {
				"cache-control": "private, no-store",
				"content-type": image.type,
				"content-length": image.bytes.length,
				"content-security-policy": "default-src 'none'; sandbox",
				"x-content-type-options": "nosniff",
			});
			res.end(image.bytes);
			return;
		}
		if (req.method === "GET" && matches("cursor", "archived")) {
			const cursor = historyCursor(params.get("cursor") ?? "");
			const state = params.get("archived") ?? "";
			if (state !== "" && state !== "1")
				throw new MemosDeskError(400, "MEMOS_INPUT");
			const data = await bridge.desk(
				token,
				owner,
				(upstream, creator, origin) =>
					listDeskMemos(upstream, creator, origin, cursor, state === "1"),
			);
			return send(res, 200, { ok: true, data });
		}
		if (req.method === "POST" && !url.search) {
			if (activeWrites >= 2)
				return error(
					res,
					429,
					"MEMOS_UNAVAILABLE",
					"动态正在发送，请稍后重试。",
				);
			activeWrites++;
			try {
				let raw: Record<string, unknown>;
				try {
					raw = await body(req, Math.ceil(memoImagesLimit / 3) * 4 + 150000);
				} catch {
					throw new MemosDeskError(400, "MEMOS_INPUT");
				}
				const input = await deskWriteInput(raw);
				const data = await bridge.desk(token, owner, (upstream, creator) =>
					sendDeskMemo(upstream, creator, input),
				);
				return send(res, 200, { ok: true, data });
			} finally {
				activeWrites--;
			}
		}
		throw new MemosDeskError(400, "MEMOS_INPUT");
	} catch (cause) {
		const known =
			cause instanceof MemosDeskError
				? cause
				: new MemosDeskError(503, "MEMOS_UNAVAILABLE");
		return error(res, known.status, known.code, endpointMessages[known.code]);
	}
}
