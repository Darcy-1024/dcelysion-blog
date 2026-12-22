import { derived, writable } from "svelte/store";
import { route } from "./routes";

export function normalizeRouteHash(raw: string): string {
	const { page, params } = route(raw);
	params.sort();
	const query = params.toString();
	return "#" + page + (query ? "?" + query : "");
}
type RouteContext = { scrollY?: number; filters?: Record<string, string>; lastItemId?: string };
const contexts = new Map<string, RouteContext>();
export function saveRouteContext(raw: string, context: RouteContext) {
	const key = normalizeRouteHash(raw);
	contexts.set(key, { ...contexts.get(key), ...context });
}
export function getRouteContext(raw: string) {
	return contexts.get(normalizeRouteHash(raw));
}
export function saveRouteScroll(raw: string, scrollY: number) {
	saveRouteContext(raw, { scrollY });
}
export function getRouteScroll(raw: string) {
	return getRouteContext(raw)?.scrollY;
}

export type RouteHistory = { dcIdx: number; dcFrom?: string };
const stack: string[] = [];
export function startRouteHistory(hash: string): RouteHistory {
	stack.length = 0;
	stack.push(normalizeRouteHash(hash));
	return { dcIdx: 0 };
}
export function pushRouteHistory(current: RouteHistory, from: string, to: string): RouteHistory {
	stack.splice(current.dcIdx + 1);
	stack.push(normalizeRouteHash(to));
	return { dcIdx: current.dcIdx + 1, dcFrom: normalizeRouteHash(from) };
}
export function replaceRouteHistory(current: RouteHistory, raw: string) {
	stack[current.dcIdx] = normalizeRouteHash(raw);
}
export function trustedRouteHistory(state: unknown, raw: string): RouteHistory | undefined {
	const entry = state as RouteHistory | null;
	if (!entry || !Number.isInteger(entry.dcIdx) || stack[entry.dcIdx] !== normalizeRouteHash(raw)) return;
	return { dcIdx: entry.dcIdx, dcFrom: stack[entry.dcIdx - 1] };
}
const pending = writable(0);
let generation = 0;
export const progressActive = derived(pending, (count) => count > 0);
export function beginNavigationProgress() {
	const epoch = generation;
	let done = false;
	pending.update((count) => count + 1);
	return () => {
		if (done || epoch !== generation) return;
		done = true;
		pending.update((count) => Math.max(0, count - 1));
	};
}
export function clearWorkspaceState() {
	contexts.clear();
	stack.length = 0;
	generation++;
	pending.set(0);
}
