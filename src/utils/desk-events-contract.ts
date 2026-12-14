export const DESK_IDLE_MS = 60_000;

export type EventData = Record<string, string | number>;
export type DeskEvent =
	| "dc-read"
	| "dc-friend"
	| "dc-search"
	| "dc-music"
	| "dc-wallpaper-view"
	| "dc-wallpaper-download"
	| "dc-rss"
	| "outbound-link-click";

export interface UmamiPayload {
	url?: string;
	referrer?: string;
	name?: string;
	data?: EventData;
}

export function canTrackDeskEvents(
	address: URL,
	domains: readonly string[],
	embedded: boolean,
): boolean {
	try {
		let preview = false;
		address.searchParams.forEach((_value, key) => {
			if (/^(?:__)?(?:preview|draft)(?:[_-].*)?$/i.test(key)) preview = true;
		});
		return (
			!preview &&
			!embedded &&
			address.protocol === "https:" &&
			!address.port &&
			domains.includes(address.hostname) &&
			!/^\/(?:admin|api|__[\w-]*|private|protected|previews?|tests?)(?:[/\\]|$)/i.test(
				decodeURIComponent(address.pathname),
			)
		);
	} catch {
		return false;
	}
}

function safeWebUrl(href: string, base: string): URL | undefined {
	try {
		const parsed = new URL(href, base);
		if (
			(parsed.protocol === "https:" || parsed.protocol === "http:") &&
			!parsed.username &&
			!parsed.password
		) {
			return parsed;
		}
	} catch {
		return;
	}
}

export function stripTelemetryAddress(
	payload: UmamiPayload,
	base: string,
): UmamiPayload {
	return {
		...payload,
		url: payload.url
			? safeWebUrl(payload.url, base)?.pathname || "/"
			: payload.url,
		referrer: payload.referrer
			? safeWebUrl(payload.referrer, base)?.origin || ""
			: payload.referrer,
	};
}

export function publicSearchTerms(terms: string[]): Map<string, string> {
	return new Map(
		terms
			.map((term) => term.trim())
			.filter(
				(term) =>
					/^[\p{L}\p{N} _-]{1,30}$/u.test(term) &&
					/\p{L}/u.test(term) &&
					!/\p{Nd}{5}/u.test(term),
			)
			.map((term) => [term.toLowerCase(), term]),
	);
}

export function searchEventData(
	keyword: string,
	empty: boolean,
	terms: ReadonlyMap<string, string>,
): EventData {
	const term = terms.get(keyword.trim().toLowerCase());
	return term ? { term, empty: Number(empty) } : { empty: Number(empty) };
}

interface ReadVisit {
	visibility: (time: number, visible: boolean) => void;
	activity: (time: number) => void;
	reachEnd: () => void;
	finish: (time: number) => { seconds: number; complete: number } | undefined;
}

export function createReadVisit(
	now: number,
	initiallyVisible: boolean,
): ReadVisit {
	let visible = initiallyVisible;
	let since = now;
	let idleAt = now + DESK_IDLE_MS;
	let activeMs = 0;
	let reachedEnd = false;
	let settled = false;
	function update(time: number) {
		if (visible) activeMs += Math.max(0, Math.min(time, idleAt) - since);
		since = time;
	}
	return {
		visibility(time: number, next: boolean) {
			update(time);
			visible = next;
			if (visible) idleAt = time + DESK_IDLE_MS;
		},
		activity(time: number) {
			update(time);
			if (visible) idleAt = time + DESK_IDLE_MS;
		},
		reachEnd() {
			if (visible) reachedEnd = true;
		},
		finish(time: number) {
			if (settled) return;
			settled = true;
			update(time);
			return {
				seconds: Math.floor(activeMs / 1000),
				complete: Number(reachedEnd),
			};
		},
	};
}

export function deskLinkEvent(
	href: string,
	base: string,
	friend: boolean,
	outbound: boolean,
	siteDomains: readonly string[],
): { name: DeskEvent; data?: EventData } | undefined {
	const target = safeWebUrl(href, base);
	if (!target) return;
	const sameSite = siteDomains.includes(target.hostname);
	if (friend && !sameSite)
		return { name: "dc-friend", data: { host: target.hostname } };
	if (sameSite && /^\/rss(?:\.xml|\/)?$/.test(target.pathname))
		return { name: "dc-rss" };
	if (outbound && !sameSite)
		return { name: "outbound-link-click", data: { url: target.origin } };
}
