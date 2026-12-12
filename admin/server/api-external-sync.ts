import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type ExternalSyncSummary,
	syncExternalSource,
} from "../../scripts/external/sync.js";
import {
	type ExternalSource,
	isExternalSource,
} from "../../src/config/externalSources.js";
import { error, send } from "./api-http.js";
import type { AuthService, Owner } from "./auth.js";
import type { AdminConfig } from "./config.js";

const activeExternalSyncs = new Set<ExternalSource>();

export async function handleExternalSync(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	owner: Owner,
	config: AdminConfig,
	auth: AuthService,
) {
	const source = url.pathname.slice("/api/external-sync/".length);
	if (
		!isExternalSource(source) ||
		url.search ||
		req.headers["transfer-encoding"] ||
		Number(req.headers["content-length"] ?? 0) !== 0
	)
		return error(res, 400, "INVALID_INPUT", "仅支持指定外源，不接受参数");
	const rootDir = config.externalSyncDir;
	if (!rootDir)
		return error(
			res,
			503,
			"EXTERNAL_SYNC_UNAVAILABLE",
			"当前环境不支持外源同步",
		);
	if (activeExternalSyncs.has(source))
		return error(res, 409, "EXTERNAL_SYNC_RUNNING", "该外源正在同步");
	const requestId = randomUUID();
	activeExternalSyncs.add(source);
	try {
		await auth.managementAudit(
			owner.id,
			"external-sync",
			"started",
			source,
			requestId,
		);
		let summary: ExternalSyncSummary;
		try {
			summary = await syncExternalSource(source, { rootDir });
		} catch {
			await auth.managementAudit(
				owner.id,
				"external-sync",
				"failed",
				source,
				requestId,
			);
			return error(
				res,
				502,
				"EXTERNAL_SYNC_FAILED",
				"外源同步失败，旧快照未替换",
			);
		}
		await auth
			.managementAudit(owner.id, "external-sync", "success", source, requestId)
			.catch(() => {
				console.error("External sync completion audit failed", requestId);
			});
		return send(res, 200, { ok: true, data: summary });
	} catch {
		return error(res, 503, "EXTERNAL_SYNC_AUDIT", "暂时无法记录同步审计");
	} finally {
		activeExternalSyncs.delete(source);
	}
}
