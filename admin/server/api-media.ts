import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { error, send } from "./api-http.js";
import { DraftError, uuid } from "./drafts.js";
import { safeFile } from "./executor.js";
import type { MediaService } from "./media.js";

export async function handleMedia(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	ownerId: number,
	media: MediaService | null,
	contentRoot?: string,
) {
	const bundled =
		/^\/api\/library\/wallpaper-assets\/(DesktopWallpaper\/d\d+|MobileWallpaper\/m\d+)\.avif$/u.exec(
			url.pathname,
		);
	if (bundled && req.method === "GET" && contentRoot) {
		try {
			const file = await safeFile(
				contentRoot,
				`src/assets/images/${bundled[1]}.avif`,
			);
			const { size } = await stat(file);
			res.writeHead(200, {
				"content-type": "image/avif",
				"content-length": String(size),
				"cache-control": "private, max-age=300",
				"x-content-type-options": "nosniff",
			});
			return await pipeline(createReadStream(file), res);
		} catch {
			if (!res.headersSent) return error(res, 404, "NOT_FOUND", "图片不存在");
			res.destroy();
			return;
		}
	}
	if (!media) return error(res, 503, "MEDIA_NOT_CONFIGURED", "媒体库尚未配置");
	try {
		let data: unknown;
		const item =
			/^\/api\/library\/([0-9a-f-]+)(?:\/(original|preview|references|retry|trash|restore))?$/iu.exec(
				url.pathname,
			);
		if (url.pathname === "/api/library" && req.method === "GET")
			data = await media.list(
				ownerId,
				url.searchParams.get("trash") === "1",
				url.searchParams.get("type") || "all",
				Number(url.searchParams.get("page") || 1),
				url.searchParams.get("purpose") || "all",
			);
		else if (url.pathname === "/api/library/upload" && req.method === "POST") {
			if (req.headers["content-type"] !== "application/octet-stream")
				throw new DraftError(400, "INPUT");
			req.setTimeout(600_000, () => req.destroy());
			const timer = setTimeout(() => req.destroy(), 600_000);
			try {
				data = await media.upload(
					ownerId,
					uuid(req.headers["x-media-request"]),
					decodeURIComponent(String(req.headers["x-media-name"] || "")),
					Number(req.headers["content-length"]),
					req,
					req.headers["x-media-purpose"],
				);
			} finally {
				clearTimeout(timer);
				req.setTimeout(0);
			}
		} else if (
			item &&
			req.method === "GET" &&
			["original", "preview"].includes(item[2])
		)
			return await media.serve(ownerId, uuid(item[1]), item[2], req, res);
		else if (item && req.method === "GET" && item[2] === "references")
			data = await media.references(ownerId, uuid(item[1]));
		else if (item && req.method === "GET" && !item[2])
			data = await media.get(ownerId, uuid(item[1]));
		else if (item && req.method === "POST" && item[2] === "retry")
			data = await media.retry(ownerId, uuid(item[1]));
		else if (
			item &&
			req.method === "POST" &&
			["trash", "restore"].includes(item[2])
		)
			data = await media.deleted(ownerId, uuid(item[1]), item[2] === "trash");
		else return error(res, 404, "NOT_FOUND", "接口不存在");
		return send(res, 200, { ok: true, data });
	} catch (cause) {
		if (cause instanceof DraftError)
			return send(res, cause.status, {
				ok: false,
				error: {
					code: cause.code,
					message: "媒体操作未完成",
					details: cause.details,
				},
			});
		if (cause instanceof URIError)
			return error(res, 400, "INPUT", "输入格式无效");
		return error(res, 503, "MEDIA_STORE", "媒体存储暂时不可用");
	}
}
