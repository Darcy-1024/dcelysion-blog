import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { externalAccount } from "../../src/config/externalSources.js";
import { createApi } from "../server/api.js";
import type { AuthService } from "../server/auth.js";
import { readConfig } from "../server/config.js";
import { configurationPaths } from "../shared/configuration.js";

const fetchedAt = "2026-12-30T00:00:00.000Z";
const entry = (id: string, title: string) => ({
	id,
	vote: null,
	started: null,
	finished: null,
	notes: null,
	labels: [],
	vn: { id, title },
});

test("owner can read offline snapshots and refresh with a zero-body POST", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "dc-admin-external-sync-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	t.mock.method(globalThis, "fetch", async (url: string) => {
		assert.equal(url, "https://offline.invalid/ulist");
		return Response.json({
			results: [entry("v1", "更新"), entry("v3", "新增")],
			more: false,
		});
	});
	t.mock.method(
		Date.prototype,
		"toISOString",
		() => "2026-12-31T00:00:00.000Z",
	);
	const vndbApiUrl = process.env.VNDB_API_URL;
	process.env.VNDB_API_URL = "https://offline.invalid";
	t.after(() => {
		if (vndbApiUrl === undefined) delete process.env.VNDB_API_URL;
		else process.env.VNDB_API_URL = vndbApiUrl;
	});
	const settings = join(root, configurationPaths.settings);
	await mkdir(dirname(settings), { recursive: true });
	await writeFile(
		settings,
		JSON.stringify({
			version: 1,
			title: "Isolated site",
			subtitle: "Test",
			description: "External sync test",
			keywords: [],
			navbarTitle: "Isolated site",
			desk: { pages: { bangumi: false } },
		}),
	);
	const snapshot = join(root, "src/data/external/vndb.json");
	const original = JSON.stringify({
		version: 1,
		source: "vndb",
		account: externalAccount("vndb"),
		fetchedAt,
		data: [entry("v1", "原名称"), entry("v2", "移除")],
	});
	await mkdir(dirname(snapshot), { recursive: true });
	await writeFile(snapshot, original);
	const config = readConfig({
		ADMIN_CONTENT_ROOT: root,
		ADMIN_ALLOW_INSECURE_LOCAL: "1",
	});
	const audits: string[] = [];
	const auth = {
		verify: async (token: string) => (token === "local" ? { id: 7 } : null),
		managementAudit: async (
			_owner: number,
			_action: string,
			status: string,
		) => {
			audits.push(status);
		},
	} as unknown as AuthService;
	const api = createApi(config, auth, null, null, null, null);
	async function call(
		path: string,
		method = "GET",
		headers = {},
		owner = true,
	) {
		let status = 0;
		let body: unknown;
		const req = {
			method,
			headers: {
				cookie: owner ? "dc_admin_local=local" : "",
				origin: config.origin,
				...headers,
			},
		} as IncomingMessage;
		const res = {
			writeHead: (value: number) => {
				status = value;
			},
			end: (value: string) => {
				body = JSON.parse(value);
			},
		} as unknown as ServerResponse;
		await api(req, res, new URL(path, config.origin));
		return { status, body };
	}

	const route = "/api/external-sync";
	const refresh = `${route}/vndb`;
	assert.equal((await call(route, "GET", {}, false)).status, 401);
	assert.equal((await call(refresh, "POST", {}, false)).status, 401);
	assert.equal(
		(await call(refresh, "POST", { origin: "https://other.invalid" })).status,
		403,
	);
	assert.equal(
		(await call(refresh, "POST", { "content-length": "2" })).status,
		400,
	);
	assert.equal((await call(refresh, "POST")).status, 503);
	assert.deepEqual(await call(route), {
		status: 200,
		body: {
			ok: true,
			data: {
				syncEnabled: false,
				sources: [
					{
						source: "vndb",
						running: false,
						unreadable: false,
						snapshot: { source: "vndb", fetchedAt, itemCount: 2 },
					},
				],
			},
		},
	});
	assert.deepEqual(audits, []);

	config.externalSyncDir = join(root, "staged");
	assert.deepEqual(await call(refresh, "POST"), {
		status: 200,
		body: {
			ok: true,
			data: {
				source: "vndb",
				fetchedAt: "2026-12-31T00:00:00.000Z",
				itemCount: 2,
				coverCount: 0,
				added: 1,
				changed: 1,
				removed: 1,
			},
		},
	});
	assert.equal(await readFile(snapshot, "utf8"), original);
	assert.deepEqual(audits, ["started", "success"]);
	assert.deepEqual(await call(route), {
		status: 200,
		body: {
			ok: true,
			data: {
				syncEnabled: true,
				sources: [
					{
						source: "vndb",
						running: false,
						unreadable: false,
						snapshot: {
							source: "vndb",
							fetchedAt: "2026-12-31T00:00:00.000Z",
							itemCount: 2,
						},
					},
				],
			},
		},
	});
	const staged = join(config.externalSyncDir, "src/data/external/vndb.json");
	await writeFile(staged, "private snapshot data");
	const unreadable = await call(route);
	assert.equal(unreadable.status, 200);
	assert.match(JSON.stringify(unreadable.body), /"unreadable":true/);
	assert.doesNotMatch(
		JSON.stringify(unreadable.body),
		/private snapshot data|account/,
	);
	assert.equal((await call(refresh, "POST")).status, 502);
	assert.equal(await readFile(staged, "utf8"), "private snapshot data");
});
