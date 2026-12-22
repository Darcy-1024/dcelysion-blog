const entries = new Map<string, { data: unknown; time: number }>();
let owner: string | undefined;

export function setCacheOwner(id: string | number) {
	const next = String(id);
	if (owner !== next) {
		clearSwr();
		owner = next;
	}
}
export function getSwr<T>(key: string, staleMs = 30_000) {
	const entry = entries.get(key);
	if (!entry) return undefined;
	entries.delete(key);
	entries.set(key, entry);
	return { data: entry.data as T, stale: Date.now() - entry.time >= staleMs };
}
export function setSwr<T>(key: string, data: T) {
	entries.delete(key);
	entries.set(key, { data, time: Date.now() });
	if (entries.size > 60) entries.delete(entries.keys().next().value!);
}
export function invalidateSwrPrefix(prefix: string) {
	for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
}
export function clearSwr() {
	entries.clear();
	owner = undefined;
}
