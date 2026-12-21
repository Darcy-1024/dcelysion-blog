import { apiMessage, connectionMessage } from "./i18n";
export class ApiFailure extends Error {
	constructor(
		public code: string,
		public details?: unknown,
	) {
		super(code === "NETWORK" ? connectionMessage() : apiMessage({ code }));
	}
}
export async function request<T>(
	path: string,
	input?: unknown,
	signal?: AbortSignal,
): Promise<T> {
	const response = await fetch(path, {
		signal,
		credentials: "same-origin",
		cache: "no-store",
		...(input === undefined
			? {}
			: {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(input),
				}),
	});
	return decode<T>(response);
}
export async function remove<T>(
	path: string,
	signal?: AbortSignal,
): Promise<T> {
	const response = await fetch(path, {
		method: "DELETE",
		signal,
		credentials: "same-origin",
		cache: "no-store",
	});
	return decode<T>(response);
}
export async function decode<T>(response: Response): Promise<T> {
	const result = await response.json();
	if (!result.ok) {
		const { code, details } = result.error;
		if (code === "UNAUTHORIZED" || code === "WALINE_REAUTH")
			window.dispatchEvent(new Event("admin:expired"));
		throw new ApiFailure(code, details);
	}
	return result.data;
}
export function message(cause: unknown) {
	return cause instanceof ApiFailure ? cause.message : connectionMessage();
}
export function privateImage(value: unknown, articlePath?: string) {
	if (typeof value !== "string") return "";
	const trimmed = value.trim();
	if (!trimmed) return "";
	const match =
		/^\/__managed-media\/([a-f0-9-]{36})\/(original|preview)$/i.exec(trimmed);
	if (match) return "/api/library/" + match[1] + "/" + match[2];
	if (/^https:\/\//i.test(trimmed)) return trimmed;
	if (
		articlePath &&
		!trimmed.startsWith("/") &&
		!/^[a-z]+:/i.test(trimmed) &&
		/\.(avif|gif|jpe?g|png|svg|webp)$/i.test(trimmed)
	) {
		return (
			"/api/content/post-media?" +
			new URLSearchParams({ article: articlePath, path: trimmed })
		);
	}
	return "";
}
