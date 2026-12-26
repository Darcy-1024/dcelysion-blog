import type { IncomingMessage, ServerResponse } from "node:http";
import pg from "pg";
import { body, error, send } from "./api-http.js";
import { DraftError, type DraftService, uuid } from "./drafts.js";
import { DynamicStudioService } from "./dynamic-studio.js";
import { DynamicPublishCoordinator } from "./dynamic-publish.js";
import type { JobService } from "./jobs.js";
import type { MediaService } from "./media.js";

export function createStudioService(
	drafts: DraftService | null,
	databaseUrl: string,
	media: MediaService | null,
	jobs?: JobService | null,
) {
	if (!drafts) return null;
	// A pool opens connections lazily; existing admin routes never use this pool.
	const pool = new pg.Pool({connectionString: databaseUrl,max: 5,allowExitOnIdle: true});
	const configuredRetention = process.env.ADMIN_DYNAMIC_MEDIA_RETENTION_MS;
	const retention = configuredRetention && /^\d+$/u.test(configuredRetention) &&
		Number.isSafeInteger(Number(configuredRetention)) && Number(configuredRetention) <= 3650 * 86400000
		? Number(configuredRetention) : null;
	const service = new DynamicStudioService(
		drafts,
		pool,
		media,
		undefined,
		jobs ? new DynamicPublishCoordinator(pool,drafts,jobs,media,undefined,undefined,retention) : undefined,
	);
	service.enableAutoLocalSync();
	return service;
}

export async function handleStudio(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	ownerId: number,
	studio: DynamicStudioService | null,
) {
	if (!studio) return error(res, 503, "NOT_CONFIGURED", "动态存储尚未配置");
	const path = url.pathname;
	const method = req.method;
	const query = Object.fromEntries(url.searchParams);
	const input = () => body(req, 4 * 524288);
	try {
		let data: unknown;
		const retry = /^\/api\/studio\/jobs\/([0-9a-f-]+)\/retry$/iu.exec(path);
		if (path === "/api/studio/jobs" && method === "GET")
			data = await studio.jobs(ownerId);
		else if (path === "/api/studio/cleanup" && method === "GET")
			data = await studio.cleanup(ownerId);
		else if (retry && method === "POST")
			data = await studio.retryJob(ownerId,uuid(retry[1]));
		else if (path === "/api/studio/dynamics" && method === "GET")
			data = await studio.list(ownerId, query);
		else if (path === "/api/studio/dynamics" && method === "POST")
			data = await studio.create(ownerId, await input());
		else if (path === "/api/studio/topics" && method === "GET")
			data = await studio.topics(ownerId);
		else if (path === "/api/studio/refs" && method === "GET")
			data = await studio.searchRefs(ownerId, query);
		else if (path === "/api/studio/to-article" && method === "POST")
			data = await studio.createArticleDraft(ownerId, await input());
		else if (path === "/api/studio/bilibili/fetch" && method === "POST")
			data = await studio.fetchBilibili(ownerId, await input());
		else if (path === "/api/studio/bilibili/manual" && method === "POST")
			data = await studio.saveManualBilibili(ownerId, await input());
		else {
			const match =
				/^\/api\/studio\/dynamics\/([0-9a-f-]+)(?:\/(publish-receipt|save|revisions|restore|state|publish-snapshot|cancel-schedule|withdraw|verify))?$/iu.exec(
					path,
				);
			if (!match) {
				if (
					[
						"/api/studio/dynamics",
						"/api/studio/topics",
						"/api/studio/refs",
						"/api/studio/to-article",
						"/api/studio/bilibili/fetch",
						"/api/studio/bilibili/manual",
					].includes(path)
				)
					return error(res, 405, "METHOD", "请求方法不支持");
				return error(res, 404, "NOT_FOUND", "接口不存在");
			}
			const id = uuid(match[1]);
			const action = match[2];
			if (!action && method === "GET") data = await studio.get(ownerId, id);
			else if (action === "publish-receipt" && method === "GET")
				data = await studio.publishReceipt(ownerId, id, query.requestId);
			else if (action === "revisions" && method === "GET")
				data = await studio.revisions(ownerId, id);
			else if (method === "POST" && action === "save")
				data = await studio.save(ownerId, id, await input());
			else if (method === "POST" && action === "restore")
				data = await studio.restoreRevision(ownerId, id, await input());
			else if (method === "POST" && action === "state")
				data = await studio.updateState(ownerId, id, await input());
			else if (method === "POST" && action === "publish-snapshot")
				data = await studio.queuePublish(ownerId, id, await input());
			else if (method === "POST" && action === "cancel-schedule")
				data = await studio.cancelSchedule(ownerId, id);
			else if (method === "POST" && action === "withdraw")
				data = await studio.updateState(ownerId,id,{...(await input()),action:"withdraw"});
			else if (method === "POST" && action === "verify")
				data = await studio.verify(ownerId,id);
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
		return error(res, 503, "STUDIO_STORE", "动态工作台暂时不可用");
	}
}
