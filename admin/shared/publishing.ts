import type { Draft } from "./contracts.js";
import type { StudioPendingSnapshot, StudioSourceReceipt } from "./dynamic-studio.js";
import type { MediaPlan } from "./media.js";
export type PublishTarget = {
	id: string;
	label: string;
	branch: string;
	remote: string;
	deploy: boolean;
	pages: boolean;
	mode: "local-fixture" | "tencent";
	fingerprint: string;
};
export type JobEffects = {
	base?: string;
	commit?: string;
	built?: boolean;
	digest?: string;
	release?: string;
	previous?: string | null;
	pushed?: boolean;
	verifiedCommit?: string;
	installed?: boolean;
	buildMode?: string;
	distributionHash?: string;
	publicMediaStarted?: boolean;
	sharedVersion?: SharedPublicVersion;
	sourceReceipts?: StudioSourceReceipt[];
	cleanupTokens?: Record<string, string[]>;
};
export type SharedPublicVersion = {
	schema: 1;
	sourceRevision: string;
	releaseId: string;
	publicTreeSha256: string;
	buildProvenance: "github-actions";
	deploymentEligible: true;
	probe: { path: string; bytes: number; sha256: string };
};
export type StudioJobMeta = {
	requestId: string;
	ownerId: number;
	snapshot: StudioPendingSnapshot;
};
export type Job = {
	id: string;
	draftId: string | null;
	revision: number;
	snapshot: Draft;
	mediaPlan?: MediaPlan;
	target: PublishTarget;
	kind: "preview" | "publish" | "withdraw";
	studioMeta?: StudioJobMeta;
	status: "queued" | "running" | "failed" | "succeeded";
	stage: string;
	effects: JobEffects;
	error: string | null;
	attempt: number;
	createdAt: string;
	logs: { stage: string; message: string; created_at: string }[];
};
export type PostScheduleStatus =
	| "scheduled"
	| "enqueued"
	| "cancelled"
	| "failed";
export type PostSchedule = {
	id: string;
	draftId: string;
	revision: number;
	path: string;
	title: string;
	target: PublishTarget;
	scheduledAt: string;
	status: PostScheduleStatus;
	jobId: string | null;
	error: string | null;
	createdAt: string;
	updatedAt: string;
};
export type Release = { id: string; digest: string; current: boolean };
export type PublishingInfo = {
	targets: PublishTarget[];
	buildMode: string;
	available: boolean;
	reason: string | null;
};

// Lists never include the draft body, media plan or execution log.
export type StudioJobSummary = Pick<Job,
	"id" | "draftId" | "revision" | "kind" | "status" | "stage" | "error" | "createdAt"
> & {
	title: string;
	hasMedia: boolean;
	updatedAt: string;
	effects: Pick<JobEffects, "sourceReceipts" | "commit" | "pushed" | "verifiedCommit" | "sharedVersion">;
};
