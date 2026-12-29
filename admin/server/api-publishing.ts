import type { IncomingMessage, ServerResponse } from "node:http";
import { body, error, send } from "./api-http.js";
import { DraftError, uuid } from "./drafts.js";
import type { JobService } from "./jobs.js";
import { servePreview } from "./preview.js";

export async function handlePublishing(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	ownerId: number,
	jobs: JobService | null,
	origin: string,
	verified?: () => Promise<{ commit: string } | null>,
) {
	if (!jobs)
		return error(res, 503, "TARGET_NOT_CONFIGURED", "发布执行器尚未配置");
	try {
		let data: unknown;
		let draftJobs: Awaited<ReturnType<JobService["draftStatus"]>> | undefined;
		const preview = /^\/api\/previews\/([0-9a-f-]+)\/(.*)$/iu.exec(
			url.pathname,
		);
		const task = /^\/api\/jobs\/([0-9a-f-]+)(\/retry)?$/iu.exec(url.pathname);
		const schedule = /^\/api\/schedules\/([0-9a-f-]+)(\/cancel)?$/iu.exec(
			url.pathname,
		);
		if (preview && req.method === "GET") {
			const theme = url.searchParams.get("theme");
			return await servePreview(
				jobs,
				ownerId,
				uuid(preview[1]),
				decodeURIComponent(preview[2]),
				res,
				origin,
				req,
				theme === "light" || theme === "dark" ? theme : undefined,
			);
		}
		if (url.pathname === "/api/publishing" && req.method === "GET")
			data = await jobs.info();
		else if (url.pathname === "/api/publishing/diff" && req.method === "POST")
			data = await jobs.diff(ownerId, await body(req));
		else if (url.pathname === "/api/jobs/status" && req.method === "GET") {
			draftJobs = await jobs.draftStatus(
				ownerId,
				url.searchParams.get("draftId"),
				url.searchParams.get("targetId"),
			);
			data = draftJobs;
		} else if (url.pathname === "/api/jobs" && req.method === "GET")
			data = await jobs.list(ownerId);
		else if (url.pathname === "/api/jobs" && req.method === "POST")
			data = await jobs.create(ownerId, await body(req));
		else if (task && !task[2] && req.method === "GET")
			data = await jobs.get(ownerId, uuid(task[1]));
		else if (task?.[2] && req.method === "POST")
			data = await jobs.retry(ownerId, uuid(task[1]));
		else if (url.pathname === "/api/schedules" && req.method === "GET")
			data = await jobs.listSchedules(
				ownerId,
				url.searchParams.get("draftId") || undefined,
			);
		else if (url.pathname === "/api/schedules" && req.method === "POST")
			data = await jobs.schedule(ownerId, await body(req));
		else if (schedule && !schedule[2] && req.method === "GET")
			data = await jobs.getSchedule(ownerId, uuid(schedule[1]));
		else if (schedule?.[2] && req.method === "POST")
			data = await jobs.cancelSchedule(ownerId, uuid(schedule[1]));
		else if (url.pathname === "/api/releases" && req.method === "GET")
			data = await jobs.releaseList(url.searchParams.get("targetId") || "");
		else if (url.pathname === "/api/releases/rollback" && req.method === "POST")
			data = await jobs.rollback(ownerId, await body(req));
		else return error(res, 404, "NOT_FOUND", "接口不存在");
		if (req.method === "GET" && url.pathname.startsWith("/api/jobs")) {
			const live = await verified?.();
			if (live)
				for (const job of draftJobs
					? [draftJobs.publication, draftJobs.pushedPublication]
					: Array.isArray(data)
						? data
						: [data])
					if (
						(job?.kind === "publish" || job?.kind === "withdraw") &&
						job.effects.pushed &&
						job.effects.commit === live.commit
					)
						job.effects.verifiedCommit = live.commit;
		}
		return send(res, 200, { ok: true, data });
	} catch (cause) {
		if (cause instanceof DraftError)
			return send(res, cause.status, {
				ok: false,
				error: { code: cause.code, details: cause.details },
			});
		if (cause instanceof SyntaxError || cause instanceof URIError)
			return error(res, 400, "INPUT", "输入格式无效");
		return error(res, 503, "EXECUTOR_FAILED", "执行器暂时不可用");
	}
}
