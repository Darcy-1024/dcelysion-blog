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
