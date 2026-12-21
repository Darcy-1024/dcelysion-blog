import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { MediaService, type MediaConfiguration } from "../server/media.js";
import {
	buildMigrationPlan,
	collectMemosInventory,
	createMemosMigrationClient,
	executeMigrationPlan,
	type MemosInventory,
	type MemosSyncState,
	type MigrationDatabase,
	type MigrationLedger,
	type MigrationPlan,
	rollbackMigrationBatch,
	type VerifiedMigrationBaseline,
	verifyMigrationLedger,
} from "../server/memos-migration.js";

// All inputs are operator-selected files or inherited environment variables.
// This command deliberately does not load the running admin's configuration.
type Configuration = {
	contentRoot: string;
	creator: string;
	baseUrl: string;
	ownerId: number;
	stateFile?: string;
	excludedMemoNames?: string[];
	verifiedBaselines?: Record<string, VerifiedMigrationBaseline>;
	media?: MediaConfiguration;
};
const usage = `tsx admin/scripts/memos-migrate.ts --config CONFIG.json [mode]
  --inventory --output INVENTORY.json
  --plan --inventory-file INVENTORY.json [--output PLAN.json] [--mapping MAPPING.md] [--ledger LEDGER.json] [--read-db]
  --apply --plan-file PLAN.json --ledger LEDGER.json --confirm-write-frozen
  --verify --ledger LEDGER.json
  --rollback --ledger LEDGER.json --recovery RECOVERY.json --confirm-write-frozen
Default mode: --plan (dry-run). Config includes contentRoot (repository root),
creator, baseUrl, ownerId, optional stateFile, excludedMemoNames,
verifiedBaselines (by memo name) and offline MediaConfiguration.
Inherited MEMOS_MIGRATION_PAT and MEMOS_MIGRATION_DATABASE_URL supply secrets.
Inventory, plan, ledger and recovery files contain private data. Store securely.`;

const modes = ["--inventory", "--plan", "--apply", "--verify", "--rollback"] as const;
const flags = new Set<string>([...modes, "--confirm-write-frozen", "--read-db", "--help"]);
const values = new Set(["--config", "--output", "--mapping", "--inventory-file", "--plan-file", "--ledger", "--recovery"]);
function argumentsOf(args: string[]) {
	const result = new Map<string, string>();
	for (let i = 0; i < args.length; i++) {
		const key = args[i];
		if (result.has(key) || (!flags.has(key) && !values.has(key))) throw new Error("INVALID_CLI_ARGUMENTS");
		if (flags.has(key)) result.set(key, "true");
		else {
			const value = args[++i];
			if (!value || value.startsWith("--")) throw new Error("INVALID_CLI_ARGUMENTS");
			result.set(key, value);
		}
	}
	if (modes.filter((mode) => result.has(mode)).length > 1) throw new Error("CONFLICTING_CLI_MODES");
	return result;
}
const json = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, "utf8")) as T;
async function optionalJson<T>(path: string | undefined): Promise<T | undefined> {
	if (!path) return undefined;
	try { return await json<T>(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}
async function save(path: string, value: unknown) {
	await writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

async function main() {
	const args = argumentsOf(process.argv.slice(2));
	if (args.has("--help")) { console.log(usage); return; }
	const mode = modes.find((key) => args.has(key)) ?? "--plan";
	const required = (key: string) => {
		const value = args.get(key);
		if (!value) throw new Error("MISSING_CLI_ARGUMENT");
		return value;
	};
	if ((mode === "--apply" || mode === "--rollback") && !args.has("--confirm-write-frozen"))
		throw new Error("CONFIRM_WRITE_FROZEN_REQUIRED");
	if (mode === "--apply" || mode === "--verify" || mode === "--rollback") required("--ledger");
	if (mode === "--rollback") required("--recovery");
	const config = await json<Configuration>(required("--config"));
	const createClient = () => createMemosMigrationClient({
		baseUrl: config.baseUrl, token: process.env.MEMOS_MIGRATION_PAT ?? "",
	});
	if (mode === "--inventory") {
		const output = required("--output");
		const state = config.stateFile ? await json<MemosSyncState>(config.stateFile) : undefined;
		const inventory = await collectMemosInventory({
			creator: config.creator, client: await createClient(), knownMemoNames: Object.keys(state?.entries ?? {}),
		});
		await save(output, inventory);
		console.log(JSON.stringify({ memos: Object.keys(inventory.records).length, sha256: inventory.sha256 }));
		return;
	}
	let client: pg.Client | undefined;
	let media: MediaService | undefined;
	try {
		let db: MigrationDatabase | undefined;
		if (mode !== "--plan" || args.has("--read-db")) {
			const connectionString = process.env.MEMOS_MIGRATION_DATABASE_URL;
			if (!connectionString) throw new Error("MIGRATION_DATABASE_REQUIRED");
			client = new pg.Client({ connectionString });
			await client.connect();
			db = { query: (sql, params) => client!.query(sql, params) };
		}
		const ledgerPath = args.get("--ledger");
		const ledger = await optionalJson<MigrationLedger>(ledgerPath);
		if (mode === "--plan") {
			const inventory = await json<MemosInventory>(required("--inventory-file"));
			if (inventory.creator !== config.creator || inventory.origin !== new URL(config.baseUrl).origin)
				throw new Error("MEMOS_INVENTORY_BINDING_MISMATCH");
			const plan = await buildMigrationPlan({
				inventory, contentRoot: config.contentRoot,
				state: config.stateFile ? await json<MemosSyncState>(config.stateFile) : undefined,
				excludedMemoNames: config.excludedMemoNames, verifiedBaselines: config.verifiedBaselines,
				existingLedger: ledger,
				existingDrafts: db ? (await db.query("SELECT * FROM dc_admin.drafts")).rows : undefined,
				existingRecords: db ? (await db.query("SELECT * FROM dc_admin.dynamic_records")).rows : undefined,
			});
			if (args.has("--output")) await save(required("--output"), plan);
			if (args.has("--mapping")) await writeFile(required("--mapping"), plan.mappingMarkdown, { flag: "wx", mode: 0o600 });
			console.log(JSON.stringify({ batchId: plan.batchId, sha256: plan.sha256,
				review: plan.entries.filter((e) => e.disposition === "quarantine_review").length,
				unverified: plan.entries.filter((e) => e.publishState === "pending_verify").length,
				issues: plan.issues.length, entries: plan.entries.length }));
			return;
		}
		const options = { db: db!, ownerId: config.ownerId, contentRoot: config.contentRoot };
		if (mode === "--apply") {
			const plan = await json<MigrationPlan>(required("--plan-file"));
			if (plan.creator !== config.creator || plan.origin !== new URL(config.baseUrl).origin)
				throw new Error("MEMOS_PLAN_BINDING_MISMATCH");
			const attachments = plan.entries.some((e) => (e.attachments ?? []).length);
			const memos = attachments ? await createClient() : undefined;
			if (attachments) {
				if (!config.media) throw new Error("OFFLINE_MEDIA_CONFIGURATION_REQUIRED");
				const profile = await memos!.json("/api/v1/instance/profile") as { version?: string };
				const me = await memos!.json("/api/v1/auth/me") as { user?: { name?: string } };
				if (profile.version !== "0.31.0" || me.user?.name !== plan.creator)
					throw new Error("MEMOS_IDENTITY_MISMATCH");
				// A null object store guarantees the upload worker cannot access R2.
				media = new MediaService(config.media, null, "", db);
			}
			const result = await executeMigrationPlan(plan, {
				...options, media, ledger,
				fetchAttachment: memos ? (a) => memos.bytes(`/file/${a.name}`, Number(a.size)) : undefined,
				persistLedger: async (document) => {
					if (!ledger) await save(required("--ledger"), document);
				},
			});
			console.log(JSON.stringify({ inserted: result.inserted.length, skipped: result.skipped.length, sha256: result.ledger.sha256 }));
		} else {
			if (!ledger) throw new Error("MIGRATION_LEDGER_REQUIRED");
			if (mode === "--verify") {
				const result = await verifyMigrationLedger(ledger, options);
				console.log(JSON.stringify({ ok: result.ok, checked: result.checked, conflicts: result.conflicts.length }));
				if (!result.ok) process.exitCode = 1;
			} else {
				const result = await rollbackMigrationBatch(ledger, {
					...options, persistRecovery: (report) => save(required("--recovery"), report),
				});
				console.log(JSON.stringify({ removed: result.removed.length, preserved: result.preserved.length }));
			}
		}
	} finally {
		try { await media?.close(); }
		finally { await client?.end(); }
	}
}

main().catch((error: unknown) => {
	// Driver/fetch errors can contain connection strings or authentication data.
	const code = error instanceof Error && /^[A-Z][A-Z_0-9]{0,79}$/u.test(error.message) ? error.message : "MIGRATION_FAILED";
	console.error(code);
	process.exitCode = 1;
});
