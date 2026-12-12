import type { IncomingMessage, ServerResponse } from "node:http";

export function send(res: ServerResponse, status: number, body: unknown) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(JSON.stringify(body));
}
export function error(
	res: ServerResponse,
	status: number,
	code: string,
	message: string,
) {
	send(res, status, { ok: false, error: { code, message } });
}

export async function body(req: IncomingMessage, limit = 4096) {
	if (!req.headers["content-type"]?.startsWith("application/json"))
		throw new Error("需要 JSON 请求");
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw new Error("请求过大");
		chunks.push(chunk);
	}
	const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("JSON object required");
	return value as Record<string, unknown>;
}
