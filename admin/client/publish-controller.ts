import { fetchPublishReceipt, queueStudioPublishSnapshot } from "./studio-api";
import type { PublishPlan } from "./studio-types";

export interface PublishIntent {
	id: string;
	requestId: string;
	revision: number;
	plan: PublishPlan;
	scheduledAt?: string;
	changed: boolean;
}

// Recovery is always read-only. Only an explicit submit may send a snapshot.
export function lookupPublication(id: string, requestId: string) {
	return fetchPublishReceipt(id, requestId);
}

export function submitPublication(intent: PublishIntent) {
	return queueStudioPublishSnapshot(
		intent.id,
		intent.revision,
		intent.plan,
		intent.scheduledAt,
		intent.requestId,
	);
}
