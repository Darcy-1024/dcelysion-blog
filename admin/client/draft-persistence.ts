import type { OfflineDraftRecord, OfflineDraftStore } from "./studio-offline";

const database = "dc_studio_offline_v1";
const drafts = "drafts";
const files = "attachments";

// Version 1 kept the files inline. Read those records as-is and split them
// on the next successful save, in the same transaction as the metadata.
type Metadata = OfflineDraftRecord & { attachmentVersion?: string };

export function createIndexedDbOfflineStore(): OfflineDraftStore {
	let connection: Promise<IDBDatabase> | undefined;
	const lastWrite = new Map<
		string,
		{ version: string; blobs: OfflineDraftRecord["blobs"] }
	>();

	function open() {
		if (connection) return connection;
		connection = new Promise<IDBDatabase>((resolve, reject) => {
			if (typeof indexedDB === "undefined")
				return reject(new Error("INDEXEDDB_UNAVAILABLE"));
			const request = indexedDB.open(database, 2);
			let blocked = false;
			request.onblocked = () => {
				blocked = true;
				reject(new Error("INDEXEDDB_BLOCKED"));
			};
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(drafts))
					db.createObjectStore(drafts, { keyPath: "key" });
				if (!db.objectStoreNames.contains(files)) db.createObjectStore(files);
			};
			request.onerror = () => reject(request.error);
			request.onsuccess = () => {
				const db = request.result;
				if (blocked) return db.close();
				db.onversionchange = () => {
					db.close();
					connection = undefined;
					lastWrite.clear();
				};
				resolve(db);
			};
		});
		connection.catch(() => {
			connection = undefined;
		});
		return connection;
	}

	async function transaction<T>(
		mode: IDBTransactionMode,
		work: (metadata: IDBObjectStore, attachments: IDBObjectStore) => Promise<T>,
	): Promise<T> {
		const db = await open();
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction([drafts, files], mode);
			const result = work(tx.objectStore(drafts), tx.objectStore(files));
			// A successful request can still be rolled back at commit (e.g. quota).
			tx.oncomplete = () => resolve(result);
			tx.onabort = () => reject(tx.error ?? new Error("INDEXEDDB_TX_ABORTED"));
			result.catch((error) => {
				reject(error);
				tx.abort();
			});
		});
	}

	function read<T>(request: IDBRequest<T>) {
		return new Promise<T>((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}

	async function hydrate(record: Metadata, attachments: IDBObjectStore) {
		if (record.attachmentVersion) {
			record.blobs = (await read(attachments.get(record.key))) ?? {};
		}
		return record;
	}

	async function remove(range: IDBKeyRange | string) {
		const keys = await transaction(
			"readwrite",
			async (metadata, attachments) => {
				const keys = await read(metadata.getAllKeys(range));
				metadata.delete(range);
				attachments.delete(range);
				return keys;
			},
		);
		for (const key of keys) lastWrite.delete(String(key));
		return keys.length;
	}

	const prefixRange = (prefix: string) =>
		IDBKeyRange.bound(prefix, `${prefix}\uffff`);
	return {
		async get(key) {
			return transaction("readonly", async (metadata, attachments) => {
				const record = await read(metadata.get(key));
				return record ? hydrate(record, attachments) : null;
			});
		},
		async put(record) {
			const { key, blobs } = record;
			const previous = lastWrite.get(key);
			const ids = Object.keys(blobs);
			const sameFiles =
				previous &&
				ids.length === Object.keys(previous.blobs).length &&
				ids.every((id) => blobs[id].blob === previous.blobs[id]?.blob);
			const version = await transaction(
				"readwrite",
				async (metadata, attachments) => {
					const current: Metadata | undefined = sameFiles
						? await read(metadata.get(key))
						: undefined;
					const reuse =
						previous && current?.attachmentVersion === previous.version;
					const version = reuse
						? previous.version
						: ids.length
							? crypto.randomUUID()
							: "";
					if (!reuse) {
						if (ids.length) attachments.put(blobs, key);
						else attachments.delete(key);
					}
					metadata.put({
						...record,
						blobs: {},
						attachmentVersion: ids.length ? version : undefined,
					});
					return version;
				},
			);
			if (ids.length) lastWrite.set(key, { version, blobs });
			else lastWrite.delete(key);
		},
		async delete(key) {
			await remove(key);
		},
		async listByPrefix(prefix) {
			return transaction("readonly", async (metadata, attachments) => {
				const records: Metadata[] = await read(
					metadata.getAll(prefixRange(prefix)),
				);
				const result = await Promise.all(
					records.map((record) => hydrate(record, attachments)),
				);
				return result.sort(
					(a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
				);
			});
		},
		deleteByPrefix: (prefix) => remove(prefixRange(prefix)),
	};
}
