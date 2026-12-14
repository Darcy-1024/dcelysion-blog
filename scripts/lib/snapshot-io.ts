import { lookup } from "node:dns/promises";
import { mkdir, rename, writeFile } from "node:fs/promises";
import {
	type Agent as HttpAgent,
	request as httpRequest,
	type IncomingHttpHeaders,
	type IncomingMessage,
} from "node:http";
import { type Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { BlockList } from "node:net";
import { dirname } from "node:path";
import { aborted } from "node:util";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const blocked = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const) {
	blocked.addSubnet(address, prefix, "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3ffe::", 16],
	["3fff::", 20],
] as const) {
	blocked.addSubnet(address, prefix, "ipv6");
}

export function webUrl(value: string, base?: URL): URL | undefined {
	const url = value.trim() && URL.parse(value, base);
	if (url && (url.protocol === "http:" || url.protocol === "https:")) {
		return url;
	}
}

type PublicText = {
	text: string;
	url: URL;
	status: number;
	headers: IncomingHttpHeaders;
};

type PublicTextOptions = {
	maxBytes?: number;
	httpsOnly?: boolean;
	allowRateLimit?: boolean;
	httpAgent?: HttpAgent;
	httpsAgent?: HttpsAgent;
};

export class HttpStatusError extends Error {
	readonly status: number;

	constructor(status: number) {
		super(`HTTP ${status}`);
		this.status = status;
	}
}

export async function fetchPublicText(
	url: URL,
	signal: AbortSignal,
	options: PublicTextOptions = {},
): Promise<PublicText> {
	return requestText(url, signal, options, 0);
}

async function requestText(
	url: URL,
	signal: AbortSignal,
	options: PublicTextOptions,
	redirects: number,
): Promise<PublicText> {
	const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
	signal.throwIfAborted();
	if (options.httpsOnly && (url.protocol !== "https:" || url.port))
		throw new Error("HTTPS only");
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Expected an HTTP(S) URL");
	}
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	if (/(^|\.)localhost\.?$/i.test(hostname) || url.username || url.password) {
		throw new Error("Forbidden feed host or URL credentials");
	}
	const addresses = await Promise.race([
		lookup(hostname, { all: true }),
		aborted(signal, signal).then(() => {
			throw signal.reason;
		}),
	]);
	if (
		!addresses.length ||
		addresses.some(({ address, family }) =>
			family === 4
				? blocked.check(address, "ipv4")
				: !globalV6.check(address, "ipv6") || blocked.check(address, "ipv6"),
		)
	) {
		throw new Error("Feed hostname resolves to a non-public address");
	}

	const request = url.protocol === "https:" ? httpsRequest : httpRequest;
	const agent =
		url.protocol === "https:"
			? (options.httpsAgent ?? false)
			: (options.httpAgent ?? false);
	const response = await new Promise<IncomingMessage>((resolve, reject) => {
		const req = request(
			url,
			{
				agent,
				signal,
				headers: {
					"Accept-Encoding": "gzip, br, deflate",
					"User-Agent": "DcElysionBot/1.0",
				},
				// Connect only to validated addresses while retaining the HTTP host and TLS SNI.
				lookup: (_hostname, options, callback) => {
					const { address, family } = addresses[0];
					if (options.all) callback(null, addresses);
					else callback(null, address, family);
				},
			},
			resolve,
		);
		req.on("error", reject);
		req.end();
	});
	const status = response.statusCode ?? 0;
	if (status === 429 && options.allowRateLimit) {
		response.destroy();
		return { text: "", url, status, headers: response.headers };
	}
	if ([301, 302, 303, 307, 308].includes(status)) {
		response.destroy();
		const next = webUrl(response.headers.location ?? "", url);
		if (!next || redirects >= 5)
			throw new Error("Invalid or excessive redirects");
		return requestText(next, signal, options, redirects + 1);
	}
	if (status < 200 || status >= 300) {
		response.destroy();
		throw new HttpStatusError(status);
	}
	if (Number(response.headers["content-length"]) > maxBytes) {
		response.destroy();
		throw new Error("Response exceeds size limit");
	}

	const encoding = (response.headers["content-encoding"] ?? "")
		.trim()
		.toLowerCase();
	const decoder =
		encoding === "gzip"
			? createGunzip()
			: encoding === "br"
				? createBrotliDecompress()
				: encoding === "deflate"
					? createInflate()
					: undefined;
	const stream = decoder ?? response;
	if (decoder) {
		response.on("error", (error) => decoder.destroy(error));
		response.pipe(decoder);
	}

	const chunks: Buffer[] = [];
	let bytes = 0;
	for await (const chunk of stream as AsyncIterable<Buffer>) {
		bytes += chunk.length;
		if (bytes > maxBytes) {
			response.destroy();
			throw new Error("Feed exceeds size limit");
		}
		chunks.push(chunk);
	}
	return {
		text: decodeText(
			Buffer.concat(chunks, bytes),
			response.headers["content-type"],
		),
		url,
		status,
		headers: response.headers,
	};
}

function decodeText(body: Buffer, contentType?: string): string {
	const charsetParameter =
		/(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i;
	const header = contentType?.match(charsetParameter);
	const prefix = body.subarray(0, 1024).toString("latin1");
	const xml = prefix.match(
		/^(?:\xef\xbb\xbf)?<\?xml\s+[^?]*?\sencoding\s*=\s*["']([^"']+)["']/i,
	);
	const meta = prefix.match(
		/<meta(?=\s)(?:[^<>"']|"[^"]*"|'[^']*')*?\scharset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'/>]+))/i,
	);
	const charset =
		header?.[1] ??
		header?.[2] ??
		header?.[3] ??
		xml?.[1] ??
		meta?.[1] ??
		meta?.[2] ??
		meta?.[3] ??
		"utf-8";
	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charset.trim());
	} catch (error) {
		throw new Error(`Unsupported response charset: ${charset}`, {
			cause: error,
		});
	}
	return decoder.decode(body);
}

export async function writeAtomic(target: string, body: string): Promise<void> {
	await mkdir(dirname(target), { recursive: true });
	const temp = `${target}.tmp.${process.pid}`;
	await writeFile(temp, body, "utf8");
	await rename(temp, target);
}

export type R2UploadSettings = {
	endpoint: string;
	bucket: string;
	key: string;
	credentials: { accessKeyId: string; secretAccessKey: string };
};

export function resolveR2Settings(
	prefix: string,
	defaultKey: string,
): R2UploadSettings {
	const required = (key: string) => {
		const scoped = `${prefix}_${key}`;
		const value = process.env[scoped]?.trim() || process.env[key]?.trim();
		if (!value) throw new Error(`R2 upload requires ${scoped} or ${key}`);
		return value;
	};
	return {
		endpoint: required("R2_ENDPOINT"),
		bucket: required("R2_BUCKET"),
		key: process.env[`${prefix}_R2_KEY`]?.trim() || defaultKey,
		credentials: {
			accessKeyId: required("R2_ACCESS_KEY_ID"),
			secretAccessKey: required("R2_SECRET_ACCESS_KEY"),
		},
	};
}

export async function publishSnapshot({
	out,
	tencentOut,
	r2,
	body,
}: {
	out: string;
	tencentOut?: string;
	r2?: R2UploadSettings;
	body: string;
}): Promise<{ out: string; tencent: string; r2: string }> {
	await writeAtomic(out, body);
	const [tencent, uploaded] = await Promise.allSettled([
		tencentOut ? writeAtomic(tencentOut, body) : undefined,
		r2 ? uploadR2Json(r2, body) : undefined,
	]);
	const failures: unknown[] = [];
	const status = (result: PromiseSettledResult<void>, enabled: boolean) => {
		if (result.status === "fulfilled") return enabled ? "ok" : "skipped";
		failures.push(result.reason);
		const { reason } = result;
		return `failed (${reason instanceof Error ? reason.message : String(reason)})`;
	};
	const destinations = {
		out: "ok",
		tencent: status(tencent, Boolean(tencentOut)),
		r2: status(uploaded, Boolean(r2)),
	};
	if (failures.length) {
		throw new AggregateError(
			failures,
			`Snapshot publication failed: ${JSON.stringify(destinations)}`,
		);
	}
	return destinations;
}

export async function uploadR2Json(
	settings: R2UploadSettings,
	body: string,
	cacheControl = "public, max-age=300, stale-while-revalidate=600",
): Promise<void> {
	const client = new S3Client({
		region: "auto",
		endpoint: settings.endpoint,
		credentials: settings.credentials,
	});
	try {
		await client.send(
			new PutObjectCommand({
				Bucket: settings.bucket,
				Key: settings.key,
				Body: body,
				ContentType: "application/json; charset=utf-8",
				CacheControl: cacheControl,
			}),
		);
	} finally {
		client.destroy();
	}
}
