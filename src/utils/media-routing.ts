import type {
	MediaDistribution,
	MediaPolicy,
	MediaSource,
	PublicMedia,
} from "./media-contract";
import { dualReady } from "./media-contract";

type RouteState = {
	version: 1;
	phase: "pending" | "ready";
	preferred: MediaSource;
	manual?: boolean;
	failedProbeOrigin?: string;
	tencentExpiresAt?: number;
};
const storageKey = "dcelysion.media.route.v1";
const capacityCooldownMs = 30_000;
const deliveryCooldownMs = 30_000;

/** Keep the playlist URL as a lookup key. Only new requests use the indexed object. */
function indexedFlac(entry: PublicMedia, versions: unknown): PublicMedia {
	if (
		!versions ||
		typeof versions !== "object" ||
		!Object.hasOwn(versions, entry.id)
	)
		return entry;
	const value = (versions as Record<string, unknown>)[entry.id];
	if (!value || typeof value !== "object") return entry;
	const { key, sha256, size } = value as Partial<PublicMedia>;
	if (
		entry.mime !== "audio/flac" ||
		entry.variant !== "original" ||
		entry.defaultUrl !== entry.sources.r2 ||
		!/^tracks\/[a-zA-Z0-9._~-]+\.flac$/.test(entry.key) ||
		entry.sources.r2 !== `https://music.dcelysion.cn/${entry.key}` ||
		typeof sha256 !== "string" ||
		!/^[0-9a-f]{64}$/.test(sha256) ||
		typeof size !== "number" ||
		!Number.isSafeInteger(size) ||
		size <= 0
	)
		return entry;
	const suffix = `${sha256}/${entry.key.slice("tracks/".length)}`;
	if (
		key !== `tracks/seektable-v1/${suffix}` ||
		entry.sources.tencent !==
			`https://media-tx.dcelysion.cn/media/objects/verified/${suffix}`
	)
		return entry;
	const url = `https://music.dcelysion.cn/${key}`;
	return {
		...entry,
		key,
		size,
		sha256,
		defaultUrl: url,
		sources: { ...entry.sources, r2: url },
	};
}

export class MediaRouter extends EventTarget {
	private state: RouteState;
	private pending?: Promise<MediaSource>;
	private capacityPending?: Promise<boolean>;
	private capacityRetryAt = 0;
	private readonly probe?: PublicMedia;
	private lastFailure?: { url: string; at: number };
	private avoidTencentUntil = 0;
	private urls = new Map<string, PublicMedia>();

	storageAvailable = true;
	constructor(
		readonly manifest: MediaDistribution,
		readonly policy: MediaPolicy,
		private storage:
			| Pick<Storage, "getItem" | "setItem">
			| undefined = undefined,
		private request: typeof fetch = fetch.bind(globalThis),
		private revision = "",
	) {
		super();
		// Remote eligibility updates must never replace the build's probe bytes or URLs.
		this.probe = manifest.entries.find(
			(e) =>
				e.id === manifest.probe?.id && e.variant === manifest.probe?.variant,
		);
		this.updateEntries(manifest.entries);
		this.state = { version: 1, phase: "ready", preferred: "r2" };
		try {
			const cached = JSON.parse(storage?.getItem(storageKey) || "null");
			if (
				cached?.version === 1 &&
				["r2", "tencent"].includes(cached.preferred) &&
				["ready", "pending"].includes(cached.phase)
			) {
				// Interrupted probes are consumed rounds too; refresh never starts another round.
				this.state = {
					version: 1,
					phase: "ready",
					preferred: cached.phase === "pending" ? "r2" : cached.preferred,
					manual: cached.phase === "ready" && cached.manual === true,
					failedProbeOrigin:
						cached.phase === "ready" &&
						this.probe?.sources.r2 &&
						cached.failedProbeOrigin === new URL(this.probe.sources.r2).origin
							? cached.failedProbeOrigin
							: undefined,
					tencentExpiresAt:
						cached.phase === "ready" &&
						Number.isFinite(cached.tencentExpiresAt) &&
						cached.tencentExpiresAt <= Date.now() + capacityCooldownMs
							? cached.tencentExpiresAt
							: undefined,
				};
				this.persist();
				return;
			}
		} catch {
			this.storageAvailable = false;
		}
		this.state.phase = "pending";
	}
	get preferred(): MediaSource {
		return this.state.preferred;
	}
	get phase(): "pending" | "ready" {
		return this.state.phase;
	}
	get manual(): boolean {
		return this.state.manual === true;
	}
	get hasTencentCapacity(): boolean {
		if (!this.manifest.capacityUrl) return true;
		return (this.state.tencentExpiresAt ?? 0) > Date.now();
	}
	get capacityUnavailable(): boolean {
		return !this.hasTencentCapacity && this.capacityRetryAt > Date.now();
	}
	private persist() {
		try {
			if (!this.storage) throw new Error("storage unavailable");
			this.storage.setItem(storageKey, JSON.stringify(this.state));
		} catch {
			this.storageAvailable = false;
		}
		this.dispatchEvent(new Event("change"));
	}
	async selectSource(source: MediaSource): Promise<MediaSource> {
		// Finish any active round before applying the explicit choice.
		while (this.pending) await this.pending;
		await this.start(true, source);
		return source === "tencent" && !this.hasTencentCapacity
			? "r2"
			: this.preferred;
	}
	start(manual = false, source?: MediaSource): Promise<MediaSource> {
		if (this.pending) return this.pending;
		if (!manual && this.state.phase === "ready")
			return Promise.resolve(this.preferred);
		this.state.phase = "pending";
		this.pending = this.choose(source, manual)
			.catch(() => this.safeDefault())
			.then((chosen) => {
				this.state.phase = "ready";
				this.state.preferred = source ?? chosen;
				this.state.manual = source !== undefined;
				return this.preferred;
			})
			.finally(() => {
				this.pending = undefined;
				this.persist();
			});
		this.persist();
		return this.pending;
	}
	private safeDefault(): MediaSource {
		// Without a fresh capacity permit, never allocate a new Tencent session.
		return this.hasTencentCapacity ? this.policy.defaultSource : "r2";
	}
	refreshCapacity(force = false): Promise<boolean> {
		if (this.capacityPending) return this.capacityPending;
		const url = this.manifest.capacityUrl;
		if (!url) return Promise.resolve(this.policy.enabled && this.urls.size > 0);
		if (!force && this.hasTencentCapacity) return Promise.resolve(true);
		if (
			!this.policy.enabled ||
			this.urls.size === 0 ||
			(!force && Date.now() < this.capacityRetryAt)
		)
			return Promise.resolve(false);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.policy.timeoutMs);
		this.capacityPending = this.requestCapacity(url, controller.signal)
			.catch(() => undefined)
			.then((expiresAt) => {
				this.state.tencentExpiresAt = expiresAt;
				this.capacityRetryAt = expiresAt ? 0 : Date.now() + capacityCooldownMs;
				return this.hasTencentCapacity;
			})
			.finally(() => {
				clearTimeout(timer);
				this.capacityPending = undefined;
				this.persist();
			});
		return this.capacityPending;
	}
	private async requestCapacity(
		url: string,
		signal: AbortSignal,
	): Promise<number | undefined> {
		const capacity = await this.request(url, {
			signal,
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
		});
		if (!capacity.ok || Number(capacity.headers.get("content-length")) > 1024)
			return undefined;
		if (!capacity.body) return undefined;
		const reader = capacity.body.getReader();
		let bytes = new Uint8Array(0);
		try {
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) break;
				if (bytes.length + chunk.value.length > 1024)
					throw new Error("capacity budget");
				const combined = new Uint8Array(bytes.length + chunk.value.length);
				combined.set(bytes);
				combined.set(chunk.value, bytes.length);
				bytes = combined;
			}
		} finally {
			await reader.cancel();
		}
		const permit = JSON.parse(new TextDecoder().decode(bytes));
		if (
			permit.allowed !== true ||
			!Number.isFinite(permit.expiresAt) ||
			permit.expiresAt <= Date.now() ||
			permit.expiresAt > Date.now() + capacityCooldownMs
		)
			return undefined;
		return permit.expiresAt;
	}
	private async choose(
		source: MediaSource | undefined,
		retest: boolean,
	): Promise<MediaSource> {
		this.state.failedProbeOrigin = undefined;
		this.lastFailure = undefined;
		this.avoidTencentUntil = 0;
		if (source === "r2" || (!source && this.policy.mode === "r2")) return "r2";
		if (!(await this.refreshCapacity(retest))) return "r2";
		if (source === "tencent" || this.policy.mode === "tencent")
			return "tencent";
		const entry = this.probe;
		if (!entry || !dualReady(entry) || entry.size > this.policy.probeBytes)
			return "r2";
		const signal = AbortSignal.timeout(this.policy.timeoutMs);
		const results = await Promise.allSettled(
			(["r2", "tencent"] as const).map(async (source) => {
				const before = performance.now();
				const response = await this.request(entry.sources[source] as string, {
					signal,
					cache: "no-store",
					credentials: "omit",
					redirect: "error",
				});
				const length = response.headers.get("content-length");
				if (
					response.status !== 200 ||
					(length !== null && Number(length) !== entry.size) ||
					response.headers.get("content-type")?.split(";")[0] !== entry.mime ||
					!response.body
				) {
					void response.body?.cancel().catch(() => {});
					throw new Error("probe headers");
				}
				const reader = response.body.getReader();
				const bytes = new Uint8Array(entry.size);
				let size = 0;
				try {
					for (;;) {
						const part = await reader.read();
						if (part.done) break;
						if (size + part.value.byteLength > entry.size)
							throw new Error("probe budget");
						bytes.set(part.value, size);
						size += part.value.byteLength;
					}
				} finally {
					void reader.cancel().catch(() => {});
				}
				if (size !== entry.size) throw new Error("probe incomplete");
				const elapsed = performance.now() - before;
				const checksum = Array.from(
					new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
					(b) => b.toString(16).padStart(2, "0"),
				).join("");
				if (checksum !== entry.sha256) throw new Error("probe version");
				return elapsed;
			}),
		);
		// A failed R2 probe is different from merely losing the speed test.
		// Limit the exception to the tested host, not all media buckets.
		if (
			results[0].status === "rejected" &&
			results[1].status === "fulfilled" &&
			entry.sources.r2
		)
			this.state.failedProbeOrigin = new URL(entry.sources.r2).origin;
		if (results[0].status !== "fulfilled" || results[1].status !== "fulfilled")
			return this.safeDefault();
		return results[1].value <
			results[0].value * (1 - this.policy.minimumAdvantage)
			? "tencent"
			: "r2";
	}
	entry(url: string): PublicMedia | undefined {
		return this.urls.get(url);
	}
	updateEntries(entries: PublicMedia[], versions?: unknown): void {
		const urls = new Map<string, PublicMedia>();
		for (const original of entries) {
			if (!dualReady(original)) continue;
			const entry = indexedFlac(original, versions);
			if (original !== entry) urls.set(original.defaultUrl, entry);
			for (const url of Object.values(entry.sources))
				if (url) urls.set(url, entry);
			for (const alias of entry.aliases || []) {
				if (alias.revision !== this.revision) continue;
				urls.set(alias.url, entry);
				for (const origin of [
					"https://blog.dcelysion.cn",
					"https://blog.elysion.moe",
				])
					urls.set(origin + alias.url, entry);
			}
		}
		this.manifest.entries = entries;
		this.urls = urls;
	}
	wantsTencent(url: string, options?: { forceSource?: MediaSource }): boolean {
		const entry = this.policy.enabled ? this.entry(url) : undefined;
		if (!entry) return false;
		if (options?.forceSource) return options.forceSource === "tencent";
		if (this.manual || this.policy.mode !== "auto")
			return this.preferred === "tencent";
		if (Date.now() < this.avoidTencentUntil) return false;
		const avoidFailedHost =
			!!this.state.failedProbeOrigin &&
			entry.sources.r2?.startsWith(`${this.state.failedProbeOrigin}/`);
		return Boolean(avoidFailedHost) || this.preferred === "tencent";
	}
	private noteTencentFailure(url: string) {
		// A single missing object isn't a CDN outage. Two distinct failed URLs
		// briefly steer new automatic loads to R2 without changing the tab preference.
		const now = Date.now();
		if (
			this.manual ||
			this.policy.mode !== "auto" ||
			now < this.avoidTencentUntil
		)
			return;
		if (
			this.lastFailure &&
			this.lastFailure.url !== url &&
			now - this.lastFailure.at < deliveryCooldownMs
		) {
			this.avoidTencentUntil = now + deliveryCooldownMs;
			this.lastFailure = undefined;
		} else this.lastFailure = { url, at: now };
	}
	attempt(url: string, options?: { forceSource?: MediaSource }): MediaAttempt {
		const entry = this.policy.enabled ? this.entry(url) : undefined;
		if (!entry)
			return new MediaAttempt(url, undefined, url ? "local" : undefined);
		const wantsTencent = this.wantsTencent(url, options);
		if (wantsTencent && !this.hasTencentCapacity) void this.refreshCapacity();
		const source = wantsTencent && this.hasTencentCapacity ? "tencent" : "r2";
		return new MediaAttempt(
			entry.sources[source] || url,
			entry,
			source,
			() => this.hasTencentCapacity,
			source === "tencent" && !options?.forceSource && !this.manual
				? (failedUrl) => this.noteTencentFailure(failedUrl)
				: undefined,
		);
	}
	startedAttempt(url: string): MediaAttempt {
		const entry = this.policy.enabled ? this.entry(url) : undefined;
		return new MediaAttempt(
			url,
			entry,
			entry?.sources.tencent === url
				? "tencent"
				: entry?.sources.r2 === url ||
						(entry && url.startsWith("https://music.dcelysion.cn/tracks/"))
					? "r2"
					: "local",
			() => this.hasTencentCapacity,
		);
	}
}
export class MediaAttempt {
	private retried = false;
	played = false;
	constructor(
		public url: string,
		readonly entry: PublicMedia | undefined = undefined,
		public activeSource: MediaSource | "local" | undefined = undefined,
		private hasTencentCapacity = () => false,
		private onFailure?: (url: string) => void,
	) {}
	get alternateSource(): MediaSource | undefined {
		const source = this.activeSource === "r2" ? "tencent" : "r2";
		const url = this.entry?.sources[source];
		return url && url !== this.url ? source : undefined;
	}
	get retrySource(): MediaSource | undefined {
		return this.retried || this.played ? undefined : this.alternateSource;
	}
	backup(): string | undefined {
		const source = this.retrySource;
		if (!source || (source === "tencent" && !this.hasTencentCapacity()))
			return undefined;
		const url = this.entry?.sources[source];
		if (!url) return undefined;
		this.onFailure?.(this.url);
		this.retried = true;
		this.activeSource = source;
		this.url = url;
		return url;
	}
}
