import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	open,
	readFile,
	rename,
	rm,
	unlink,
	writeFile,
} from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import pg from "pg";
import type {
	Media,
	MediaDependency,
	MediaDestination,
	MediaPlan,
	MediaPurpose,
	MediaVariant,
} from "../shared/media.js";
import {
	mediaPositions,
	mediaPurposes,
	mediaSourceWithoutCode,
} from "../shared/media.js";
import { DraftError, hash, type Queryable, uuid } from "./drafts.js";
import {
	acquireExecutorLock,
	reportExecutorError,
	safeFile,
} from "./executor.js";
import { ensureFlacSeektable } from "./flac-seektable.js";
import { deliverMedia, objectIdentity, serveMedia } from "./media-delivery.js";
import {
	dynamicPublicVariants,
	publicDistribution,
} from "./media-distribution.js";
import { recoverInterruptedMedia, recoverUpload } from "./media-recovery.js";
import {
	atomicCopy,
	digest,
	type ObjectStore,
	privateDirectory,
	verifyFile,
} from "./media-storage.js";
import {
	type DynamicMediaConfig,
	inspectDynamicUpload,
	inspectUpload,
	mediaLimits,
	resolveDynamicMediaConfig,
	transcodeDynamicImage,
	verifyDynamicVariant,
} from "./media-validation.js";
import { inside } from "./paths.js";

export function mediaPlanDigest(plan: MediaPlan): string {
	return hash(
		JSON.stringify(plan, (_key, value: unknown) =>
			value !== null && typeof value === "object" && !Array.isArray(value)
				? Object.fromEntries(
						Object.keys(value)
							.sort()
							.map((key) => [key, (value as Record<string, unknown>)[key]]),
					)
				: value,
		),
	);
}

export type MediaConfiguration = {
	dynamicMedia?: Partial<DynamicMediaConfig>;
	destinations?: Partial<Record<MediaPurpose, MediaDestination>>;
	tencentBase?: string;
	capacityUrl?: string;
	probeId?: string;
	privateRoot: string;
	publicRoot: string;
	repository: string;
	publicBase: string;
};
export class MediaService {
	private db: Queryable;
	private pool?: pg.Pool;
	private worker: Promise<void> | null = null;
	private lease: Promise<() => Promise<void>> | null = null;
	lastExecutionError?: ReturnType<typeof reportExecutorError>;
	private uploadBusy = false;
	private uploads = new Map<string, Promise<Media>>();
	private workPending = false;
	private mutations: Promise<unknown> = Promise.resolve();
	private readonly dynamicConfig: DynamicMediaConfig;
	readonly fingerprint: string;
	constructor(
		readonly config: MediaConfiguration,
		private store: ObjectStore | null,
		databaseUrl: string,
		adapter?: Queryable,
	) {
		this.dynamicConfig = resolveDynamicMediaConfig(config.dynamicMedia);
		const roots = [
			config.privateRoot,
			config.publicRoot,
			config.repository,
		].map((s) => resolve(s));
		if (
			inside(roots[0], roots[1]) ||
			inside(roots[1], roots[0]) ||
			inside(roots[2], roots[0]) ||
			inside(roots[2], roots[1])
		)
			throw new Error(
				"Media roots must be separate and outside the repository",
			);
		const base = new URL(config.publicBase);
		if (
			base.protocol !== "https:" ||
			base.username ||
			base.password ||
			base.search ||
			base.hash
		)
			throw new Error("Media public base requires HTTPS");
		for (const [purpose, destination] of Object.entries(
			config.destinations || {},
		)) {
			if (
				!mediaPurposes.includes(purpose as MediaPurpose) ||
				destination.purpose !== purpose ||
				destination.version !== 1 ||
				!/^[a-z0-9][a-z0-9-]{2,62}$/u.test(destination.bucket)
			)
				throw new Error("Invalid media destination");
			for (const value of [destination.publicBase, destination.tencentBase]) {
				if (!value) continue;
				const parsed = new URL(value);
				if (
					parsed.protocol !== "https:" ||
					parsed.username ||
					parsed.password ||
					parsed.search ||
					parsed.hash
				)
					throw new Error("Media destination requires HTTPS");
			}
			const root = resolve(destination.tencentRoot);
			if (
				!inside(roots[1], root) ||
				inside(roots[0], root) ||
				inside(root, roots[0]) ||
				inside(roots[2], root)
			)
				throw new Error(
					"Media destination root must be inside publicRoot and outside private data/repository",
				);
		}
		this.fingerprint = hash(
			JSON.stringify([
				roots[0],
				roots[1],
				config.publicBase,
				config.tencentBase,
				config.capacityUrl,
				config.probeId,
				store?.identity || "unconfigured",
				config.destinations,
			]),
		);
		if (adapter) this.db = adapter;
		else {
			this.pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
			this.db = this.pool;
		}
	}
	info() {
		return {
			configured: true,
			syncConfigured: Boolean(this.store),
			fingerprint: this.fingerprint,
			limits: mediaLimits,
			dynamicLimits: this.dynamicConfig,
			concurrency: 1,
			purposes: mediaPurposes.filter((purpose) =>
				Boolean(this.destination(purpose)),
			),
		};
	}
	private destination(purpose: MediaPurpose) {
		const configured = this.config.destinations?.[purpose];
		const article = this.config.destinations?.article;
		return (
			configured ??
			(purpose === "dynamic" && article
				? { ...article, purpose: "dynamic" as const }
				: undefined)
		);
	}
	private start() {
		this.lease ??= this.initialize().catch((cause) => {
			this.lease = null;
			throw cause;
		});
		return this.lease;
	}
	private async initialize() {
		await privateDirectory(this.config.privateRoot);
		await privateDirectory(this.config.publicRoot);
		const unlock = await acquireExecutorLock(
			join(this.config.privateRoot, "media.lock"),
			"MEDIA_BUSY",
		);
		try {
			await privateDirectory(join(this.config.privateRoot, "temporary"));
			await privateDirectory(join(this.config.privateRoot, "originals"));
			await recoverInterruptedMedia(
				this.db,
				this.config.privateRoot,
				(id, change) => this.patch(id, change),
			);
			return unlock;
		} catch (cause) {
			await unlock();
			throw cause;
		}
	}
	private serial<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.mutations.then(operation);
		this.mutations = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
	private objects(media: Media) {
		return [
			media.original,
			...(media.preview ? [media.preview] : []),
			...(media.dynamicVariants
				? [media.dynamicVariants.hd, media.dynamicVariants.thumb]
				: []),
		];
	}
	private async patch(id: string, change: Partial<Media>) {
		await this.db.query(
			"UPDATE dc_admin.media SET document=document || $1::jsonb,updated_at=now() WHERE id=$2",
			[JSON.stringify(change), id],
		);
	}
	async get(owner: number, id: string): Promise<Media> {
		const row = (
			await this.db.query(
				"SELECT document FROM dc_admin.media WHERE id=$1 AND owner_id=$2",
				[uuid(id), owner],
			)
		).rows[0];
		if (!row) throw new DraftError(404, "MEDIA_NOT_FOUND");
		return row.document as Media;
	}
	async list(
		owner: number,
		trash: boolean,
		kind: string,
		page = 1,
		purpose = "all",
	) {
		if (
			!["all", "image", "audio", "video", "text"].includes(kind) ||
			!Number.isSafeInteger(page) ||
			page < 1 ||
			(purpose !== "all" && !mediaPurposes.includes(purpose as MediaPurpose))
		)
			throw new DraftError(400, "INPUT");
		const rows = await this.db.query(
			"SELECT document FROM dc_admin.media WHERE owner_id=$1 AND (document->>'deleted')::boolean=$2 AND ($3='all' OR document->>'kind'=$3) AND ($5='all' OR document->>'purpose'=$5 OR NOT(document ? 'purpose')) ORDER BY updated_at DESC,id LIMIT 30 OFFSET $4",
			[owner, trash, kind, (page - 1) * 30, purpose],
		);
		return {
			items: rows.rows.map((r) => r.document as Media),
			page,
			info: this.info(),
		};
	}
	async references(owner: number, id: string) {
		await this.get(owner, id);
		const refs = (
			await this.db.query(
				"SELECT kind,ref_id FROM dc_admin.media_refs WHERE media_id=$1 ORDER BY kind,ref_id LIMIT 100",
				[id],
			)
		).rows;
		return {
			refs,
			physicalCleanupAllowed: false,
			reason: "HISTORY_INDEX_INCOMPLETE",
		};
	}
	async deleted(owner: number, id: string, deleted: boolean) {
		const media = await this.get(owner, id);
		if (!deleted && media.local === "ready") {
			try {
				const manifest = JSON.parse(
					await readFile(
						await safeFile(
							join(this.config.privateRoot, "originals"),
							`${media.id}/manifest.json`,
						),
						"utf8",
					),
				) as Media;
				if (
					JSON.stringify(this.objects(media).map(objectIdentity)) !==
					JSON.stringify(this.objects(manifest).map(objectIdentity))
				)
					throw new DraftError(422, "MEDIA_INTEGRITY");
				for (const object of this.objects(media))
					await verifyFile(await this.localFile(object), object);
			} catch {
				throw new DraftError(422, "MEDIA_INTEGRITY");
			}
		}
		await this.patch(id, { deleted });
		return this.get(owner, id);
	}
	async retry(owner: number, id: string) {
		const media = await this.get(owner, id);
		const transcode =
			media.purpose === "dynamic" && media.transcodeState === "failed";
		if (
			media.local !== "ready" ||
			(!transcode && media.privateCopy !== "failed")
		)
			throw new DraftError(409, "MEDIA_STATE");
		await this.patch(id, {
			...(transcode ? { transcodeState: "queued" as const } : {}),
			privateCopy: "queued",
			error: null,
			stage: "queued",
		});
		this.kick();
		return this.get(owner, id);
	}
	async upload(
		owner: number,
		requestId: string,
		name: string,
		size: number,
		stream: AsyncIterable<Uint8Array>,
		purpose?: unknown,
	) {
		const id = uuid(requestId);
		const dynamic = purpose === "dynamic";
		if (
			!name ||
			name.length > 180 ||
			[...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
			!Number.isSafeInteger(size) ||
			size < 1 ||
			size > (dynamic ? this.dynamicConfig.maxBytes : mediaLimits.video)
		)
			throw new DraftError(422, "MEDIA_SIZE");
		if (!dynamic && this.uploadBusy) throw new DraftError(429, "MEDIA_BUSY");
		if (!dynamic) this.uploadBusy = true;
		// The directory lease excludes other processes. Serialize only matching
		// request IDs within this process; unrelated dynamic uploads can stream concurrently.
		const previous = this.uploads.get(id);
		const operation = (async () => {
			await previous?.catch(() => undefined);
			return this.uploadRecord(owner, id, name, size, stream, purpose);
		})();
		this.uploads.set(id, operation);
		try {
			return await operation;
		} finally {
			if (this.uploads.get(id) === operation) this.uploads.delete(id);
			if (!dynamic) this.uploadBusy = false;
		}
	}
	private async uploadRecord(
		owner: number,
		id: string,
		name: string,
		size: number,
		stream: AsyncIterable<Uint8Array>,
		purpose: unknown,
	): Promise<Media> {
		await this.start().catch((cause) => {
			this.lastExecutionError = reportExecutorError(
				"media",
				"initialize",
				cause,
			);
			throw cause;
		});
		const folder = join(this.config.privateRoot, "temporary", randomUUID());
		let created = false;
		try {
			let existing: Media | null = null;
			try {
				existing = await recoverUpload(
					this.db,
					this.config.privateRoot,
					await this.get(owner, id),
				);
			} catch (cause) {
				if (!(cause instanceof DraftError) || cause.status !== 404) throw cause;
			}
			if (
				existing &&
				(((existing.purpose !== "dynamic" || existing.local !== "ready") &&
					existing.name !== name) ||
					(purpose !== undefined && existing.purpose !== purpose))
			)
				throw new DraftError(409, "REQUEST_REUSE");
			if (!existing && !mediaPurposes.includes(purpose as MediaPurpose))
				throw new DraftError(422, "MEDIA_PURPOSE");
			const selectedDestination =
				existing?.destination ||
				(existing ? undefined : this.destination(purpose as MediaPurpose));
			const destination = selectedDestination
				? structuredClone(selectedDestination)
				: undefined;
			if (!existing && !destination)
				throw new DraftError(422, "MEDIA_PURPOSE_NOT_CONFIGURED");
			if (!existing) {
				const pending: Media = {
					purpose: purpose as MediaPurpose,
					version: 1,
					destination: structuredClone(destination),
					id,
					name,
					kind: "text",
					original: { key: "", sha256: "", size, mime: "", ext: "" },
					local: "uploading",
					privateCopy: "queued",
					publicCopy: "absent",
					stage: "uploading",
					error: null,
					attempt: 0,
					deleted: false,
					createdAt: new Date().toISOString(),
				};
				const inserted = await this.db.query(
					"INSERT INTO dc_admin.media(id,owner_id,document) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING id",
					[id, owner, JSON.stringify(pending)],
				);
				if (!inserted.rows.length) throw new DraftError(409, "REQUEST_REUSE");
				created = true;
			} else if (existing.local !== "ready") {
				await this.patch(id, {
					local: "uploading",
					stage: "uploading",
					error: null,
				});
				created = true;
			}
			await privateDirectory(folder);
			const temporary = join(folder, "upload.partial");
			const output = await open(temporary, "wx", 0o600);
			const checksum = createHash("sha256");
			let received = 0;
			try {
				for await (const chunk of stream) {
					received += chunk.length;
					if (received > size) throw new DraftError(422, "MEDIA_SIZE");
					checksum.update(chunk);
					await output.writeFile(chunk);
				}
				if (received !== size) throw new DraftError(422, "MEDIA_SIZE");
				await output.sync();
			} finally {
				await output.close();
			}
			const uploadHash = checksum.digest("hex");
			if (existing?.local === "ready") {
				if (
					existing.original.sha256 === uploadHash &&
					existing.original.size === size
				) {
					this.kick();
					return this.get(owner, id);
				}
				// A FLAC retry may contain the bytes from before SEEKTABLE insertion.
				if (existing.original.ext !== "flac")
					throw new DraftError(409, "REQUEST_REUSE");
			} else {
				// A failed upload with known immutable bytes can never be reused for replacement bytes.
				const receipt = (
					await this.db.query(
						"SELECT upload_hash FROM dc_admin.media WHERE id=$1 AND owner_id=$2",
						[id, owner],
					)
				).rows[0];
				if (
					receipt.upload_hash &&
					(receipt.upload_hash !== uploadHash ||
						existing?.original.size !== size)
				)
					throw new DraftError(409, "REQUEST_REUSE");
			}
			const dynamic = (existing?.purpose ?? purpose) === "dynamic";
			if (dynamic)
				await this.db.query(
					"UPDATE dc_admin.media SET upload_hash=$1,document=jsonb_set(document,'{original,size}',to_jsonb($2::bigint)),updated_at=now() WHERE id=$3 AND owner_id=$4",
					[uploadHash, size, id, owner],
				);
			if (existing?.local !== "ready")
				await this.patch(id, { stage: "validating" });
			let metadata: Awaited<ReturnType<typeof inspectUpload>>;
			try {
				metadata = dynamic
					? await inspectDynamicUpload(
							temporary,
							name,
							size,
							this.dynamicConfig,
						)
					: await inspectUpload(
							temporary,
							name,
							size,
							join(folder, "preview.partial"),
							existing?.purpose ?? (purpose as MediaPurpose),
						);
			} catch (cause) {
				if (existing?.local === "ready")
					throw new DraftError(409, "REQUEST_REUSE");
				if (cause instanceof DraftError) throw cause;
				throw new DraftError(422, "MEDIA_TYPE");
			}
			const seektable =
				metadata.kind === "audio" && metadata.ext === "flac"
					? await ensureFlacSeektable(temporary)
					: undefined;
			const identity =
				seektable === "added"
					? await digest(createReadStream(temporary), mediaLimits.audio)
					: { sha256: uploadHash, size };
			if (existing?.local === "ready") {
				if (
					existing.original.sha256 !== identity.sha256 ||
					existing.original.size !== identity.size
				)
					throw new DraftError(409, "REQUEST_REUSE");
				this.kick();
				return this.get(owner, id);
			}
			const original: MediaVariant = {
				key: `${id}/original-${identity.sha256}.${metadata.ext}`,
				...identity,
				mime: metadata.mime,
				ext: metadata.ext,
				...(dynamic ? { width: metadata.width, height: metadata.height } : {}),
			};
			await rename(temporary, join(folder, original.key.split("/")[1]));
			let preview: MediaVariant | undefined;
			if (metadata.previewPath && metadata.previewExt) {
				const checked = await digest(
					createReadStream(metadata.previewPath),
					mediaLimits.image,
				);
				preview = {
					...checked,
					key: `${id}/preview-${checked.sha256}.${metadata.previewExt}`,
					mime: `image/${metadata.previewExt}`,
					ext: metadata.previewExt,
				};
				await rename(
					metadata.previewPath,
					join(folder, preview.key.split("/")[1]),
				);
			}
			const media: Media = {
				...(existing
					? {
							purpose: existing.purpose,
							version: existing.version,
							destination: existing.destination,
						}
					: {
							purpose: purpose as MediaPurpose,
							version: 1,
							destination: structuredClone(destination),
						}),
				id,
				name,
				kind: metadata.kind,
				original,
				...(seektable === "unavailable"
					? { flacSeektableUnavailable: true }
					: {}),
				...(preview ? { preview } : {}),
				...(dynamic
					? {
							transcodeState: "queued" as const,
							specVersion: this.dynamicConfig.specVersion,
							...(metadata.exifTime ? { exifTime: metadata.exifTime } : {}),
						}
					: {}),
				...(metadata.width
					? { width: metadata.width, height: metadata.height }
					: {}),
				local: "ready",
				privateCopy: "queued",
				publicCopy: "absent",
				stage: "queued",
				error: null,
				attempt: 0,
				deleted: existing?.deleted || false,
				createdAt: existing?.createdAt || new Date().toISOString(),
			};
			await writeFile(join(folder, "manifest.json"), JSON.stringify(media), {
				mode: 0o600,
			});
			await rename(folder, join(this.config.privateRoot, "originals", id));
			await this.db.query(
				"UPDATE dc_admin.media SET document=$1::jsonb,upload_hash=$2,updated_at=now() WHERE id=$3",
				[JSON.stringify(media), original.sha256, id],
			);
			created = false;
			this.kick();
			if (dynamic) {
				const matches = await this.duplicates(owner, media);
				media.duplicateMatches = matches.map(
					({ id, name, original, createdAt }) => ({
						id,
						name,
						size: original.size,
						createdAt,
					}),
				);
				await this.patch(id, { duplicateMatches: media.duplicateMatches });
			}
			return media;
		} catch (cause) {
			if (created)
				await this.patch(id, {
					local: "failed",
					privateCopy: "failed",
					stage: "upload_failed",
					error: cause instanceof DraftError ? cause.code : "UPLOAD_FAILED",
				});
			throw cause;
		} finally {
			// Only this freshly generated temporary folder is cleaned; no original/public object is deleted.
			if (
				inside(resolve(this.config.privateRoot, "temporary"), resolve(folder))
			)
				await rm(folder, { recursive: true, force: true });
		}
	}
	private async duplicates(owner: number, media: Media): Promise<Media[]> {
		const rows = await this.db.query(
			"SELECT document FROM dc_admin.media WHERE owner_id=$1 AND upload_hash=$2 AND (document->'original'->>'size')::bigint=$3 AND id<>$4 AND document->>'local'='ready' ORDER BY updated_at DESC,id",
			[owner, media.original.sha256, media.original.size, media.id],
		);
		return rows.rows.map((row) => row.document as Media);
	}
	private localFile(object: MediaVariant) {
		return safeFile(join(this.config.privateRoot, "originals"), object.key);
	}
	kick() {
		this.workPending = true;
		if (!this.worker)
			this.worker = (async () => {
				try {
					do {
						this.workPending = false;
						await this.drain();
					} while (this.workPending);
				} catch (cause) {
					this.lastExecutionError = reportExecutorError(
						"media",
						"drain",
						cause,
					);
				} finally {
					this.worker = null;
				}
			})();
	}
	async idle() {
		while (this.uploads.size || this.worker) {
			await Promise.allSettled(this.uploads.values());
			await this.worker;
		}
	}
	private async transcode(owner: number, media: Media) {
		const root = join(this.config.privateRoot, "originals");
		const folder = join(this.config.privateRoot, "temporary", randomUUID());
		await this.patch(media.id, {
			transcodeState: "running",
			stage: "transcoding",
		});
		try {
			const original = await this.localFile(media.original);
			await verifyFile(original, media.original);
			let variants: Media["dynamicVariants"];
			for (const candidate of await this.duplicates(owner, media)) {
				if (
					candidate.purpose !== "dynamic" ||
					candidate.specVersion !== this.dynamicConfig.specVersion ||
					candidate.transcodeState !== "ready"
				)
					continue;
				try {
					const pair = dynamicPublicVariants(candidate);
					const hd = await this.localFile(pair.original);
					const thumb = await this.localFile(pair.preview);
					await verifyDynamicVariant(hd, pair.original);
					await verifyDynamicVariant(thumb, pair.preview);
					const copy = {
						hd: {
							...pair.original,
							key: `${media.id}/hd-${pair.original.sha256}.avif`,
						},
						thumb: {
							...pair.preview,
							key: `${media.id}/thumb-${pair.preview.sha256}.avif`,
						},
					};
					await atomicCopy(root, copy.hd.key, hd, copy.hd);
					await atomicCopy(root, copy.thumb.key, thumb, copy.thumb);
					variants = copy;
					break;
				} catch {
					// A corrupt or unavailable derivative cannot be reused.
				}
			}
			if (!variants) {
				await privateDirectory(folder);
				variants = await transcodeDynamicImage(
					original,
					folder,
					media.id,
					this.dynamicConfig,
				);
				for (const variant of ["hd", "thumb"] as const)
					await atomicCopy(
						root,
						variants[variant].key,
						join(folder, `${variant}.avif`),
						variants[variant],
					);
			}
			const change: Partial<Media> = {
				dynamicVariants: variants,
				transcodeState: "ready",
				specVersion: this.dynamicConfig.specVersion,
				privateCopy: "queued",
				stage: "queued",
				error: null,
			};
			const manifest = { ...(await this.get(owner, media.id)), ...change };
			const directory = join(root, media.id);
			const temporaryManifest = join(
				directory,
				`manifest-${randomUUID()}.partial`,
			);
			try {
				await writeFile(temporaryManifest, JSON.stringify(manifest), {
					flag: "wx",
					mode: 0o600,
				});
				await rename(temporaryManifest, join(directory, "manifest.json"));
			} finally {
				await rm(temporaryManifest, { force: true });
			}
			await this.patch(media.id, change);
		} catch (cause) {
			this.lastExecutionError = reportExecutorError(
				"media",
				"transcode",
				cause,
				media.id,
			);
			await this.patch(media.id, {
				transcodeState: "failed",
				stage: "transcode_failed",
				error:
					cause instanceof DraftError ? cause.code : "MEDIA_TRANSCODE_FAILED",
			});
		} finally {
			if (
				inside(resolve(this.config.privateRoot, "temporary"), resolve(folder))
			)
				await rm(folder, { recursive: true, force: true });
		}
	}
	private async drain() {
		await this.start();
		for (;;) {
			const queued = (
				await this.db.query(
					"SELECT owner_id,document FROM dc_admin.media WHERE document->>'local'='ready' AND document->>'purpose'='dynamic' AND document->>'transcodeState'='queued' ORDER BY updated_at LIMIT 1",
				)
			).rows[0];
			if (queued) {
				// Sharp runs outside the mutation lock shared with publication.
				await this.transcode(Number(queued.owner_id), queued.document as Media);
				continue;
			}
			const synced = await this.serial(() => this.syncPrivate());
			if (!synced) break;
		}
	}
	private async syncPrivate() {
		const row = (
			await this.db.query(
				"SELECT id,owner_id,document FROM dc_admin.media WHERE document->>'local'='ready' AND document->>'privateCopy'='queued' AND COALESCE(document->>'transcodeState','') NOT IN ('queued','running') ORDER BY updated_at LIMIT 1",
			)
		).rows[0];
		if (!row) return false;
		const media = row.document as Media;
		await this.patch(media.id, {
			privateCopy: "running",
			stage: "sync_private",
			attempt: media.attempt + 1,
		});
		try {
			if (!this.store) throw new DraftError(503, "R2_NOT_CONFIGURED");
			for (const object of this.objects(media)) {
				const file = await this.localFile(object);
				await verifyFile(file, object);
				await this.store.put("private", object, file);
				await this.store.verify("private", object);
			}
			await this.patch(media.id, {
				privateCopy: "ready",
				...(media.transcodeState === "failed"
					? { stage: "transcode_failed" }
					: { stage: "private_verified", error: null }),
			});
		} catch (cause) {
			this.lastExecutionError = reportExecutorError(
				"media",
				"sync_private",
				cause,
				media.id,
			);
			await this.patch(media.id, {
				privateCopy: "failed",
				stage: "sync_failed",
				error: cause instanceof DraftError ? cause.code : "R2_SYNC_FAILED",
			});
		}
		return true;
	}
	async validateSource(owner: number, source: string) {
		for (const reference of mediaPositions(source))
			if (reference.url.startsWith("/__managed-media/")) {
				const match =
					/^\/__managed-media\/([a-f0-9-]{36})\/(original|preview)$/u.exec(
						reference.url,
					);
				if (!match) throw new DraftError(422, "MEDIA_REFERENCE");
				const media = await this.get(owner, match[1]);
				if (
					media.local !== "ready" ||
					(match[2] === "preview" &&
						!media.preview &&
						media.purpose !== "dynamic")
				)
					throw new DraftError(422, "MEDIA_NOT_READY");
			}
	}
	async plan(
		owner: number,
		source: string,
		preview = false,
	): Promise<MediaPlan> {
		await this.validateSource(owner, source);
		const dependencies: MediaDependency[] = [];
		let resolved = source;
		const known = (
			await this.db.query(
				"SELECT document FROM dc_admin.media WHERE owner_id=$1 AND document->>'local'='ready' AND (position(document->'original'->>'key' IN $2)>0 OR (document ? 'preview' AND position(document->'preview'->>'key' IN $2)>0) OR position(document->'dynamicVariants'->'hd'->>'key' IN $2)>0 OR position(document->'dynamicVariants'->'thumb'->>'key' IN $2)>0)",
				[owner, source],
			)
		).rows.map((row) => row.document as Media);
		for (const reference of mediaPositions(source).reverse()) {
			const match =
				/^\/__managed-media\/([a-f0-9-]{36})\/(original|preview)$/u.exec(
					reference.url,
				);
			const existing = known
				.flatMap((media) =>
					this.objects(media).map((object) => ({ media, object })),
				)
				.find(
					({ media, object }) =>
						reference.url ===
						`${(media.destination?.publicBase || this.config.publicBase).replace(/\/$/u, "")}/${object.key}`,
				);
			if (!match && !existing) continue;
			const media = match ? await this.get(owner, match[1]) : existing?.media;
			if (!media) continue;
			if (media.purpose === "dynamic") {
				let variants: ReturnType<typeof dynamicPublicVariants>;
				try {
					variants = dynamicPublicVariants(media);
					for (const object of Object.values(variants))
						await verifyDynamicVariant(await this.localFile(object), object);
				} catch {
					throw new DraftError(422, "MEDIA_NOT_READY", { id: media.id });
				}
				const base = (
					media.destination?.publicBase || this.config.publicBase
				).replace(/\/$/u, "");
				for (const variant of ["original", "preview"] as const) {
					const object = variants[variant];
					if (
						!dependencies.some(
							(dependency) =>
								dependency.id === media.id && dependency.variant === variant,
						)
					)
						dependencies.push({
							id: media.id,
							variant,
							object,
							url: `${base}/${object.key}`,
							...(media.destination
								? {
										destination: structuredClone(media.destination),
										version: media.version,
									}
								: {}),
						});
				}
				const replacement = preview
					? `/__admin_media/${variants.original.key}`
					: `${base}/${variants.original.key}`;
				resolved =
					resolved.slice(0, reference.start) +
					replacement +
					resolved.slice(reference.end);
				continue;
			}
			const variant = match
				? (match[2] as "original" | "preview")
				: existing?.object.key === media.original.key
					? "original"
					: "preview";
			const object = media[variant] as MediaVariant;
			const url = `${(media.destination?.publicBase || this.config.publicBase).replace(/\/$/u, "")}/${object.key}`;
			dependencies.push({
				id: media.id,
				variant,
				object,
				url,
				...(media.destination
					? {
							destination: structuredClone(media.destination),
							version: media.version,
						}
					: {}),
			});
			const replacement = preview ? `/__admin_media/${object.key}` : url;
			resolved =
				resolved.slice(0, reference.start) +
				replacement +
				resolved.slice(reference.end);
		}
		if (mediaSourceWithoutCode(resolved).includes("/__managed-media/"))
			throw new DraftError(422, "MEDIA_REFERENCE");
		return { source: resolved, dependencies, fingerprint: this.fingerprint };
	}
	async ensure(
		owner: number,
		plan: MediaPlan,
		publish: boolean,
		previewRoot?: string,
	) {
		return this.serial(async () => {
			await this.start();
			if (
				plan.dependencies.some((dependency) => !dependency.destination) &&
				plan.fingerprint !== this.fingerprint
			)
				throw new DraftError(409, "MEDIA_CONFIG_CHANGED");
			await deliverMedia(
				{
					config: this.config,
					store: this.store,
					db: this.db,
					get: (id) => this.get(owner, id),
					patch: (id, change) => this.patch(id, change),
					localFile: (object) => this.localFile(object),
				},
				owner,
				plan,
				publish,
				previewRoot,
			);
		});
	}
	async distribution(owner: number, snapshot: string) {
		const rows = await this.db.query(
			"SELECT document FROM dc_admin.media WHERE owner_id=$1 AND document ? 'publicKeys'",
			[owner],
		);
		return publicDistribution(
			rows.rows.map((r) => r.document as Media),
			snapshot,
			this.config.publicBase,
			this.config.tencentBase,
			this.config.capacityUrl,
			this.config.probeId,
		);
	}
	async studioDistribution(owner: number, ids: string[], snapshot: string) {
		const records = await Promise.all(
			[...new Set(ids)].map((id) => this.get(owner, id)),
		);
		return publicDistribution(
			records,
			snapshot,
			this.config.publicBase,
			this.config.tencentBase,
			this.config.capacityUrl,
			this.config.probeId,
		);
	}
	// Archived derivatives keep their immutable keys. The raw upload identity is
	// retained for deduplication and historical receipts.
	async archiveDynamic(owner: number, ids: string[]) {
		await this.start();
		return this.serial(async () => {
			for (const id of new Set(ids)) {
				const media = await this.get(owner, id);
				if (media.purpose !== "dynamic") continue;
				try {
					if (!this.store) throw new DraftError(503, "R2_NOT_CONFIGURED");
					let originalReady = true;
					try {
						await verifyFile(
							await this.localFile(media.original),
							media.original,
						);
						await this.store.verify("private", media.original);
					} catch {
						originalReady = false;
					}
					if (originalReady && !media.dynamicVariants) continue;
					const pair = dynamicPublicVariants(media);
					for (const object of Object.values(pair)) {
						if (!originalReady) {
							await this.store.verify("public", object, media.destination);
							await this.store.verifyPublicDelivery(object, media.destination);
						}
						try {
							await verifyDynamicVariant(await this.localFile(object), object);
						} catch {
							if (!this.store.get)
								throw new DraftError(503, "MEDIA_ARCHIVE_UNAVAILABLE");
							const temporary = join(
								this.config.privateRoot,
								"temporary",
								randomUUID(),
							);
							try {
								await this.store.get(
									"public",
									object,
									temporary,
									media.destination,
								);
								await verifyDynamicVariant(temporary, object);
								await atomicCopy(
									join(this.config.privateRoot, "originals"),
									object.key,
									temporary,
									object,
								);
							} finally {
								await rm(temporary, { force: true });
							}
						}
						const file = await this.localFile(object);
						await verifyDynamicVariant(file, object);
						await this.store.put("private", object, file);
						await this.store.verify("private", object);
					}
					await this.patch(id, { privateCopy: "ready", error: null });
				} catch {
					await this.patch(id, { error: "PRIVATE_ARCHIVE_FAILED" });
					throw new DraftError(422, "PRIVATE_ARCHIVE_FAILED", { mediaId: id });
				}
			}
		});
	}
	cleanupCopies(media: Media, scope: "private_original" | "public_variant") {
		if (media.purpose !== "dynamic") return [];
		const objects =
			scope === "private_original"
				? [media.original]
				: Object.values(dynamicPublicVariants(media));
		const storageScope = scope === "private_original" ? "private" : "public";
		return objects.flatMap((object) => [
			{
				object,
				bucket:
					storageScope === "private" ? "local:originals" : "local:tencent",
			},
			{
				object,
				bucket:
					this.store?.bucket?.(
						storageScope,
						object,
						storageScope === "public" ? media.destination : undefined,
					) || "unconfigured",
			},
		]);
	}
	async withCleanupLock<T>(operation: () => Promise<T>) {
		await this.start();
		return this.serial(operation);
	}
	async removeCleanupCopy(
		owner: number,
		id: string,
		scope: "private_original" | "public_variant",
		key: string,
		sha256: string,
		size: number,
		bucket: string,
	) {
		const media = await this.get(owner, id);
		const copy = this.cleanupCopies(media, scope).find(
			(item) =>
				item.bucket === bucket &&
				item.object.key === key &&
				item.object.sha256 === sha256 &&
				item.object.size === size,
		);
		if (!copy || !key.startsWith(id + "/") || bucket === "unconfigured")
			throw new DraftError(409, "OBJECT_IDENTITY_UNKNOWN");
		const { object } = copy;
		if (scope === "private_original") {
			if (!this.store) throw new DraftError(503, "R2_NOT_CONFIGURED");
			for (const variant of Object.values(dynamicPublicVariants(media))) {
				await verifyDynamicVariant(await this.localFile(variant), variant);
				await this.store.verify("private", variant);
			}
		}
		if (bucket.startsWith("local:")) {
			const root =
				scope === "private_original"
					? join(this.config.privateRoot, "originals")
					: media.destination?.tencentRoot || this.config.publicRoot;
			const file = await safeFile(root, key);
			await verifyFile(file, object);
			await unlink(file);
		} else {
			if (!this.store?.delete)
				throw new DraftError(503, "MEDIA_DELETE_UNAVAILABLE");
			await this.store.delete(
				scope === "private_original" ? "private" : "public",
				object,
				scope === "public_variant" ? media.destination : undefined,
			);
		}
	}
	async serve(
		owner: number,
		id: string,
		variant: string,
		req: IncomingMessage,
		res: ServerResponse,
	) {
		await serveMedia(
			this.config.privateRoot,
			await this.get(owner, id),
			variant,
			req,
			res,
		);
	}
	async close() {
		await this.idle();
		await this.mutations;
		try {
			if (this.lease) {
				const unlock = await this.lease;
				await unlock();
				this.lease = null;
			}
		} finally {
			await this.pool?.end();
		}
	}
}
