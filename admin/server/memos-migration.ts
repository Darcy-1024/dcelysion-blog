import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { glob } from "glob";
import { Marked } from "marked";
import sharp from "sharp";
import {
	isLegacyMixedDynamic,
	type StudioMediaSlot,
	type StudioRecordSnapshot,
	type StudioSourceReceipt,
} from "../shared/dynamic-studio.js";
import { frontmatter, inspect } from "../shared/editor.js";
import { contentIdentity, safeIdentity } from "../shared/identity.js";
import { controlledPath, type Queryable, uuid } from "./drafts.js";
import type { MediaService } from "./media.js";
import { inside } from "./paths.js";

type Row = Record<string, unknown>;
const memoName = /^memos\/[a-zA-Z0-9_-]+$/u;
const attachmentName = /^attachments\/[a-zA-Z0-9_-]+$/u;
const sha256 = /^[a-f0-9]{64}$/u;
const gitSha = /^[a-f0-9]{40}$/u;
const maxAttachmentBytes = 50 * 1024 * 1024;
const imageMime = /^image\/(jpeg|png|avif|webp|gif)$/u;
const imagePattern = /!\[([^\]]*)\]\((\S+?)(?:\s+["']([^"']*)["'])?\)/gu;
const parser = new Marked();

export interface MemosAttachment {
	name: string;
	filename?: string;
	type: string;
	size: string | number;
	externalLink?: string;
	memo: string;
	// Inventory-derived evidence, separate from the REST metadata.
	sha256?: string;
	pages?: number;
}
export interface MigrationMemo {
	name: string;
	creator: string;
	state: "NORMAL" | "ARCHIVED";
	visibility: "PUBLIC" | "PRIVATE" | "PROTECTED" | "SPACE";
	content: string;
	createTime: string;
	updateTime: string;
	parent?: string;
	pinned?: boolean;
	location?: { placeholder?: string } | null;
	relations?: { type: string; memo?: { name: string }; relatedMemo?: { name: string } }[];
	attachments?: MemosAttachment[];
}
export interface MemosReadClient {
	json(path: string): Promise<unknown>;
	bytes(path: string, limit?: number): Promise<Uint8Array>;
	base?: URL;
}
export interface MemosClientOptions {
	baseUrl: string;
	token: string;
	fetchImpl?: typeof fetch;
}
export interface InventoryOptions {
	creator: string;
	client: MemosReadClient;
	knownMemoNames?: readonly string[];
}
export interface MemosInventory {
	version: "0.31.0";
	creator: string;
	origin: string;
	records: Record<string, MigrationMemo | null>;
	sha256: string;
}

const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object")
		return Object.fromEntries(Object.entries(value)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, item]) => [key, canonical(item)]));
	return value;
}
const fingerprint = (value: unknown) => digest(JSON.stringify(canonical(value)));
function checked<T extends { sha256: string }>(document: T): void {
	const { sha256: checksum, ...payload } = document;
	if (fingerprint(payload) !== checksum) throw new Error("MIGRATION_CHECKSUM_MISMATCH");
}
function iso(value: unknown): string {
	const raw = String(value);
	// Astro/YAML treats an unzoned historical timestamp as UTC.
	const timestamp = Date.parse(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(raw) ? raw + "Z" : raw);
	if (!Number.isFinite(timestamp)) throw new Error("INVALID_DISPLAY_TIME");
	return new Date(timestamp).toISOString();
}
function object(value: unknown): Row {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("INVALID_MEMOS_RESPONSE");
	return value as Row;
}
function attachmentMetadata(a: MemosAttachment) {
	return {
		name: a.name, filename: a.filename ?? "", type: a.type,
		size: String(a.size), externalLink: a.externalLink ?? "", memo: a.memo,
	};
}
// Keep the digest compatible with scripts/memos-sync/content.mjs.
function semanticMemo(memo: MigrationMemo | null) {
	if (!memo) return null;
	return {
		name: memo.name, creator: memo.creator, state: memo.state, visibility: memo.visibility,
		content: memo.content, createTime: memo.createTime, updateTime: memo.updateTime,
		parent: memo.parent ?? "", pinned: memo.pinned ?? false, location: memo.location ?? null,
		attachments: (memo.attachments ?? []).map(attachmentMetadata),
		relations: (memo.relations ?? []).filter((r) => r.type === "COMMENT").map((r) => ({
			type: r.type, memo: r.memo?.name, relatedMemo: r.relatedMemo?.name,
		})),
	};
}
function validAttachment(a: MemosAttachment, name: string) {
	return attachmentName.test(a.name) && a.memo === name && !a.externalLink &&
		imageMime.test(a.type) && /^\d+$/u.test(String(a.size)) &&
		Number(a.size) > 0 && Number(a.size) <= maxAttachmentBytes;
}
function validateMemo(value: unknown, creator: string): MigrationMemo {
	const memo = object(value) as unknown as MigrationMemo;
	if (!memoName.test(memo.name) || memo.creator !== creator ||
		!["NORMAL", "ARCHIVED"].includes(memo.state) ||
		!["PUBLIC", "PRIVATE", "PROTECTED", "SPACE"].includes(memo.visibility) ||
		typeof memo.content !== "string" || !Number.isFinite(Date.parse(memo.createTime)) ||
		!Number.isFinite(Date.parse(memo.updateTime)) ||
		!Array.isArray(memo.attachments ?? []) || !Array.isArray(memo.relations ?? []))
		throw new Error("INVALID_MEMO_CONTRACT");
	return memo;
}
function publicMemo(memo: MigrationMemo) {
	return memo.state === "NORMAL" && memo.visibility === "PUBLIC";
}
function relatedMemo(memo: MigrationMemo) {
	return !!memo.parent || (memo.relations ?? []).some((r) => r.type === "COMMENT");
}

// Reuse the existing pinned, read-only HTTP client (GET, bounded bodies, no PAT redirects).
export async function createMemosMigrationClient(options: MemosClientOptions): Promise<MemosReadClient> {
	const modulePath = new URL("../../scripts/memos-sync/client.mjs", import.meta.url).href;
	const { MemosClient } = await import(modulePath) as {
		MemosClient: new (options: MemosClientOptions) => MemosReadClient;
	};
	return new MemosClient(options);
}
async function pages(client: MemosReadClient, path: string, key: string, params = {}) {
	const items: unknown[] = [];
	const seen = new Set<string>();
	let token = "";
	for (let page = 0; page < 100; page++) {
		const query = new URLSearchParams({ ...params, pageSize: "100", ...(token ? { pageToken: token } : {}) });
		const response = object(await client.json(`${path}?${query}`));
		const list = response[key] ?? [];
		if (!Array.isArray(list) || Object.keys(response).some((k) => k !== key && k !== "nextPageToken"))
			throw new Error("INVALID_MEMOS_PAGE");
		items.push(...list);
		if (items.length > 10000) throw new Error("MEMOS_INVENTORY_LIMIT");
		const next = response.nextPageToken ?? "";
		if (typeof next !== "string" || seen.has(next)) throw new Error("INVALID_MEMOS_PAGE_TOKEN");
		if (!next) return items;
		seen.add(next);
		token = next;
	}
	throw new Error("MEMOS_INVENTORY_LIMIT");
}
async function proof(client: MemosReadClient, creator: string) {
	if (object(await client.json("/api/v1/instance/profile")).version !== "0.31.0")
		throw new Error("MEMOS_VERSION_MISMATCH");
	if (object(object(await client.json("/api/v1/auth/me")).user).name !== creator)
		throw new Error("MEMOS_CREATOR_MISMATCH");
}
async function inventoryPass(options: InventoryOptions) {
	const { client, creator } = options;
	await proof(client, creator);
	const listed = new Map<string, MigrationMemo>();
	for (const state of ["NORMAL", "ARCHIVED"]) {
		for (const value of await pages(client, "/api/v1/memos", "memos", {
			state, filter: `creator == "${creator}"`, orderBy: "update_time asc",
		})) {
			const memo = validateMemo(value, creator);
			if (memo.state !== state || listed.has(memo.name)) throw new Error("MEMOS_LIST_CHANGED");
			listed.set(memo.name, memo);
		}
	}
	const records: MemosInventory["records"] = {};
	for (const name of [...new Set([...listed.keys(), ...(options.knownMemoNames ?? [])])].sort()) {
		if (!memoName.test(name)) throw new Error("INVALID_MEMO_NAME");
		let detail: unknown;
		try {
			detail = await client.json(`/api/v1/${name}`);
		} catch (error) {
			if ((error as { status?: number }).status !== 404 || listed.has(name)) throw error;
			records[name] = null;
			continue;
		}
		const memo = validateMemo(detail, creator);
		if (memo.name !== name || !listed.has(name) ||
			fingerprint(semanticMemo(memo)) !== fingerprint(semanticMemo(listed.get(name)!)))
			throw new Error("MEMOS_LIST_DETAIL_MISMATCH");
		const attachments = (await pages(client, `/api/v1/${name}/attachments`, "attachments")) as MemosAttachment[];
		if (fingerprint(attachments.map(attachmentMetadata)) !== fingerprint((memo.attachments ?? []).map(attachmentMetadata)))
			throw new Error("MEMOS_ATTACHMENT_LIST_MISMATCH");
		const verified: MemosAttachment[] = [];
		for (const attachment of attachments) {
			const a = attachmentMetadata(attachment);
			if (!validAttachment(a, name)) { verified.push(a); continue; }
			const bytes = await client.bytes(`/file/${a.name}`, Number(a.size));
			if (bytes.byteLength !== Number(a.size)) throw new Error("MEMOS_ATTACHMENT_SIZE_MISMATCH");
			const checksum = digest(bytes);
			let imagePages: number | undefined;
			try {
				const metadata = await sharp(bytes, { animated: true, limitInputPixels: 64_000_000 }).metadata();
				const format = metadata.format === "heif" ? "avif" : metadata.format;
				if (`image/${format}` === a.type && metadata.width && metadata.height)
					imagePages = metadata.pages ?? 1;
			} catch { /* The planner quarantines undecodable attachments. */ }
			verified.push({ ...a, sha256: checksum, pages: imagePages });
		}
		records[name] = {
			name: memo.name, creator: memo.creator, state: memo.state, visibility: memo.visibility,
			content: memo.content, createTime: memo.createTime, updateTime: memo.updateTime,
			parent: memo.parent, pinned: memo.pinned, location: memo.location,
			relations: memo.relations ?? [], attachments: verified,
		};
	}
	await proof(client, creator);
	return records;
}

export async function collectMemosInventory(options: InventoryOptions): Promise<MemosInventory> {
	if (!/^users\/[a-zA-Z0-9_-]+$/u.test(options.creator)) throw new Error("INVALID_MEMOS_CREATOR");
	const first = await inventoryPass(options);
	const second = await inventoryPass(options);
	if (fingerprint(first) !== fingerprint(second)) throw new Error("MEMOS_INVENTORY_CHANGED");
	const result = { version: "0.31.0" as const, creator: options.creator,
		origin: options.client.base?.origin ?? "", records: second };
	return { ...result, sha256: fingerprint(result) };
}

export interface MemosSyncEntry {
	active: boolean;
	path: string;
	slug: string;
	firstPublished: string;
	sourceDigest?: string;
	attachments?: Record<string, { path: string; sha256: string; originalSha256: string }>;
}
export interface MemosSyncState {
	entries: Record<string, MemosSyncEntry>;
	files: Record<string, string>;
	binding?: { creator?: string; baseUrl?: string };
}
export type MigrationDisposition = "excluded_manual" | "takeover_public" | "import_private" |
	"import_archived" | "import_withdrawn" | "tombstone_deleted" | "quarantine_review";
export interface VerifiedMigrationBaseline {
	commit: string;
	blob: string;
	sourceHash: string;
	receipts: StudioSourceReceipt[];
}
export interface MigrationAttachment extends MemosAttachment {
	sha256: string;
	mediaId: string;
}
export interface MigrationEntry {
	memoName: string;
	disposition: MigrationDisposition;
	reason?: string;
	draftId?: string;
	path?: string;
	slug?: string;
	firstPublished?: string;
	sourceId?: string | null;
	managementState?: "normal" | "archived";
	publishState?: "live" | "pending_verify" | "unpublished" | "withdrawn";
	snapshot?: StudioRecordSnapshot;
	attachments?: MigrationAttachment[];
	baseline?: VerifiedMigrationBaseline;
	fingerprint?: string;
}
export interface MigrationPlan {
	version: 1;
	batchId: string;
	createdAt: string;
	inventorySha256: string;
	creator: string;
	origin: string;
	entries: MigrationEntry[];
	historicalFiles: Record<string, string>;
	absentPaths: string[];
	issues: string[];
	mappingMarkdown: string;
	sha256: string;
}
export interface MigrationLedger {
	version: 1;
	ownerId: number;
	plan: MigrationPlan;
	baselineDraftIds: string[];
	sha256: string;
}
export interface MigrationPlanOptions {
	inventory: MemosInventory;
	contentRoot: string;
	state?: MemosSyncState;
	excludedMemoNames?: readonly string[];
	existingDrafts?: readonly Row[];
	existingRecords?: readonly Row[];
	existingLedger?: MigrationLedger;
	verifiedBaselines?: Record<string, VerifiedMigrationBaseline>;
}
type PlannedRecord = MigrationEntry & Required<Pick<MigrationEntry,
	"draftId" | "path" | "slug" | "sourceId" | "managementState" | "publishState" | "snapshot" | "fingerprint">>;
function isRecord(entry: MigrationEntry): entry is PlannedRecord {
	return ["takeover_public", "import_private", "import_archived", "import_withdrawn"].includes(entry.disposition);
}
function safeFilePath(path: string) {
	if (path.startsWith("images/")) {
		if (!/^images\/[a-zA-Z0-9_.-]+\.(?:avif|webp|gif|png|jpe?g)$/iu.test(path) ||
			path.includes("..")) throw new Error("INVALID_HISTORICAL_IMAGE_PATH");
	} else controlledPath(path, "dynamic");
	return path;
}
async function dynamicRoot(contentRoot: string) {
	const root = await realpath(contentRoot);
	const folder = resolve(root, "src/content/dynamic");
	if (await realpath(folder) !== folder) throw new Error("UNSAFE_DYNAMIC_ROOT");
	return folder;
}
async function fileBytes(root: string, relativePath: string): Promise<Buffer | null> {
	const path = resolve(root, safeFilePath(relativePath));
	if (!inside(root, path)) throw new Error("UNSAFE_HISTORICAL_PATH");
	// Reject symlinks in any component, including a missing file below a symlinked directory.
	let parent = root;
	for (const part of relativePath.split("/")) {
		parent = resolve(parent, part);
		try {
			if ((await lstat(parent)).isSymbolicLink()) throw new Error("UNSAFE_HISTORICAL_PATH");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}
	if (!(await lstat(path)).isFile() || !inside(root, await realpath(path)))
		throw new Error("UNSAFE_HISTORICAL_PATH");
	return readFile(path);
}
function markdownImages(body: string) {
	const tokens = parser.lexer(body);
	let imageCount = 0;
	parser.walkTokens(tokens, (token) => {
		if (token.type === "html") throw new Error("UNSUPPORTED_RAW_HTML");
		if (token.type === "image") {
			if (!new RegExp(`^${imagePattern.source}$`, "u").test(token.raw))
				throw new Error("AMBIGUOUS_IMAGE_SYNTAX");
			imageCount++;
		}
		if (token.type === "link" && /\/file\/attachments\//iu.test(token.href))
			throw new Error("UNSUPPORTED_ATTACHMENT_LINK");
	});
	const matches = [...body.matchAll(imagePattern)];
	if (matches.length !== imageCount) throw new Error("AMBIGUOUS_IMAGE_SYNTAX");
	return matches;
}
function attachmentUid(url: string, origin: string) {
	const base = origin || "https://memos.invalid";
	const parsed = new URL(url, base);
	const match = /^\/file\/(attachments\/[a-zA-Z0-9_-]+)(?:\/[^/]*)?$/u.exec(parsed.pathname);
	if (!match || parsed.origin !== base || parsed.search || parsed.hash || parsed.username || parsed.password)
		throw new Error("UNSUPPORTED_IMAGE_REFERENCE");
	return match[1];
}
function validateAttachments(memo: MigrationMemo, historical: boolean) {
	const seen = new Set<string>();
	for (const a of memo.attachments ?? []) {
		if (!validAttachment(a, memo.name) || !sha256.test(a.sha256 ?? "") || !a.pages ||
			seen.has(a.name) || (!historical && (a.type === "image/gif" || a.pages > 1)))
			throw new Error("UNSUPPORTED_ATTACHMENT");
		seen.add(a.name);
	}
}
function snapshot(slug: string, markdown: string, visibility: "public" | "private",
	displayTime: string, media: StudioMediaSlot[]): StudioRecordSnapshot {
	const metadata = inspect(markdown, "dynamic");
	if (metadata.errors.length || !frontmatter(markdown)) throw new Error("INVALID_DYNAMIC_FRONTMATTER");
	const body = markdown.slice(frontmatter(markdown)!.bodyStart);
	const values = metadata.values;
	const strings = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === "string") ? value : [];
	if (Buffer.byteLength(markdown) > 524288 || markdown.includes("\0")) throw new Error("DYNAMIC_SOURCE_LIMIT");
	return {
		rev: 1, slug, markdown, content: body, mode: "markdown", visibility,
		displayTime, displayTimeMode: "custom", isLegacyMixed: isLegacyMixedDynamic(body),
		pinned: values.pinned === true, location: typeof values.location === "string" ? values.location : "",
		topics: strings(values.topics), refs: strings(values.refs), media, bilibili: null,
	};
}
function pathKey(path: unknown) { return String(path).replace(/\.(md|mdx)$/iu, "").toLowerCase(); }
function slugKey(slug: unknown) { return String(slug).toLowerCase(); }
function collision(entry: PlannedRecord, drafts: readonly Row[], records: readonly Row[]) {
	return drafts.some((d) => d.kind === "dynamic" && d.id !== entry.draftId &&
		(pathKey(d.path) === pathKey(entry.path) || slugKey(d.content_id) === slugKey(entry.slug) ||
			(d.source_id != null && pathKey(d.source_id) === pathKey(entry.path)))) ||
		records.some((r) => r.draft_id !== entry.draftId && slugKey(r.slug) === slugKey(entry.slug));
}
function validBaseline(baseline: VerifiedMigrationBaseline | undefined, source: string): baseline is VerifiedMigrationBaseline {
	const bytes = Buffer.from(source);
	const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
	return !!baseline && gitSha.test(baseline.commit) && baseline.blob === blob &&
		baseline.sourceHash === digest(bytes) && baseline.receipts.length === 2 &&
		["cloudflare", "edgeone"].every((source) => baseline.receipts.some((r) =>
			r.source === source && r.state === "synced" && r.sha === baseline.commit &&
			Number.isFinite(Date.parse(r.checkedAt ?? ""))));
}
function newId(old?: string) { return old === undefined ? randomUUID() : uuid(old); }
function quarantined(name: string, reason: string): MigrationEntry {
	return { memoName: name, disposition: "quarantine_review", reason };
}
function checkLocalIdentity(path: string, slug: string, markdown: string) {
	const identity = contentIdentity(path, markdown);
	if (!identity.reliable || identity.id !== slug || !safeIdentity(slug))
		throw new Error("DYNAMIC_SLUG_MISMATCH");
}
async function historicalSnapshot(root: string, state: MemosSyncState, entry: MemosSyncEntry,
	memo: MigrationMemo, markdown: string): Promise<StudioRecordSnapshot> {
	checkLocalIdentity(entry.path, entry.slug, markdown);
	const time = iso(entry.firstPublished);
	const values = inspect(markdown, "dynamic").values;
	if (iso(values.published) !== time || values.draft === true) throw new Error("PUBLICATION_TIME_OR_DRAFT_MISMATCH");
	const body = markdown.slice(frontmatter(markdown)?.bodyStart ?? 0);
	const media: StudioMediaSlot[] = [];
	for (const match of markdownImages(body)) {
		if (!match[2].startsWith("./images/")) throw new Error("NON_HISTORICAL_IMAGE");
		const path = match[2].slice(2);
		const bytes = await fileBytes(root, path);
		const checksum = state.files[path];
		if (!bytes || !checksum || digest(bytes) !== checksum) throw new Error("HISTORICAL_IMAGE_MISMATCH");
		media.push({ slotId: `historical-${media.length + 1}`, mediaId: null, alt: match[1],
			url: match[2], fullUrl: match[2], previewUrl: `/api/content/dynamic-media?path=${encodeURIComponent(path)}`,
			fileName: basename(path), size: bytes.length, digest: checksum, isHistoricalLocal: true, uploadState: "uploaded" });
	}
	// The sync ledger links exported image bytes to original attachment bytes.
	const mapped = entry.attachments ?? {};
	for (const a of memo.attachments ?? []) {
		const image = mapped[a.name.slice("attachments/".length)];
		if (!image || image.originalSha256 !== a.sha256 || state.files[image.path] !== image.sha256 ||
			!media.some((slot) => slot.url === `./${image.path}`))
			throw new Error("HISTORICAL_ATTACHMENT_MISMATCH");
	}
	if (Object.keys(mapped).length !== (memo.attachments ?? []).length)
		throw new Error("HISTORICAL_ATTACHMENT_MISMATCH");
	return snapshot(entry.slug, markdown, "public", time, media);
}
function privateSnapshot(memo: MigrationMemo, path: string, slug: string, time: string,
	attachments: MigrationAttachment[], origin: string) {
	const media: StudioMediaSlot[] = [];
	const used = new Set<string>();
	const slot = (a: MigrationAttachment, alt: string) => {
		const url = `/__managed-media/${a.mediaId}/original`;
		media.push({ slotId: `attachment-${media.length + 1}`, mediaId: a.mediaId, alt, url,
			fullUrl: url, previewUrl: url, fileName: a.filename ?? a.name, digest: a.sha256,
			size: Number(a.size), mime: a.type, uploadState: "uploaded" });
		used.add(a.name);
		return url;
	};
	let body = "", offset = 0;
	for (const match of markdownImages(memo.content)) {
		const name = attachmentUid(match[2], origin);
		const attachment = attachments.find((a) => a.name === name);
		if (!attachment) throw new Error("UNOWNED_ATTACHMENT");
		body += memo.content.slice(offset, match.index) + match[0].replace(match[2], slot(attachment, match[1]));
		offset = match.index + match[0].length;
	}
	body += memo.content.slice(offset);
	for (const a of attachments) if (!used.has(a.name)) body += `\n\n![图片](${slot(a, "图片")})`;
	if (/\/file\/attachments\//iu.test(body) || (origin && body.includes(origin)))
		throw new Error("UNRESOLVED_MEMOS_REFERENCE");
	const markdown = `---\npublished: ${time}\nslug: ${JSON.stringify(slug)}\ndraft: true\n` +
		(memo.pinned ? "pinned: true\n" : "") +
		(memo.location?.placeholder ? `location: ${JSON.stringify(memo.location.placeholder)}\n` : "") + `---\n\n${body}`;
	checkLocalIdentity(path, slug, markdown);
	return snapshot(slug, markdown, "private", time, media);
}

export async function buildMigrationPlan(options: MigrationPlanOptions): Promise<MigrationPlan> {
	const { inventory, state, existingLedger } = options;
	checked(inventory);
	if (existingLedger) { checked(existingLedger); checked(existingLedger.plan); }
	if (inventory.version !== "0.31.0" || (state?.binding?.creator && state.binding.creator !== inventory.creator) ||
		(state?.binding?.baseUrl && new URL(state.binding.baseUrl).origin !== inventory.origin))
		throw new Error("MEMOS_STATE_BINDING_MISMATCH");
	const excluded = new Set(options.excludedMemoNames ?? []);
	for (const name of excluded) {
		if (!memoName.test(name)) throw new Error("INVALID_EXCLUDED_MEMO_NAME");
		if (state && Object.hasOwn(state.entries, name)) throw new Error("EXCLUDED_MANAGED_MEMO");
	}
	const root = await dynamicRoot(options.contentRoot);
	const issues: string[] = [];
	const historicalFiles: Record<string, string> = {};
	const absentPaths: string[] = [];
	for (const [path, checksum] of Object.entries(state?.files ?? {})) {
		try {
			const bytes = await fileBytes(root, path);
			if (!sha256.test(checksum) || !bytes || digest(bytes) !== checksum) throw new Error("FILE_MISMATCH");
			historicalFiles[path] = checksum;
		} catch { issues.push(`HISTORICAL_FILE_MISMATCH: ${path}`); }
		if (!path.startsWith("images/") && !Object.values(state!.entries).some((entry) => entry.active && entry.path === path))
			issues.push(`UNCLAIMED_MANAGED_MARKDOWN: ${path}`);
	}
	const local: { path: string; slug: string }[] = [];
	for (const path of await glob("**/*.md", { cwd: root, nodir: true, follow: false })) {
		const bytes = await fileBytes(root, path);
		if (bytes) local.push({ path, slug: contentIdentity(path, bytes.toString("utf8")).id });
	}
	const entries: MigrationEntry[] = [];
	const previous = new Map(existingLedger?.plan.entries.map((e) => [e.memoName, e]));
	for (const name of [...new Set([...Object.keys(inventory.records), ...Object.keys(state?.entries ?? {})])].sort()) {
		if (!memoName.test(name)) throw new Error("INVALID_MEMO_NAME");
		if (excluded.has(name)) { entries.push({ memoName: name, disposition: "excluded_manual" }); continue; }
		const mapped = state?.entries[name];
		const memo = inventory.records[name];
		try {
			if (mapped) {
				controlledPath(mapped.path, "dynamic");
				if (mapped.path !== `${mapped.slug}.md` || !safeIdentity(mapped.slug) ||
					typeof mapped.active !== "boolean") throw new Error("INVALID_STATE_IDENTITY");
				iso(mapped.firstPublished);
				if (!mapped.active) {
					if (await fileBytes(root, mapped.path) || Object.hasOwn(state!.files, mapped.path))
						throw new Error("WITHDRAWN_FILE_PRESENT");
					absentPaths.push(mapped.path);
				}
			}
			if (memo === null && mapped?.active === false) {
				entries.push({ memoName: name, disposition: "tombstone_deleted", path: mapped.path,
					slug: mapped.slug, firstPublished: iso(mapped.firstPublished) });
				continue;
			}
			if (!memo) throw new Error("MEMO_NOT_CONFIRMED");
			validateMemo(memo, inventory.creator);
			if (memo.name !== name || relatedMemo(memo)) throw new Error("MEMO_RELATION_OR_IDENTITY");
			if (mapped?.sourceDigest && mapped.sourceDigest !== fingerprint(semanticMemo(memo)))
				throw new Error("MEMO_CHANGED_SINCE_SYNC");
			const historical = mapped?.active === true;
			validateAttachments(memo, historical);
			if ((historical && !publicMemo(memo)) || (!mapped && publicMemo(memo)))
				throw new Error("PUBLIC_MEMO_MAPPING_MISMATCH");
			const disposition: MigrationDisposition = historical ? "takeover_public" : mapped?.active === false ? "import_withdrawn" :
				memo.state === "ARCHIVED" ? "import_archived" : "import_private";
			const slug = mapped?.slug ?? `memos-${digest(`${inventory.creator}:${name}`).slice(0, 24)}`;
			const path = mapped?.path ?? `${slug}.md`;
			const firstPublished = iso(mapped?.firstPublished ?? memo.createTime);
			const old = previous.get(name);
			const draftId = newId(old?.draftId);
			if (local.some((f) => (pathKey(f.path) === pathKey(path) || slugKey(f.slug) === slugKey(slug)) &&
				(!historical || f.path !== path))) throw new Error("LOCAL_PATH_OR_SLUG_COLLISION");
			const attachments = historical ? [] : (memo.attachments ?? []).map((a): MigrationAttachment => ({
				...a, sha256: a.sha256!, mediaId: newId(old?.attachments?.find((item) => item.name === a.name)?.mediaId),
			}));
			let record: StudioRecordSnapshot;
			let baseline: VerifiedMigrationBaseline | undefined;
			if (historical) {
				const bytes = await fileBytes(root, path);
				if (!bytes || !state!.files[path] || digest(bytes) !== state!.files[path])
					throw new Error("HISTORICAL_MARKDOWN_MISMATCH");
				const source = bytes.toString("utf8");
				if (!Buffer.from(source).equals(bytes)) throw new Error("INVALID_UTF8");
				record = await historicalSnapshot(root, state!, mapped!, memo, source);
				baseline = options.verifiedBaselines?.[name] ?? old?.baseline;
				if (baseline && !validBaseline(baseline, source)) throw new Error("INVALID_VERIFIED_BASELINE");
			} else record = privateSnapshot(memo, path, slug, firstPublished, attachments, inventory.origin);
			const detail = {
				memoName: name, disposition, draftId, path, slug, firstPublished,
				sourceId: historical ? path : null,
				managementState: memo.state === "ARCHIVED" ? "archived" as const : "normal" as const,
				publishState: historical ? (baseline ? "live" as const : "pending_verify" as const) :
					disposition === "import_withdrawn" ? "withdrawn" as const : "unpublished" as const,
				snapshot: record, attachments, ...(baseline ? { baseline } : {}),
			};
			const planned = { ...detail, fingerprint: fingerprint(detail) };
			if (collision(planned, options.existingDrafts ?? [], options.existingRecords ?? []))
				throw new Error("DB_PATH_OR_SLUG_COLLISION");
			const existingDraft = options.existingDrafts?.find((d) => d.id === draftId);
			const existingRecord = options.existingRecords?.find((r) => r.draft_id === draftId);
			if ((existingDraft && (!existingLedger || existingDraft.owner_id !== existingLedger.ownerId ||
				existingDraft.creation_payload !== planned.fingerprint || existingDraft.revision !== 1 ||
				existingDraft.source !== record.markdown ||
				Number(new Date(String(existingDraft.updated_at))) !== Date.parse(existingLedger.plan.createdAt))) ||
				(existingRecord && (!existingLedger || existingRecord.slug !== slug ||
					(existingRecord.updated_at != null &&
						Number(new Date(String(existingRecord.updated_at))) !== Date.parse(existingLedger.plan.createdAt)))))
				throw new Error("EXISTING_MIGRATION_RECORD_MODIFIED");
			entries.push(planned);
		} catch (error) {
			const reason = error instanceof Error && /^[A-Z][A-Z_0-9]{0,79}$/u.test(error.message)
				? error.message : "MIGRATION_CONFLICT";
			entries.push(quarantined(name, reason));
		}
	}
	const planned = entries.filter(isRecord);
	for (const e of planned) {
		if (planned.some((other) => other !== e && (other.draftId === e.draftId ||
			pathKey(other.path) === pathKey(e.path) || slugKey(other.slug) === slugKey(e.slug)))) {
			e.disposition = "quarantine_review";
			e.reason = "MIGRATION_IDENTITY_COLLISION";
		}
	}
	const mappingMarkdown = [
		"| Memo | Disposition | Draft UUID | Path | Display time | Reason |",
		"| --- | --- | --- | --- | --- | --- |",
		...entries.map((e) => [e.memoName, e.disposition, e.draftId, e.path, e.firstPublished, e.reason]
			.map((v) => String(v ?? "").replace(/[|\r\n]/gu, " ")).join(" | ")).map((line) => `| ${line} |`),
	].join("\n") + "\n";
	const plan = { version: 1 as const, batchId: existingLedger?.plan.batchId ?? randomUUID(),
		createdAt: existingLedger?.plan.createdAt ?? new Date().toISOString(), inventorySha256: inventory.sha256,
		creator: inventory.creator, origin: inventory.origin,
		entries, historicalFiles, absentPaths: [...new Set(absentPaths)].sort(), issues, mappingMarkdown };
	return { ...plan, sha256: fingerprint(plan) };
}

// The fallback requires a dedicated connection (pg.Client), never a pg.Pool.
// PGlite can supply its transaction callback directly.
export interface MigrationDatabase extends Queryable {
	transaction?<T>(operation: (tx: Queryable) => Promise<T>): Promise<T>;
}
export interface MigrationExecutionOptions {
	db: MigrationDatabase;
	ownerId: number;
	contentRoot: string;
	media?: Pick<MediaService, "upload" | "idle" | "info">;
	fetchAttachment?: (attachment: MigrationAttachment) => Promise<Uint8Array>;
	ledger?: MigrationLedger;
	// Persist before the first write so interrupted executions retain their UUIDs.
	persistLedger?: (ledger: MigrationLedger) => Promise<void>;
}
export interface MigrationExecutionResult {
	ledger: MigrationLedger;
	inserted: string[];
	skipped: string[];
}
export interface MigrationVerificationOptions {
	db: MigrationDatabase;
	ownerId: number;
	contentRoot: string;
}
export interface MigrationVerificationResult {
	ok: boolean;
	checked: number;
	conflicts: { draftId?: string; reason: string }[];
}
export interface MigrationRecoveryReport {
	batchId: string;
	removed: string[];
	preserved: { draftId: string; reason: string; rows: MigrationRows }[];
	// Uploaded private originals remain available for recovery or replay.
	retainedMediaIds: string[];
}
export interface MigrationRollbackOptions extends MigrationVerificationOptions {
	persistRecovery?: (report: MigrationRecoveryReport) => Promise<void>;
}
interface MigrationRows {
	draft: Row | null;
	record: Row | null;
	revisions: Row[];
	saves: Row[];
	jobs: Row[];
	requests: Row[];
	refs: Row[];
}

async function transaction<T>(db: MigrationDatabase, operation: (tx: Queryable) => Promise<T>): Promise<T> {
	if (db.transaction) return db.transaction(operation);
	await db.query("BEGIN");
	try {
		const result = await operation(db);
		await db.query("COMMIT");
		return result;
	} catch (error) {
		await db.query("ROLLBACK");
		throw error;
	}
}
function validateOwner(ownerId: number) {
	if (!Number.isSafeInteger(ownerId) || ownerId < 1 || ownerId > 2147483647)
		throw new Error("INVALID_MIGRATION_OWNER");
}
function validatePlan(plan: MigrationPlan) {
	checked(plan);
	if (plan.version !== 1 || iso(plan.createdAt) !== plan.createdAt) throw new Error("INVALID_MIGRATION_PLAN");
	uuid(plan.batchId);
	if (!/^users\/[a-zA-Z0-9_-]+$/u.test(plan.creator)) throw new Error("INVALID_MEMOS_CREATOR");
	if (plan.issues.length || plan.entries.some((e) => e.disposition === "quarantine_review"))
		throw new Error("MIGRATION_REVIEW_REQUIRED");
	const draftIds = new Set<string>();
	const mediaIds = new Set<string>();
	for (const entry of plan.entries.filter(isRecord)) {
		const { fingerprint: expected, ...detail } = entry;
		if (fingerprint(detail) !== expected || !entry.snapshot || !entry.path ||
			entry.snapshot.rev !== 1 || entry.snapshot.slug !== entry.slug ||
			entry.snapshot.mode !== "markdown" || entry.snapshot.displayTimeMode !== "custom" ||
			entry.snapshot.displayTime !== entry.firstPublished)
			throw new Error("INVALID_MIGRATION_ENTRY");
		uuid(entry.draftId);
		if (draftIds.has(entry.draftId)) throw new Error("DUPLICATE_MIGRATION_DRAFT");
		draftIds.add(entry.draftId);
		controlledPath(entry.path, "dynamic");
		checkLocalIdentity(entry.path, entry.slug, entry.snapshot.markdown);
		if (entry.disposition === "takeover_public") {
			if (!validBaseline(entry.baseline, entry.snapshot.markdown) || entry.publishState !== "live")
				throw new Error("PUBLIC_BASELINE_VERIFICATION_REQUIRED");
			if (entry.sourceId !== entry.path || entry.snapshot.visibility !== "public" ||
				entry.managementState !== "normal" || plan.historicalFiles[entry.path] !== digest(entry.snapshot.markdown) ||
				(entry.attachments ?? []).length || entry.snapshot.media.some((slot) =>
					slot.mediaId || !slot.isHistoricalLocal || !slot.url?.startsWith("./images/") ||
					plan.historicalFiles[slot.url.slice(2)] !== slot.digest))
				throw new Error("INVALID_PUBLIC_TAKEOVER");
		} else {
			if (entry.sourceId !== null || entry.snapshot.visibility !== "private" ||
				inspect(entry.snapshot.markdown, "dynamic").values.draft !== true ||
				entry.baseline || entry.publishState !== (entry.disposition === "import_withdrawn" ? "withdrawn" : "unpublished") ||
				(entry.disposition === "import_archived" && entry.managementState !== "archived") ||
				(entry.disposition === "import_private" && entry.managementState !== "normal"))
				throw new Error("INVALID_PRIVATE_IMPORT");
			const attachments = entry.attachments ?? [];
			for (const a of attachments) {
				uuid(a.mediaId);
				if (mediaIds.has(a.mediaId)) throw new Error("DUPLICATE_MIGRATION_MEDIA");
				mediaIds.add(a.mediaId);
				if (!validAttachment(a, entry.memoName) || !sha256.test(a.sha256) ||
					!entry.snapshot.media.some((slot) => slot.mediaId === a.mediaId))
					throw new Error("INVALID_PRIVATE_ATTACHMENT");
			}
			for (const slot of entry.snapshot.media) {
				const a = attachments.find((item) => item.mediaId === slot.mediaId);
				if (!a || slot.isHistoricalLocal || slot.digest !== a.sha256 ||
					slot.url !== `/__managed-media/${a.mediaId}/original` ||
					!entry.snapshot.markdown.includes(slot.url))
					throw new Error("INVALID_PRIVATE_MEDIA_SLOT");
			}
		}
	}
}
function validateLedger(ledger: MigrationLedger, ownerId: number) {
	validateOwner(ownerId);
	checked(ledger);
	if (ledger.version !== 1 || ledger.ownerId !== ownerId) throw new Error("MIGRATION_OWNER_MISMATCH");
	validatePlan(ledger.plan);
}
async function verifyHistoricalFiles(plan: MigrationPlan, contentRoot: string) {
	const root = await dynamicRoot(contentRoot);
	for (const [path, checksum] of Object.entries(plan.historicalFiles)) {
		const bytes = await fileBytes(root, path);
		if (!bytes || digest(bytes) !== checksum) throw new Error(`HISTORICAL_FILE_CHANGED: ${path}`);
	}
	for (const path of plan.absentPaths)
		if (await fileBytes(root, path)) throw new Error(`WITHDRAWN_FILE_REAPPEARED: ${path}`);
	// Recheck the filesystem namespace at apply time, including explicit slugs.
	for (const path of await glob("**/*.md", { cwd: root, nodir: true, follow: false })) {
		const bytes = await fileBytes(root, path);
		if (!bytes) continue;
		const slug = contentIdentity(path, bytes.toString("utf8")).id;
		if (plan.entries.filter(isRecord).some((e) =>
			(pathKey(path) === pathKey(e.path) || slugKey(slug) === slugKey(e.slug)) &&
			(e.sourceId !== path || digest(bytes) !== plan.historicalFiles[path])))
			throw new Error("LOCAL_PATH_OR_SLUG_COLLISION");
	}
}
async function entryFilesUnchanged(root: string, entry: PlannedRecord, plan: MigrationPlan) {
	try {
		const bytes = await fileBytes(root, entry.path);
		if (!entry.sourceId) return bytes === null;
		if (!bytes || digest(bytes) !== plan.historicalFiles[entry.path]) return false;
		for (const slot of entry.snapshot.media) {
			const path = slot.url!.slice(2);
			const image = await fileBytes(root, path);
			if (!image || digest(image) !== plan.historicalFiles[path]) return false;
		}
		return true;
	} catch { return false; }
}
async function readRows(db: Queryable, id: string): Promise<MigrationRows> {
	const rows = async (sql: string, values: unknown[] = [id]) => (await db.query(sql, values)).rows;
	return {
		draft: (await rows("SELECT to_jsonb(d) AS document FROM dc_admin.drafts d WHERE id=$1"))[0]?.document as Row ?? null,
		record: (await rows("SELECT to_jsonb(r) AS document FROM dc_admin.dynamic_records r WHERE draft_id=$1"))[0]?.document as Row ?? null,
		revisions: (await rows("SELECT to_jsonb(m) AS document FROM dc_admin.dynamic_revision_meta m WHERE draft_id=$1 ORDER BY revision")).map((r) => r.document as Row),
		saves: (await rows("SELECT to_jsonb(s) AS document FROM dc_admin.draft_saves s WHERE draft_id=$1")).map((r) => r.document as Row),
		jobs: (await rows("SELECT to_jsonb(j) AS document FROM dc_admin.jobs j WHERE draft_id=$1")).map((r) => r.document as Row),
		requests: (await rows("SELECT to_jsonb(p) AS document FROM dc_admin.dynamic_publish_requests p WHERE draft_id=$1")).map((r) => r.document as Row),
		refs: await rows("SELECT media_id::text,kind,ref_id FROM dc_admin.media_refs WHERE ref_id=$1 OR ref_id LIKE $1||':%' ORDER BY media_id,kind,ref_id"),
	};
}
function expectedDraft(entry: PlannedRecord, ledger: MigrationLedger): Row {
	const s = entry.snapshot;
	return {
		id: entry.draftId, owner_id: ledger.ownerId, kind: "dynamic", path: entry.path,
		content_id: entry.slug, source_id: entry.sourceId, base_commit: entry.baseline?.commit ?? null,
		base_blob: entry.baseline?.blob ?? null, base_hash: entry.baseline?.sourceHash ?? null,
		base_source: entry.sourceId ? s.markdown : null, source: s.markdown, revision: 1,
		copied_from: null, snapshot: false, last_request: entry.draftId,
		last_payload: entry.fingerprint, creation_payload: entry.fingerprint,
		created_at: ledger.plan.createdAt, updated_at: ledger.plan.createdAt,
	};
}
function expectedRecord(entry: PlannedRecord, ledger: MigrationLedger): Row {
	const s = entry.snapshot;
	const live = entry.disposition === "takeover_public";
	return {
		draft_id: entry.draftId, owner_id: ledger.ownerId, slug: entry.slug, visibility: s.visibility,
		management_state: entry.managementState, edit_state: "clean", publish_state: entry.publishState,
		publish_plan: "immediate", scheduled_at: null, display_time: s.displayTime, display_time_mode: s.displayTimeMode,
		editor_mode: s.mode, is_legacy_mixed: s.isLegacyMixed, location: s.location, pinned: s.pinned,
		topics: s.topics, refs: s.refs, bilibili: s.bilibili ?? null, media_items: s.media,
		pending_rev: null, pending_snapshot: null, verified_rev: live ? 1 : null,
		verified_snapshot: live ? s : null, source_receipts: entry.baseline?.receipts ?? [],
		last_error: null, deleted_at: null, created_at: ledger.plan.createdAt, updated_at: ledger.plan.createdAt,
	};
}
function expectedRevision(entry: PlannedRecord, ledger: MigrationLedger): Row {
	return {
		draft_id: entry.draftId, revision: 1, owner_id: ledger.ownerId, summary: "Memos migration",
		snapshot_tag: entry.disposition === "takeover_public" ? "live_verified" : "manual",
		visibility: entry.snapshot.visibility, editor_mode: entry.snapshot.mode,
		media_count: entry.snapshot.media.length, record_snapshot: entry.snapshot, saved_at: ledger.plan.createdAt,
	};
}
function matchesRow(actual: Row | null, expected: Row) {
	if (!actual) return false;
	for (const [key, value] of Object.entries(expected)) {
		const observed = actual[key];
		if (value != null && ["created_at", "updated_at", "saved_at", "display_time"].includes(key)) {
			// PostgreSQL JSON includes microseconds; preserve evidence of sub-ms native updates.
			if (typeof observed !== "string" || /\.\d{3}[0-9]*[1-9]\d*(?:Z|[+-])/iu.test(observed) ||
				Date.parse(observed) !== Date.parse(String(value))) return false;
		} else if (fingerprint({ value: observed }) !== fingerprint({ value })) return false;
	}
	return true;
}
async function recordConflict(db: Queryable, entry: PlannedRecord, ledger: MigrationLedger, rows: MigrationRows) {
	if (!matchesRow(rows.draft, expectedDraft(entry, ledger))) return "DRAFT_MODIFIED_OR_MISSING";
	if (!matchesRow(rows.record, expectedRecord(entry, ledger))) return "RECORD_MODIFIED_OR_MISSING";
	if (rows.revisions.length !== 1 || !matchesRow(rows.revisions[0], expectedRevision(entry, ledger)))
		return "REVISION_MODIFIED_OR_MISSING";
	if (rows.saves.length || rows.jobs.length || rows.requests.length) return "NATIVE_ACTIVITY_PRESENT";
	const expectedRefs = (entry.attachments ?? []).flatMap((a) => [
		{ media_id: a.mediaId, kind: "draft", ref_id: entry.draftId },
		{ media_id: a.mediaId, kind: "dynamic_active", ref_id: entry.draftId },
		{ media_id: a.mediaId, kind: "dynamic_revision", ref_id: `${entry.draftId}:1` },
	]);
	const refKey = (row: Row) => `${row.media_id}:${row.kind}:${row.ref_id}`;
	if (fingerprint(rows.refs.map(refKey).sort()) !== fingerprint(expectedRefs.map(refKey).sort()))
		return "MEDIA_REFERENCE_MISMATCH";
	for (const attachment of entry.attachments ?? []) {
		const row = (await db.query("SELECT owner_id,document FROM dc_admin.media WHERE id=$1", [attachment.mediaId])).rows[0];
		const media = row?.document as Row | undefined;
		const original = media?.original as Row | undefined;
		if (row?.owner_id !== ledger.ownerId || media?.purpose !== "dynamic" || media.local !== "ready" ||
			media.deleted !== false || media.publicCopy !== "absent" || media.publicKeys ||
			original?.sha256 !== attachment.sha256 || Number(original.size) !== Number(attachment.size))
			return "PRIVATE_MEDIA_MISMATCH";
	}
	return null;
}
async function preflight(db: Queryable, ledger: MigrationLedger) {
	const drafts = (await db.query("SELECT * FROM dc_admin.drafts")).rows;
	const records = (await db.query("SELECT draft_id,slug FROM dc_admin.dynamic_records")).rows;
	const skipped: string[] = [];
	for (const entry of ledger.plan.entries.filter(isRecord)) {
		if (collision(entry, drafts, records)) throw new Error(`DB_PATH_OR_SLUG_COLLISION: ${entry.memoName}`);
		if (drafts.some((d) => d.id === entry.draftId)) {
			const rows = await readRows(db, entry.draftId);
			const conflict = await recordConflict(db, entry, ledger, rows);
			if (conflict) throw new Error(`${conflict}: ${entry.memoName}`);
			skipped.push(entry.draftId);
		}
	}
	return skipped;
}
async function insertRecord(db: Queryable, entry: PlannedRecord, ledger: MigrationLedger) {
	// Populate the existing typed tables from the exact snapshots verified on replay.
	// Column lists are fixed so unrelated schema defaults continue to apply.
	await db.query(`INSERT INTO dc_admin.drafts
		(id,owner_id,kind,path,content_id,source_id,base_commit,base_blob,base_hash,base_source,source,
		 revision,copied_from,snapshot,last_request,last_payload,creation_payload,created_at,updated_at)
		SELECT id,owner_id,kind,path,content_id,source_id,base_commit,base_blob,base_hash,base_source,source,
		 revision,copied_from,snapshot,last_request,last_payload,creation_payload,created_at,updated_at
		FROM jsonb_populate_record(NULL::dc_admin.drafts,$1::jsonb)`, [JSON.stringify(expectedDraft(entry, ledger))]);
	await db.query(`INSERT INTO dc_admin.dynamic_records
		SELECT * FROM jsonb_populate_record(NULL::dc_admin.dynamic_records,$1::jsonb)`,
		[JSON.stringify(expectedRecord(entry, ledger))]);
	await db.query(`INSERT INTO dc_admin.dynamic_revision_meta
		SELECT * FROM jsonb_populate_record(NULL::dc_admin.dynamic_revision_meta,$1::jsonb)`,
		[JSON.stringify(expectedRevision(entry, ledger))]);
}
async function ingestAttachments(entry: PlannedRecord, options: MigrationExecutionOptions) {
	for (const a of entry.attachments ?? []) {
		const media = options.media;
		if (!media || !options.fetchAttachment || media.info().syncConfigured)
			throw new Error("OFFLINE_PRIVATE_MEDIA_SERVICE_REQUIRED");
		const bytes = await options.fetchAttachment(a);
		if (bytes.byteLength !== Number(a.size) || digest(bytes) !== a.sha256)
			throw new Error("ATTACHMENT_INTEGRITY_MISMATCH");
		const extension = a.type === "image/jpeg" ? "jpg" : a.type.slice("image/".length);
		const fileName = a.filename && a.filename.length <= 180 && !/[\\/\x00-\x1f\x7f]/u.test(a.filename) &&
			(a.filename.toLowerCase().endsWith(`.${extension}`) ||
				(extension === "jpg" && a.filename.toLowerCase().endsWith(".jpeg")))
			? a.filename : `${a.name.split("/")[1]}.${extension}`;
		const stream = async function* () { yield bytes; };
		const uploaded = await media.upload(options.ownerId, a.mediaId, fileName, bytes.byteLength, stream(), "dynamic");
		if (uploaded.id !== a.mediaId || uploaded.original.sha256 !== a.sha256 ||
			uploaded.original.size !== bytes.byteLength || uploaded.local !== "ready" ||
			uploaded.publicCopy !== "absent" || uploaded.purpose !== "dynamic")
			throw new Error("PRIVATE_MEDIA_INGEST_MISMATCH");
	}
	await options.media?.idle();
}

async function checkMediaQueue(db: Queryable, plan: MigrationPlan, ownerId: number) {
	const ids = new Set(plan.entries.filter(isRecord).flatMap((e) => (e.attachments ?? []).map((a) => a.mediaId)));
	if (!ids.size) return;
	// MediaService's offline worker drains its database-wide queue. Require other
	// uploads to have settled before allowing it to start in the frozen window.
	const rows = (await db.query(`SELECT id::text,owner_id FROM dc_admin.media
		WHERE document->>'local'='uploading' OR document->>'privateCopy' IN ('queued','running')
		OR document->>'transcodeState' IN ('queued','running')`)).rows;
	if (rows.some((row) => !ids.has(String(row.id)) || row.owner_id !== ownerId))
		throw new Error("UNRELATED_MEDIA_QUEUE_NOT_SETTLED");
	for (const entry of plan.entries.filter(isRecord)) {
		for (const a of entry.attachments ?? []) {
			const row = (await db.query("SELECT owner_id,upload_hash,document FROM dc_admin.media WHERE id=$1", [a.mediaId])).rows[0];
			if (!row) continue;
			const document = row.document as Row;
			const original = document.original as Row;
			if (row.owner_id !== ownerId || document.purpose !== "dynamic" || document.deleted ||
				document.publicCopy !== "absent" || document.publicKeys ||
				(row.upload_hash && row.upload_hash !== a.sha256) ||
				(original.sha256 && original.sha256 !== a.sha256) || Number(original.size) !== Number(a.size))
				throw new Error("MIGRATION_MEDIA_ID_COLLISION");
			const refs = (await db.query("SELECT ref_id FROM dc_admin.media_refs WHERE media_id=$1", [a.mediaId])).rows;
			if (refs.some((ref) => ref.ref_id !== entry.draftId && ref.ref_id !== `${entry.draftId}:1`))
				throw new Error("MIGRATION_MEDIA_ID_COLLISION");
		}
	}
}

export async function executeMigrationPlan(plan: MigrationPlan, options: MigrationExecutionOptions): Promise<MigrationExecutionResult> {
	validateOwner(options.ownerId);
	validatePlan(plan);
	await verifyHistoricalFiles(plan, options.contentRoot);
	const existing = options.ledger;
	if (existing) {
		validateLedger(existing, options.ownerId);
		if (existing.plan.sha256 !== plan.sha256) throw new Error("MIGRATION_BATCH_MISMATCH");
	}
	const ids = new Set(plan.entries.filter(isRecord).map((e) => e.draftId));
	const payload = { version: 1 as const, ownerId: options.ownerId, plan,
		baselineDraftIds: (await options.db.query("SELECT id::text FROM dc_admin.drafts ORDER BY id")).rows
			.map((r) => String(r.id)).filter((id) => !ids.has(id)) };
	const ledger = existing ?? { ...payload, sha256: fingerprint(payload) };
	const skipped = await preflight(options.db, ledger);
	if (plan.entries.filter(isRecord).some((e) => !skipped.includes(e.draftId) && e.attachments?.length))
		await checkMediaQueue(options.db, plan, options.ownerId);
	await options.persistLedger?.(ledger);
	// MediaService manages its own uploads and storage journal. Stable IDs permit retry
	// after a failed SQL transaction without duplicating private originals.
	for (const entry of plan.entries.filter(isRecord)) {
		if (!skipped.includes(entry.draftId)) await ingestAttachments(entry, options);
	}
	await verifyHistoricalFiles(plan, options.contentRoot);
	return transaction(options.db, async (db) => {
		await db.query("LOCK TABLE dc_admin.drafts,dc_admin.dynamic_records IN SHARE ROW EXCLUSIVE MODE");
		const already = await preflight(db, ledger);
		const inserted: string[] = [];
		for (const entry of plan.entries.filter(isRecord)) {
			if (already.includes(entry.draftId)) continue;
			await insertRecord(db, entry, ledger);
			const conflict = await recordConflict(db, entry, ledger, await readRows(db, entry.draftId));
			if (conflict) throw new Error(`${conflict}: ${entry.memoName}`);
			inserted.push(entry.draftId);
		}
		return { ledger, inserted, skipped: already };
	});
}

export async function verifyMigrationLedger(ledger: MigrationLedger, options: MigrationVerificationOptions): Promise<MigrationVerificationResult> {
	validateLedger(ledger, options.ownerId);
	const conflicts: MigrationVerificationResult["conflicts"] = [];
	try { await verifyHistoricalFiles(ledger.plan, options.contentRoot); }
	catch (error) { conflicts.push({ reason: error instanceof Error ? error.message : "HISTORICAL_VERIFICATION_FAILED" }); }
	const entries = ledger.plan.entries.filter(isRecord);
	for (const entry of entries) {
		const reason = await recordConflict(options.db, entry, ledger, await readRows(options.db, entry.draftId));
		if (reason) conflicts.push({ draftId: entry.draftId, reason });
	}
	return { ok: conflicts.length === 0, checked: entries.length, conflicts };
}

export async function rollbackMigrationBatch(ledger: MigrationLedger, options: MigrationRollbackOptions): Promise<MigrationRecoveryReport> {
	validateLedger(ledger, options.ownerId);
	return transaction(options.db, async (db) => {
		await db.query(`LOCK TABLE dc_admin.drafts,dc_admin.dynamic_records,dc_admin.dynamic_revision_meta,
			dc_admin.draft_saves,dc_admin.jobs,dc_admin.dynamic_publish_requests,dc_admin.media_refs IN SHARE ROW EXCLUSIVE MODE`);
		const entries = ledger.plan.entries.filter(isRecord);
		const root = await dynamicRoot(options.contentRoot);
		const known = new Set([...ledger.baselineDraftIds, ...entries.map((e) => e.draftId)]);
		const report: MigrationRecoveryReport = {
			batchId: ledger.plan.batchId, removed: [], preserved: [],
			retainedMediaIds: entries.flatMap((e) => (e.attachments ?? []).map((a) => a.mediaId)),
		};
		for (const row of (await db.query("SELECT id::text FROM dc_admin.drafts ORDER BY id")).rows) {
			const id = String(row.id);
			if (!known.has(id))
				report.preserved.push({ draftId: id, reason: "NEW_NATIVE_DRAFT", rows: await readRows(db, id) });
		}
		for (const entry of entries) {
			const rows = await readRows(db, entry.draftId);
			if (!rows.draft && !rows.record && !rows.revisions.length && !rows.saves.length &&
				!rows.jobs.length && !rows.requests.length && !rows.refs.length) continue;
			const reason = await recordConflict(db, entry, ledger, rows) ??
				(await entryFilesUnchanged(root, entry, ledger.plan) ? null : "SOURCE_FILE_CHANGED");
			if (reason) report.preserved.push({ draftId: entry.draftId, reason, rows });
			else report.removed.push(entry.draftId);
		}
		// Export before removing any row. Native records and all files are left alone.
		await options.persistRecovery?.(report);
		for (const id of report.removed) {
			await db.query("DELETE FROM dc_admin.media_refs WHERE kind='draft' AND ref_id=$1", [id]);
			await db.query("DELETE FROM dc_admin.drafts WHERE id=$1 AND owner_id=$2", [id, ledger.ownerId]);
		}
		return report;
	});
}
