export type Visibility = "public" | "private";
export type ManagementState = "normal" | "archived" | "trash";
export type EditState = "clean" | "dirty" | "autosaving";
export type PublishState =
	| "unpublished"
	| "queued"
	| "submitted"
	| "deploying"
	| "verifying"
	| "pending_verify"
	| "partial_live"
	| "live"
	| "withdrawing"
	| "partial_withdrawn"
	| "withdrawn"
	| "failed";
export type PublishPlan = "immediate" | "scheduled";
export type SourceHealth = "synced" | "pending" | "failed" | "removed";
export type MediaUploadState = "local_only" | "uploading" | "uploaded" | "failed";
export type DeviceSyncState = "local_only" | "synced" | "needs_reupload";
export type DisplayTimeMode = "now" | "custom" | "first_photo" | "earliest_photo" | "scheduled";
export type EditorMode = "structured" | "markdown";
export type StudioNavSection = "compose" | "feed" | "drafts" | "topics" | "more";
export type StudioFeedFilter = "all" | "public" | "private" | "scheduled";
export type StudioMoreTab = "archived" | "trash" | "jobs";

export interface StudioMediaItem {
	id: string;
	mediaId?: string | null;
	requestId?: string;
	fileName: string;
	alt: string;
	size: number;
	digest: string;
	width: number;
	height: number;
	mime: string;
	previewUrl: string;
	thumbUrl?: string;
	fullUrl?: string;
	exifTime?: string;
	gpsStripped: boolean;
	selectedIndex: number;
	uploadState: MediaUploadState;
	uploadProgress: number;
	uploadError?: string;
	attemptId: number;
	animatedUnsupported?: boolean;
	isHistoricalLocal?: boolean;
	duplicateMatches?: { id: string; name: string; size: number; createdAt: string }[];
}

export interface BilibiliCardSnapshot {
	bvid: string;
	url: string;
	title: string;
	author: string;
	cover: string;
	duration: string;
	desc?: string;
	views?: string;
	danmaku?: string;
	fetchState: "idle" | "loading" | "ready" | "failed";
	fetchError?: string;
	manual?: boolean;
}

export interface StudioRevision {
	rev: number;
	savedAt: string;
	summary: string;
	content: string;
	mode: EditorMode;
	mediaCount: number;
	visibility: Visibility;
	snapshotTag?: "live_verified" | "pending_publish" | "autosave" | "manual";
}

export interface StudioVerifiedSnapshot {
	rev: number;
	slug: string;
	publicUrl: string;
	publishedAt: string;
	displayTime: string;
	content: string;
	markdown: string;
	topics: string[];
	location: string;
	pinned: boolean;
	media: StudioMediaItem[];
	bilibili?: BilibiliCardSnapshot | null;
}

export interface StudioSourceReceipt {
	source: "cloudflare" | "edgeone";
	label: string;
	state: SourceHealth;
	detail: string;
	checkedAt?: string;
	sha?: string;
}

export interface StudioPublishStep {
	label: string;
	state: "done" | "active" | "pending" | "failed";
	time?: string;
}

export interface StudioPublishJob {
	status?: import("../shared/publishing").Job["status"];
	id: string;
	dynamicId: string;
	title: string;
	kind: "publish" | "withdraw" | "schedule";
	state: PublishState;
	createdAt: string;
	updatedAt: string;
	scheduledFor?: string;
	rev: number;
	snapshot?: StudioDynamic;
	cancelled?: boolean;
	sha?: string;
	error?: string;
	sources: StudioSourceReceipt[];
	steps: StudioPublishStep[];
}

export interface StudioDynamic {
	id: string;
	slug: string;
	mode: EditorMode;
	isLegacyMixed: boolean;
	content: string;
	markdown: string;
	location: string;
	pinned: boolean;
	topics: string[];
	refs: string[];
	displayTime: string;
	displayTimeMode: DisplayTimeMode;
	scheduledAt?: string;
	createdAt: string;
	updatedAt: string;
	media: StudioMediaItem[];
	bilibili?: BilibiliCardSnapshot | null;
	visibility: Visibility;
	managementState: ManagementState;
	editState: EditState;
	publishState: PublishState;
	publishPlan: PublishPlan;
	deviceSync: DeviceSyncState;
	currentRev: number;
	pendingRev?: number;
	pendingRequestId?: string;
	verifiedSnapshot?: StudioVerifiedSnapshot | null;
	revisions: StudioRevision[];
	sourceReceipts: StudioSourceReceipt[];
	lastError?: string;
	commentCount: number;
	likeCount: number;
}

export interface StudioSortSnapshot {
	ids: string[];
	label: string;
}

export interface StudioComposerDraft {
	editingId: string | null;
	mode: EditorMode;
	isLegacyMixed: boolean;
	content: string;
	location: string;
	pinned: boolean;
	topics: string[];
	refs: string[];
	visibility: Visibility;
	displayTimeMode: DisplayTimeMode;
	customDisplayTime: string;
	scheduledAt: string;
	media: StudioMediaItem[];
	bilibili: BilibiliCardSnapshot | null;
	initialMediaOrder: string[];
	sortHistory: StudioSortSnapshot[];
	undoStack: string[];
	redoStack: string[];
	deviceSync: DeviceSyncState;
	lastSavedAt: string | null;
	autosaving: boolean;
	activeJobId: string | null;
	hasLiveVerifiedBase: boolean;
}

export interface StudioArticleDraftPreview {
	id: string;
	title: string;
	sourceIds: string[];
	markdown: string;
	createdAt: string;
	includesPrivate: boolean;
}

export interface StudioDuplicateGroup {
	digest: string;
	size: number;
	itemIds: string[];
	indices: number[];
}

export interface StudioMediaLeaveStatus {
	blocking: boolean;
	localOnlyCount: number;
	uploadingCount: number;
	failedCount: number;
	uploadedCount: number;
	statusLabel: string;
	detail: string;
}

export interface StudioValidationIssue {
	code: string;
	message: string;
	field?: string;
}

export interface StudioValidationResult {
	ok: boolean;
	blockers: StudioValidationIssue[];
	warnings: StudioValidationIssue[];
}
