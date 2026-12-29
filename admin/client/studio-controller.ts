import { isStudioMockMode } from "./studio-api";
import {
	createSimulatedBatchItems,
	createUploadSimulator,
	type StudioMediaFile,
} from "./studio-media";
import { createMockDynamics, createMockPublishJobs } from "./studio-mock";
import type {
	StudioDynamic,
	StudioMediaItem,
	StudioPublishJob,
} from "./studio-types";

export function createStudioRuntime(embedded: boolean) {
	const mockMode = !embedded && isStudioMockMode();
	const dynamics: StudioDynamic[] = mockMode ? createMockDynamics() : [];
	const jobs: StudioPublishJob[] = mockMode
		? createMockPublishJobs().map((job) => {
				const item = dynamics.find(
					(entry) => entry.id === job.dynamicId && entry.currentRev === job.rev,
				);
				return { ...job, snapshot: item ? structuredClone(item) : undefined };
			})
		: [];
	const failIds = new Set<string>();

	return {
		mockMode,
		records: { dynamics, jobs },
		createMockUploader(
			options: Pick<
				Parameters<typeof createUploadSimulator>[0],
				"onUpdate" | "onCompleteOrder"
			>,
		) {
			return createUploadSimulator({ concurrency: 4, failIds, ...options });
		},
		createDemoBatch(startIndex: number) {
			const batch = createSimulatedBatchItems(32, startIndex);
			if (batch[9]) failIds.add(batch[9].id);
			if (batch[14]) batch[14].animatedUnsupported = true;
			return batch;
		},
		enqueueAddedMedia(
			entries: StudioMediaFile[],
			online: boolean,
			mock: { enqueue: (items: StudioMediaItem[]) => void },
			live: { enqueueFiles: (entries: StudioMediaFile[]) => void },
		) {
			const count = entries.length;
			if (mockMode) {
				mock.enqueue(entries.map(({ item }) => item));
				return `已添加 ${count} 张图片，本地缩略图已就绪，后台乱序模拟上传中`;
			}
			if (online) {
				live.enqueueFiles(entries);
				return `已添加 ${count} 张图片，正在排队上传并异步转码双档 AVIF`;
			}
			return `当前离线：${count} 张图片已暂存本机，恢复联网后将自动续传`;
		},
		retryMedia(
			item: StudioMediaItem,
			mock: { retry: (item: StudioMediaItem) => void },
			live: { retry: (item: StudioMediaItem) => void },
		) {
			failIds.delete(item.id);
			(mockMode ? mock : live).retry(item);
		},
	};
}
