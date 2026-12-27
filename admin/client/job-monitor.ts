import type { StudioDynamic, StudioPublishJob } from "./studio-types";

export function nextJobPoll(
	jobs: StudioPublishJob[],
	records: StudioDynamic[],
	now = Date.now(),
) {
	let delay = Number.POSITIVE_INFINITY;
	const known = new Set<string>();
	for (const job of jobs) {
		if (job.status) known.add(job.id);
		if (job.status === "running" || job.status === "queued") delay = 2500;
	}
	for (const item of records) {
		if (!item.pendingRequestId || known.has(item.pendingRequestId)) continue;
		if (item.publishState !== "queued" && item.publishState !== "withdrawing")
			continue;
		const due = item.scheduledAt ? Date.parse(item.scheduledAt) : now;
		if (Number.isFinite(due))
			delay = Math.min(delay, Math.max(2500, due - now + 500));
	}
	return delay;
}

export class JobMonitor {
	private timer?: ReturnType<typeof setTimeout>;
	private generation = 0;

	stop() {
		clearTimeout(this.timer);
		this.generation++;
	}

	schedule(delay: number, refresh: () => Promise<void>) {
		this.stop();
		if (!Number.isFinite(delay)) return;
		const token = this.generation;
		// Avoid 32-bit timer overflow for distant scheduled posts.
		this.timer = setTimeout(
			async () => {
				await refresh();
				if (token === this.generation) this.schedule(5000, refresh);
			},
			Math.min(delay, 2_147_483_647),
		);
	}
}

// A terminal job stops the normal polling loop. Failed detail reads must still
// get a bounded retry, without retrying publication or reloading every job.
export class JobDetails {
	private states = new Map<string, string>();
	private pending = new Map<
		string,
		{ timer?: ReturnType<typeof setTimeout> }
	>();

	stop() {
		for (const task of this.pending.values()) clearTimeout(task.timer);
		this.pending.clear();
		this.states.clear();
	}

	update(jobs: StudioPublishJob[], records: StudioDynamic[]) {
		const pending = new Map(
			records.map((record) => [record.pendingRequestId, record.publishState]),
		);
		const changed = new Set<string>();
		for (const job of jobs) {
			const previous = this.states.get(job.id);
			if (
				previous !== job.state &&
				(previous !== undefined ||
					(pending.has(job.id) && pending.get(job.id) !== job.state))
			) {
				changed.add(job.dynamicId);
			}
		}
		this.states = new Map(jobs.map((job) => [job.id, job.state]));
		return changed;
	}

	refresh(
		id: string,
		fetchDetail: (id: string) => Promise<StudioDynamic>,
		apply: (record: StudioDynamic) => void,
	) {
		clearTimeout(this.pending.get(id)?.timer);
		const task: { timer?: ReturnType<typeof setTimeout> } = {};
		this.pending.set(id, task);
		const run = async (remaining: number): Promise<void> => {
			let record: StudioDynamic;
			try {
				record = await fetchDetail(id);
			} catch {
				if (this.pending.get(id) !== task) return;
				if (remaining > 0) {
					task.timer = setTimeout(() => void run(remaining - 1), 5000);
				} else {
					this.pending.delete(id);
				}
				return;
			}
			if (this.pending.get(id) !== task) return;
			this.pending.delete(id);
			apply(record);
		};
		return run(2);
	}
}
