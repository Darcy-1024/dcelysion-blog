import type { ClientRequest } from "node:http";
import { Agent, type RequestOptions } from "node:https";
import { fetchPublicText } from "../../scripts/lib/snapshot-io.js";
import type { BilibiliSnapshot } from "../shared/dynamic-studio.js";
import { DraftError, type Queryable } from "./drafts.js";

export type BilibiliFetcher = typeof fetchPublicText;
const requests: number[] = [];
const maxBytes = 256 * 1024;

export function bilibiliId(input: unknown): string {
	if (typeof input !== "string") throw new DraftError(400, "BILIBILI_ID");
	const value = input.trim();
	if (/^BV[0-9A-Za-z]{10}$/u.test(value)) return value;
	const url = URL.parse(value);
	const match = url?.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/u);
	if (
		url &&
		["https:", "http:"].includes(url.protocol) &&
		!url.port &&
		!url.username &&
		!url.password &&
		["bilibili.com", "www.bilibili.com", "m.bilibili.com"].includes(
			url.hostname,
		) &&
		match
	)
		return match[1];
	throw new DraftError(400, "BILIBILI_ID");
}

function field(value: unknown, required = false): string {
	if (value === undefined && !required) return "";
	if (
		typeof value !== "string" ||
		value.length > 8192 ||
		value.includes("\0") ||
		(required && !value.trim())
	)
		throw new DraftError(422, "BILIBILI_SNAPSHOT");
	return value;
}

function coverUrl(value: unknown): string {
	const text = field(value);
	if (!text) return "";
	const url = URL.parse(
		text.replace(/^\/\//u, "https://").replace(/^http:/u, "https:"),
	);
	if (
		!url ||
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.port
	)
		throw new DraftError(422, "BILIBILI_SNAPSHOT");
	return url.href;
}

export function normalizeBilibiliSnapshot(
	input: Record<string, unknown>,
	manual = false,
	allowIncomplete = false,
): BilibiliSnapshot {
	const bvid = bilibiliId(input.bvid ?? input.url);
	const title = field(input.title, !allowIncomplete);
	const fetchState =
		allowIncomplete &&
		["idle", "loading", "ready", "failed"].includes(String(input.fetchState))
			? (input.fetchState as BilibiliSnapshot["fetchState"])
			: "ready";
	return {
		bvid,
		url: `https://www.bilibili.com/video/${bvid}/`,
		title,
		author: field(input.author),
		cover: coverUrl(input.cover),
		duration: field(input.duration),
		desc: field(input.desc),
		views: field(input.views),
		danmaku: field(input.danmaku),
		fetchState,
		...(allowIncomplete && typeof input.fetchError === "string"
			? { fetchError: field(input.fetchError) }
			: {}),
		...(allowIncomplete &&
		typeof input.fetchedAt === "string" &&
		Number.isFinite(Date.parse(input.fetchedAt))
			? { fetchedAt: new Date(input.fetchedAt).toISOString() }
			: {}),
		manual,
	};
}

async function persist(
	db: Queryable,
	owner: number,
	snapshot: BilibiliSnapshot,
) {
	const result = { ...snapshot, fetchedAt: new Date().toISOString() };
	await db.query(
		`INSERT INTO dc_admin.bilibili_snapshots(owner_id,bvid,snapshot,fetched_at)
		 VALUES($1,$2,$3::jsonb,$4::timestamptz)
		 ON CONFLICT(owner_id,bvid) DO UPDATE SET snapshot=EXCLUDED.snapshot,fetched_at=EXCLUDED.fetched_at`,
		[owner, snapshot.bvid, JSON.stringify(result), result.fetchedAt],
	);
	return result;
}

export async function saveManualBilibiliSnapshot(
	db: Queryable,
	owner: number,
	input: Record<string, unknown>,
) {
	return persist(db, owner, normalizeBilibiliSnapshot(input, true));
}

function durationText(seconds: unknown): string {
	if (
		typeof seconds !== "number" ||
		!Number.isSafeInteger(seconds) ||
		seconds < 0
	)
		throw new DraftError(422, "BILIBILI_SNAPSHOT");
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor(seconds / 60) % 60;
	const suffix = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
	return hours ? `${hours}:${suffix}` : suffix;
}

// fetchPublicText validates and pins public DNS addresses. Reject redirect requests
// before the agent opens another connection, including redirects on the same host.
function singleRequestAgent() {
	const agent = new Agent({ keepAlive: false }) as Agent & {
		addRequest(req: ClientRequest, options: RequestOptions): void;
	};
	const addRequest = agent.addRequest.bind(agent);
	let used = false;
	agent.addRequest = (req, options) => {
		if (used) throw new Error("Bilibili redirects are forbidden");
		used = true;
		addRequest(req, options);
	};
	return agent;
}

export async function fetchBilibiliSnapshot(
	db: Queryable,
	owner: number,
	input: unknown,
	fetcher: BilibiliFetcher = fetchPublicText,
): Promise<BilibiliSnapshot> {
	const bvid = bilibiliId(input);
	const now = Date.now();
	while (requests.length && requests[0] <= now - 60_000) requests.shift();
	if (requests.length >= 12) throw new DraftError(429, "BILIBILI_RATE_LIMIT");
	requests.push(now);
	const url = new URL(
		`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
	);
	const agent = singleRequestAgent();
	let snapshot: BilibiliSnapshot;
	try {
		const response = await fetcher(url, AbortSignal.timeout(6000), {
			maxBytes,
			httpsOnly: true,
			httpsAgent: agent,
		});
		if (
			response.url.href !== url.href ||
			response.status !== 200 ||
			Buffer.byteLength(response.text) > maxBytes
		)
			throw new Error("Unexpected Bilibili response");
		const data = JSON.parse(response.text);
		if (data.code !== 0 || data.data?.bvid !== bvid)
			throw new Error("Video unavailable");
		const video = data.data;
		snapshot = normalizeBilibiliSnapshot({
			bvid,
			title: video.title,
			author: video.owner?.name,
			cover: video.pic,
			duration: durationText(video.duration),
			desc: video.desc,
			views: video.stat?.view == null ? undefined : String(video.stat.view),
			danmaku:
				video.stat?.danmaku == null ? undefined : String(video.stat.danmaku),
		});
	} catch {
		throw new DraftError(502, "BILIBILI_FETCH_FAILED", { bvid });
	} finally {
		agent.destroy();
	}
	return persist(db, owner, snapshot);
}
