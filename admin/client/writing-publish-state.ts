import { writable } from "svelte/store";
import type { Job, PostSchedule } from "../shared/publishing";
import { running } from "./publication";
import { ApiFailure, message, request } from "./request";
import { upsertTask } from "./task-center";

type DraftJobStatus = {
	preview: Job | null;
	readyPreview: Job | null;
	publication: Job | null;
	pushedPublication: Job | null;
	activeSchedule: PostSchedule | null;
};

type WritingPublishStatus = {
	previewJob: Job | null;
	publicationJob: Job | null;
	latestPreviewJob: Job | null;
	activeSchedule: PostSchedule | null;
	hasPublishedJob: boolean;
	jobError: string;
};

const initialStatus: WritingPublishStatus = {
	previewJob: null,
	publicationJob: null,
	latestPreviewJob: null,
	activeSchedule: null,
	hasPublishedJob: false,
	jobError: "",
};

export function createWritingPublishState(draftId: () => string | undefined) {
	let state = initialStatus;
	const { subscribe, set } = writable(state);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let lookup: AbortController | undefined;

	function update(patch: Partial<WritingPublishStatus>) {
		state = { ...state, ...patch };
		set(state);
	}

	function stop() {
		clearTimeout(timer);
		lookup?.abort();
	}

	async function refresh() {
		const id = draftId();
		if (!id) return;
		stop();
		lookup = new AbortController();
		const { signal } = lookup;
		try {
			const result = await request<DraftJobStatus>(
				"/api/jobs/status?draftId=" + encodeURIComponent(id),
				undefined,
				signal,
			);
			if (signal.aborted) return;
			update({
				previewJob: result.preview,
				publicationJob: result.publication,
				latestPreviewJob: result.readyPreview,
				activeSchedule: result.activeSchedule,
				hasPublishedJob: result.pushedPublication?.kind === "publish",
				jobError: "",
			});
			if (result.preview) upsertTask(result.preview);
			if (result.publication) upsertTask(result.publication);
		} catch (cause) {
			if (signal.aborted) return;
			update({ jobError: message(cause) });
			if (cause instanceof ApiFailure && cause.code === "UNAUTHORIZED") return;
		}
		const { previewJob, publicationJob, activeSchedule, jobError } = state;
		const busy =
			(previewJob && running(previewJob)) ||
			(publicationJob && running(publicationJob));
		if (busy || activeSchedule || jobError)
			timer = setTimeout(() => void refresh(), busy ? 1600 : 5000);
	}

	return {
		status: { subscribe },
		refresh,
		stop,
		reset() {
			stop();
			update(initialStatus);
		},
		setSchedule(activeSchedule: PostSchedule | null) {
			update({ activeSchedule });
		},
		track(job: Job) {
			update({
				jobError: "",
				...(job.kind === "preview"
					? { previewJob: job }
					: { publicationJob: job }),
			});
			upsertTask(job);
		},
	};
}
