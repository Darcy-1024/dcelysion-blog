import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type ExternalSyncSummary,
	readExternalSnapshotSummary,
	syncExternalSource,
} from "../../scripts/external/sync.js";
import {
	type ExternalSource,
	externalAccount,
	externalSources,
	isExternalSource,
} from "../../src/config/externalSources.js";
import { resolvePageFlags } from "../../src/config/pageRegistry.js";
import {
	configurationPaths,
	parseConfiguration,
} from "../shared/configuration.js";
import type { ExternalSyncStatus } from "../shared/external-sync.js";
import { error, send } from "./api-http.js";
import type { AuthService, Owner } from "./auth.js";
import type { AdminConfig } from "./config.js";
import { safeFile } from "./executor.js";

const activeExternalSyncs = new Set<ExternalSource>();

export async function handleExternalSyncStatus(
	res: ServerResponse,
	url: URL,
	config: AdminConfig,
) {
	if (url.search)
		return error(res, 400, "INVALID_INPUT", "不接受外源状态筛选参数");
	try {
		const settings = parseConfiguration(
			"settings",
			await readFile(
				await safeFile(config.contentRoot, configurationPaths.settings),
				"utf8",
			),
		);
		const flags = resolvePageFlags(process.env, settings.desk?.pages);
		const sources = Object.keys(externalSources)
			.filter(isExternalSource)
			.filter((source) => flags[source] && externalAccount(source));
		const data: ExternalSyncStatus = {
			syncEnabled: !!config.externalSyncDir,
			sources: await Promise.all(
				sources.map(async (source) => {
					const row = { source, running: activeExternalSyncs.has(source) };
					try {
						const staged = config.externalSyncDir
							? await readExternalSnapshotSummary(
									source,
									config.externalSyncDir,
								)
							: null;
						const snapshot =
							staged ??
							(config.externalSyncDir === config.contentRoot
								? null
								: await readExternalSnapshotSummary(
										source,
										config.contentRoot,
									));
						return { ...row, snapshot, unreadable: false };
					} catch {
						return { ...row, snapshot: null, unreadable: true };
					}
				}),
			),
		};
		return send(res, 200, { ok: true, data });
	} catch {
		return error(res, 503, "EXTERNAL_SYNC_STATUS", "暂时无法读取外源同步状态");
	}
}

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
			summary = await syncExternalSource(source, {
				rootDir,
				baselineDir: config.contentRoot,
			});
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
