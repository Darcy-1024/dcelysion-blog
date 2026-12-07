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
	tencentAllowed?: boolean;
};
const storageKey = "dcelysion.media.route.v1";
export class MediaRouter {
	private state: RouteState;
	private pending?: Promise<MediaSource>;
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
				this.state =
					cached.phase === "pending"
						? {
								version: 1,
								phase: "ready",
								preferred: "r2",
								tencentAllowed: false,
							}
						: cached;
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
	private persist() {
		try {
			if (!this.storage) throw new Error("storage unavailable");
			this.storage.setItem(storageKey, JSON.stringify(this.state));
		} catch {
			this.storageAvailable = false;
		}
	}
	async selectSource(source: MediaSource): Promise<MediaSource> {
		// Finish any active round before applying the explicit choice.
		while (this.pending) await this.pending;
		return this.start(true, source);
	}
	start(manual = false, source?: MediaSource): Promise<MediaSource> {
		if (this.pending) return this.pending;
		if (!manual && this.state.phase === "ready")
			return Promise.resolve(this.preferred);
		this.state.phase = "pending";
		this.persist();
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.policy.timeoutMs);
		this.pending = this.choose(controller.signal, source)
			.catch(() => this.safeDefault())
			.then((source) => {
				this.state = {
					version: 1,
					phase: "ready",
					preferred: source,
					tencentAllowed: this.state.tencentAllowed,
				};
				this.persist();
				return source;
			})
			.finally(() => {
				clearTimeout(timer);
				this.pending = undefined;
			});
		return this.pending;
	}
	private safeDefault(): MediaSource {
		// Without a fresh capacity permit, never allocate a new Tencent session.
		return this.state.tencentAllowed ? this.policy.defaultSource : "r2";
	}
	private async choose(
		signal: AbortSignal,
		source?: MediaSource,
	): Promise<MediaSource> {
		this.state.tencentAllowed = false;
		if (
			!this.policy.enabled ||
			!this.manifest.capacityUrl ||
			!this.manifest.entries.some(dualReady)
		)
			return this.safeDefault();
		if (source === "r2" || (!source && this.policy.mode === "r2")) return "r2";
		const capacity = await this.request(this.manifest.capacityUrl, {
			signal,
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
		});
		if (!capacity.ok || Number(capacity.headers.get("content-length")) > 1024)
			return "r2";
		if (!capacity.body) return "r2";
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
			permit.expiresAt > Date.now() + 30000
		)
			return "r2";
		this.state.tencentAllowed = true;
		if (source === "tencent" || this.policy.mode === "tencent")
			return "tencent";
		const entry = this.manifest.entries.find(
			(e) =>
				e.id === this.manifest.probe?.id &&
				e.variant === this.manifest.probe?.variant,
		);
		if (!entry || !dualReady(entry) || entry.size > this.policy.probeBytes)
			return "r2";
		const results = await Promise.allSettled(
			(["r2", "tencent"] as const).map(async (source) => {
				const before = performance.now();
				const response = await this.request(entry.sources[source] as string, {
					signal,
					cache: "no-store",
					credentials: "omit",
					redirect: "error",
				});
				if (
					response.status !== 200 ||
					Number(response.headers.get("content-length")) !== entry.size ||
					response.headers.get("content-type")?.split(";")[0] !== entry.mime ||
					!response.body
				)
					throw new Error("probe headers");
				const reader = response.body.getReader();
				const chunks: Uint8Array[] = [];
				let size = 0;
				try {
					for (;;) {
						const part = await reader.read();
						if (part.done) break;
						size += part.value.byteLength;
						if (size > entry.size) throw new Error("probe budget");
						chunks.push(part.value);
					}
				} finally {
					await reader.cancel();
				}
				if (size !== entry.size) throw new Error("probe incomplete");
				const bytes = new Uint8Array(size);
				let offset = 0;
				for (const chunk of chunks) {
					bytes.set(chunk, offset);
					offset += chunk.length;
				}
				const checksum = Array.from(
					new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
					(b) => b.toString(16).padStart(2, "0"),
				).join("");
				if (checksum !== entry.sha256) throw new Error("probe version");
				return performance.now() - before;
			}),
		);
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
	updateEntries(entries: PublicMedia[]): void {
		const urls = new Map<string, PublicMedia>();
		for (const entry of entries) {
			if (!dualReady(entry)) continue;
			for (const url of Object.values(entry.sources))
				if (url) urls.set(url, entry);
			for (const alias of entry.aliases || []) {
				if (alias.revision !== this.revision) continue;
				urls.set(alias.url, entry);
				for (const origin of [
					"https://blog.dcelysion.cn",
					"https://blog-eo.dcelysion.cn",
				])
					urls.set(origin + alias.url, entry);
			}
		}
		this.manifest.entries = entries;
		this.urls = urls;
	}
	attempt(url: string): MediaAttempt {
		const entry = this.policy.enabled ? this.entry(url) : undefined;
		const tencentAllowed =
			this.state.phase === "ready" && this.state.tencentAllowed === true;
		const source =
			tencentAllowed && this.preferred === "tencent" && entry?.sources.tencent
				? "tencent"
				: "r2";
		return new MediaAttempt(
			entry?.sources[source] || url,
			entry,
			source,
			tencentAllowed,
		);
	}
	startedAttempt(url: string): MediaAttempt {
		const entry = this.policy.enabled ? this.entry(url) : undefined;
		return new MediaAttempt(
			url,
			entry,
			entry?.sources.tencent === url
				? "tencent"
				: entry?.sources.r2 === url
					? "r2"
					: "local",
			this.state.tencentAllowed === true,
		);
	}
}
export class MediaAttempt {
	private retried = false;
	played = false;
	constructor(
		public url: string,
		readonly entry: PublicMedia | undefined = undefined,
		private source: MediaSource | "local" | undefined = undefined,
		private tencentAllowed = true,
	) {}
	backup(): string | undefined {
		if (
			this.retried ||
			this.played ||
			!this.entry ||
			(this.source === "r2" && !this.tencentAllowed)
		)
			return undefined;
		this.retried = true;
		const next = this.entry.sources[this.source === "r2" ? "tencent" : "r2"];
		if (next === this.url) return undefined;
		if (next) this.url = next;
		return next;
	}
}
