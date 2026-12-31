import { derived, get, writable } from "svelte/store";
import type { Job } from "../shared/publishing";
import { jobStatus, running } from "./publication";
import { request, message } from "./request";

const recent = writable<Job[]>([]);
export const jobs = { subscribe: recent.subscribe };
const hydration = writable({ loading: false, error: "" });
export const taskListStatus = { subscribe: hydration.subscribe };
export const pollError = writable<Record<string, string>>({});
export const runningCount = derived(jobs, (list) => list.filter(running).length);
export const recentFailureCount = derived(jobs, (list) => list.filter((job) => job.status === "failed").length);
export const lastCompletedPublishAt = writable<{ job: Job; serial: number } | null>(null);
let completedSerial = 0;
let epoch = 0;
let consumers = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let listRequest: Promise<void> | undefined;
const inFlight = new Map<string, Promise<Job | undefined>>();
let navigate: ((target: string) => boolean) | undefined;
export function setTaskNavigation(go: typeof navigate) { navigate = go; }
export function retainTaskCenter() {
	const token = epoch;
	consumers++;
	return () => {
		if (token === epoch && --consumers === 0) resetTaskCenter();
	};
}

type SnackbarInput = { tone: "info" | "success" | "error"; text: string; actionLabel?: string; onAction?: () => void };
type Snackbar = SnackbarInput & { id: string };
const queue = writable<Snackbar[]>([]);
export const snackbars = { subscribe: queue.subscribe };
let snackTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSnackbar() {
	clearTimeout(snackTimer);
	const next = get(queue)[0];
	if (next) snackTimer = setTimeout(() => dismissSnackbar(next.id), next.tone === "error" || next.onAction ? 9000 : 5500);
}
export function pushSnackbar(input: SnackbarInput) {
	const empty = !get(queue).length;
	queue.update((list) => [...list, { ...input, id: crypto.randomUUID() }]);
	if (empty) scheduleSnackbar();
}
export function dismissSnackbar(id: string) {
	const first = get(queue)[0]?.id === id;
	queue.update((list) => list.filter((item) => item.id !== id));
	if (first) scheduleSnackbar();
}
function schedule() {
	if (timer || !get(recent).some((job) => running(job) && !get(pollError)[job.id])) return;
	timer = setTimeout(async () => {
		timer = undefined;
		const token = epoch;
		await Promise.all(get(recent).filter((job) => running(job) && !get(pollError)[job.id]).map((job) => retryTaskPoll(job.id)));
		if (token === epoch) schedule();
	}, 2000);
}
export function upsertTask(job: Job) {
	const previous = get(recent).find((item) => item.id === job.id);
	// A list response may have started before the final polling response.
	if (previous && (previous.attempt > job.attempt || (previous.attempt === job.attempt && !running(previous) && running(job)))) return;
	recent.update((list) => [job, ...list.filter((item) => item.id !== job.id)]
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12));
	if (previous && running(previous) && !running(job)) {
		pushSnackbar({
			tone: job.status === "failed" ? "error" : "success",
			text: jobStatus(job), actionLabel: "查看记录",
			onAction: () => { navigate?.("history?job=" + encodeURIComponent(job.id)); },
		});
	}
	if (job.kind === "publish" && previous && ((!previous.effects.installed && job.effects.installed) || (previous.status !== "succeeded" && job.status === "succeeded"))) {
		lastCompletedPublishAt.set({ job, serial: ++completedSerial });
	}
	schedule();
}
export function syncTaskList(list: Job[]) {
	for (const job of list) upsertTask(job);
}
export function hydrateTasks(): Promise<void> {
	if (listRequest) return listRequest;
	const token = epoch;
	hydration.set({ loading: true, error: "" });
	listRequest = request<Job[]>("/api/jobs")
		.then((list) => {
			if (token !== epoch) return;
			syncTaskList(list);
			hydration.set({ loading: false, error: "" });
		})
		.catch((cause) => {
			if (token === epoch) hydration.set({ loading: false, error: message(cause) });
		})
		.finally(() => {
			if (token === epoch) listRequest = undefined;
		});
	return listRequest;
}
export function retryTaskPoll(id: string): Promise<Job | undefined> {
	const existing = inFlight.get(id);
	if (existing) return existing;
	const token = epoch;
	const promise = request<Job>("/api/jobs/" + encodeURIComponent(id)).then((job) => {
		if (token !== epoch) return;
		pollError.update(({ [id]: _, ...rest }) => rest);
		upsertTask(job);
		return job;
	}).catch((cause) => {
		if (token === epoch) pollError.update((errors) => ({ ...errors, [id]: message(cause) }));
		return undefined;
	}).finally(() => {
		if (token === epoch) {
			inFlight.delete(id);
			schedule();
		}
	});
	inFlight.set(id, promise);
	return promise;
}
export function resetTaskCenter() {
	epoch++;
	consumers = 0;
	clearTimeout(timer);
	timer = undefined;
	listRequest = undefined;
	clearTimeout(snackTimer);
	inFlight.clear();
	recent.set([]);
	hydration.set({ loading: false, error: "" });
	pollError.set({});
	queue.set([]);
	lastCompletedPublishAt.set(null);
	navigate = undefined;
}
