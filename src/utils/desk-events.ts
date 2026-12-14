import {
	canTrackDeskEvents,
	createReadVisit,
	type DeskEvent,
	deskLinkEvent,
	type EventData,
	publicSearchTerms,
	searchEventData,
	stripTelemetryAddress,
	type UmamiPayload,
} from "./desk-events-contract";
import { registerPageFeature } from "./page-lifecycle";

type TrackerWindow = Window & {
	umami?: {
		track: (
			format: (payload: UmamiPayload) => UmamiPayload,
		) => Promise<unknown>;
	};
	dcUmamiBeforeSend?: (
		type: string,
		payload: UmamiPayload,
	) => UmamiPayload | false;
};

let initialized = false;
let enabled = () => false;
let searchTerms = new Map<string, string>();
let lastSearch: { key: string; empty: boolean; time: number } | undefined;

export function trackDeskEvent(
	name: DeskEvent,
	data?: EventData,
	path: string = typeof location === "undefined" ? "/" : location.pathname,
): void {
	if (!enabled()) return;
	try {
		const tracker = (window as TrackerWindow).umami;
		void tracker
			?.track((payload) =>
				stripTelemetryAddress(
					{ ...payload, url: path, name, data },
					location.href,
				),
			)
			?.catch(() => {});
	} catch {
		// Analytics must never prevent a reader from using the site.
	}
}

export function trackDeskSearch(keyword: string, empty: boolean): void {
	if (
		!enabled() ||
		!document.documentElement.hasAttribute("data-dc-pagefind-ready")
	)
		return;
	const key = keyword.trim().toLowerCase();
	if (!key) return;
	const time = performance.now();
	if (
		lastSearch?.key === key &&
		lastSearch.empty === empty &&
		time - lastSearch.time < 2_000
	)
		return;
	lastSearch = { key, empty, time };
	trackDeskEvent("dc-search", searchEventData(key, empty, searchTerms));
}

function mountReadVisit(end: HTMLElement) {
	const path = location.pathname;
	const visible = () =>
		document.visibilityState === "visible" && document.hasFocus();
	const read = createReadVisit(performance.now(), visible());
	const events = new AbortController();
	const options = { signal: events.signal, passive: true };
	const checkEnd = () => {
		const rect = end.getBoundingClientRect();
		if (
			end.isConnected &&
			visible() &&
			rect.top < window.innerHeight &&
			rect.bottom > 0
		)
			read.reachEnd();
	};
	const activity = (event: Event) => {
		if (!event.isTrusted) return;
		read.activity(performance.now());
		checkEnd();
	};
	const visibility = () => {
		read.visibility(performance.now(), visible());
		checkEnd();
	};
	const finish = () => {
		const result = read.finish(performance.now());
		events.abort();
		if (result) trackDeskEvent("dc-read", result, path);
	};
	for (const type of ["scroll", "pointerdown", "keydown"])
		document.addEventListener(type, activity, options);
	document.addEventListener("visibilitychange", visibility, options);
	for (const type of ["resize", "load"])
		window.addEventListener(type, checkEnd, options);
	for (const type of ["focus", "blur"])
		window.addEventListener(type, visibility, options);
	window.addEventListener("pagehide", finish, options);
	checkEnd();
	return finish;
}

export function initDeskEvents(): void {
	const marker = document.querySelector<HTMLMetaElement>(
		'meta[name="dc-umami"]',
	);
	if (initialized || !marker || !marker.dataset.scriptUrl || !marker.content)
		return;

	const domains = (marker.dataset.domains || "").split(",").filter(Boolean);
	const permitted = () =>
		canTrackDeskEvents(
			new URL(location.href),
			domains,
			window.top !== window.self,
		);
	if (!permitted()) return;
	initialized = true;
	enabled = permitted;
	searchTerms = publicSearchTerms(JSON.parse(marker.dataset.terms || "[]"));

	const trackerWindow = window as TrackerWindow;
	trackerWindow.dcUmamiBeforeSend = (_type, raw) =>
		enabled() ? stripTelemetryAddress(raw, location.href) : false;

	const script = document.createElement("script");
	script.id = "dc-umami-tracker";
	script.setAttribute("data-swup-ignore-script", "");
	script.async = true;
	script.referrerPolicy = "no-referrer";
	script.dataset.websiteId = marker.content;
	script.dataset.domains = domains.join(",");
	script.dataset.excludeSearch = "true";
	script.dataset.excludeHash = "true";
	script.dataset.beforeSend = "dcUmamiBeforeSend";
	if (marker.dataset.performance)
		script.dataset.performance = marker.dataset.performance;
	script.src = marker.dataset.scriptUrl;
	// Keep the loader outside Swup’s replaceable head and page containers.
	document.body.append(script);

	// Replay remains an explicit, independent Umami configuration.
	if (marker.dataset.replayUrl) {
		const replay = document.createElement("script");
		replay.setAttribute("data-swup-ignore-script", "");
		replay.dataset.websiteId = marker.content;
		replay.dataset.sampleRate = marker.dataset.sampleRate;
		replay.dataset.maskLevel = marker.dataset.maskLevel;
		replay.dataset.maxDuration = marker.dataset.maxDuration;
		if (marker.dataset.blockSelector)
			replay.dataset.blockSelector = marker.dataset.blockSelector;
		replay.referrerPolicy = "no-referrer";
		replay.src = marker.dataset.replayUrl;
		document.body.append(replay);
	}

	registerPageFeature("dc-umami-interactions", () => {
		if (!enabled()) return;
		const links = new AbortController();
		const routeLink = (event: MouseEvent) => {
			if (!event.isTrusted || (event.type === "auxclick" && event.button !== 1))
				return;
			const target =
				event.target instanceof Element
					? event.target.closest("a[href]")
					: null;
			if (
				!target ||
				target.closest("#encrypted-container") ||
				target.hasAttribute("data-umami-event")
			)
				return;
			const href = target.getAttribute("href");
			if (!href) return;
			const entry = deskLinkEvent(
				href,
				location.href,
				target.hasAttribute("data-dc-friend"),
				marker.dataset.outbound === "true",
				domains,
			);
			if (entry) trackDeskEvent(entry.name, entry.data);
		};
		const options = { signal: links.signal, capture: true };
		document.addEventListener("click", routeLink, options);
		document.addEventListener("auxclick", routeLink, options);

		let stopRead: (() => void) | undefined;
		const startRead = () => {
			const end = document.querySelector<HTMLElement>(
				"#swup-container [data-dc-read-end]",
			);
			if (end) stopRead = mountReadVisit(end);
		};
		startRead();
		window.addEventListener(
			"pageshow",
			(event) => {
				if (event.persisted) startRead();
			},
			options,
		);
		return () => {
			stopRead?.();
			links.abort();
		};
	});
}
