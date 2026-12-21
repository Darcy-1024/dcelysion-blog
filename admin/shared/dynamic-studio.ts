import { frontmatter, images } from "./editor.js";

export const visibilities = ["public", "private"] as const;
export const managementStates = ["normal", "archived", "trash"] as const;
export const editStates = ["clean", "dirty", "autosaving"] as const;
export const publishStates = [
	"unpublished",
	"queued",
	"submitted",
	"deploying",
	"verifying",
	"pending_verify",
	"partial_live",
	"live",
	"withdrawing",
	"partial_withdrawn",
	"withdrawn",
	"failed",
] as const;
export const publishPlans = ["immediate", "scheduled"] as const;
export const displayTimeModes = [
	"now",
	"custom",
	"first_photo",
	"earliest_photo",
	"scheduled",
] as const;
export const editorModes = ["structured", "markdown"] as const;
export type Visibility = (typeof visibilities)[number];
export type ManagementState = (typeof managementStates)[number];
export type EditState = (typeof editStates)[number];
export type PublishState = (typeof publishStates)[number];
export type PublishPlan = (typeof publishPlans)[number];
export type DisplayTimeMode = (typeof displayTimeModes)[number];
export type EditorMode = (typeof editorModes)[number];
export type SnapshotTag =
	| "live_verified"
	| "pending_publish"
	| "autosave"
	| "manual"
	| "restore";
export type MediaUploadState =
	| "local_only"
	| "uploading"
	| "uploaded"
	| "failed";
export type SourceHealth = "synced" | "pending" | "failed" | "removed";
export type DeviceSyncState = "local_only" | "synced" | "needs_reupload";

export interface StudioMediaSlot {
	slotId: string;
	mediaId: string | null;
	alt: string;
	url?: string;
	fileName?: string;
	size?: number;
	digest?: string;
	width?: number;
	height?: number;
	mime?: string;
	previewUrl?: string;
	fullUrl?: string;
	thumbUrl?: string;
	exifTime?: string;
	uploadState?: MediaUploadState;
	isHistoricalLocal?: boolean;
}

export interface BilibiliSnapshot {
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
	fetchedAt?: string;
}

export interface DynamicDocumentInput {
	mode: EditorMode;
	content: string;
	markdown?: string;
	displayTime: string;
	draft: boolean;
	location: string;
	pinned: boolean;
	topics: string[];
	refs: string[];
	media: StudioMediaSlot[];
	bilibili?: BilibiliSnapshot | null;
}

export interface StudioRecordSnapshot
	extends Omit<DynamicDocumentInput, "draft" | "markdown"> {
	markdown: string;
	rev: number;
	slug: string;
	visibility: Visibility;
	displayTimeMode: DisplayTimeMode;
	isLegacyMixed: boolean;
}

export interface StudioVerifiedSnapshot extends StudioRecordSnapshot {
	publicUrl?: string;
	publishedAt?: string;
}

export interface StudioPendingSnapshot extends StudioRecordSnapshot {
	requestId?: string;
	previousPublishState?: PublishState;
	withdraw?: boolean;
	archiveMediaIds?: string[];
}

export function studioMediaIds(snapshot: Pick<StudioRecordSnapshot, "media" | "markdown"> & {archiveMediaIds?: string[]}): string[] {
	const ids = snapshot.media.flatMap((slot) => slot.mediaId ? [slot.mediaId] : []);
	ids.push(...(snapshot.archiveMediaIds || []));
	for (const match of snapshot.markdown.matchAll(/(?:\/__managed-media\/|\/)([a-f0-9-]{36})\/(?:original|preview|hd|thumb)(?:\b|-[a-f0-9]{64}\.)/giu))
		ids.push(match[1].toLowerCase());
	return [...new Set(ids)];
}

export interface StudioRevision {
	rev: number;
	savedAt: string;
	summary: string;
	content: string;
	mode: EditorMode;
	mediaCount: number;
	visibility: Visibility;
	snapshotTag?: SnapshotTag;
	recordSnapshot: StudioRecordSnapshot;
}

export interface StudioSourceReceipt {
	source: "cloudflare" | "edgeone";
	label: string;
	state: SourceHealth;
	detail: string;
	checkedAt?: string;
	sha?: string;
}

export interface StudioDynamic extends Omit<StudioRecordSnapshot, "rev"> {
	id: string;
	currentRev: number;
	managementState: ManagementState;
	editState: EditState;
	publishState: PublishState;
	publishPlan: PublishPlan;
	scheduledAt?: string;
	pendingRev?: number;
	pendingSnapshot: StudioPendingSnapshot | null;
	verifiedRev?: number;
	verifiedSnapshot: StudioVerifiedSnapshot | null;
	sourceReceipts: StudioSourceReceipt[];
	lastError?: string;
	createdAt: string;
	updatedAt: string;
	deletedAt?: string;
	deviceSync: DeviceSyncState;
	revisions: StudioRevision[];
	commentCount: number;
	likeCount: number;
}

export interface StudioArticleDraftResult {
	id: string;
	title: string;
	sourceIds: string[];
	markdown: string;
	createdAt: string;
	includesPrivate: boolean;
	revision: number;
}

export type StudioCreateInput = Partial<Omit<DynamicDocumentInput, "draft">> & {
	requestId: string;
	path?: string;
	slug?: string;
	visibility?: Visibility;
	displayTimeMode?: DisplayTimeMode;
	summary?: string;
};
export type StudioSaveInput = Omit<
	StudioCreateInput,
	"path" | "slug" | "visibility"
> & {
	revision: number;
	autosave?: boolean;
};
export interface StudioPublishInput {
	requestId?: string;
	revision: number;
	publishPlan: PublishPlan;
	scheduledAt?: string;
}
export interface StudioArticleDraftInput {
	requestId: string;
	ids: string[];
	title?: string;
	path?: string;
	includePrivate?: boolean;
	confirmedPrivateIds?: string[];
}

export function mergeStudioTopics(topics: readonly string[]): string[] {
	const unique = new Map<string, string>();
	for (const raw of topics) {
		const topic = raw.trim().replace(/^#+/u, "");
		if (
			!/^[\p{L}\p{N}_-]+$/u.test(topic) ||
			!/\p{L}/u.test(topic) ||
			/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/iu.test(topic)
		)
			continue;
		const key = topic.normalize("NFC").toLowerCase();
		if (!unique.has(key)) unique.set(key, topic);
	}
	return [...unique.values()];
}

export function extractStudioTopics(text: string): string[] {
	const topics: string[] = [];
	let fence = "";
	for (const line of text.split(/\r?\n/u)) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
		if (fence) {
			if (
				marker &&
				marker[1][0] === fence[0] &&
				marker[1].length >= fence.length &&
				!marker[2].trim()
			)
				fence = "";
			continue;
		}
		if (marker) {
			fence = marker[1];
			continue;
		}
		if (/^(?: {4}|\t|\s*::[\w-]+\{)/u.test(line)) continue;
		const visible = line
			.replace(/(`+)(.*?)\1/gu, " ")
			.replace(
				/!\[[^\]]*\]\([^)]*\)|<[^>]*>|(?:https?:\/\/|www\.)[^\s<]+/giu,
				" ",
			);
		for (const match of visible.matchAll(
			/(?<![\\\p{L}\p{N}_#])#([\p{L}\p{N}_-]+)/gu,
		))
			topics.push(match[1]);
	}
	return mergeStudioTopics(topics);
}

export function isLegacyMixedDynamic(markdown: string): boolean {
	const original = markdown.slice(frontmatter(markdown)?.bodyStart ?? 0);
	const leaf = /^::bilibili\{(?:[a-z]+="[^"\r\n]*"[ \t]*)+\}[ \t]*\r?$/gmu;
	const cards = [...original.matchAll(leaf)];
	if (cards.length > 1) return true;
	if (cards.length === 1) {
		const card = cards[0];
		if (original.slice(0, card.index).includes("![")) return true;
		const remainder = original.slice(card.index + card[0].length);
		const tail = images(remainder);
		if (
			!tail.sortable ||
			tail.items
				.reduceRight(
					(text, image) => text.slice(0, image.start) + text.slice(image.end),
					remainder,
				)
				.trim()
		)
			return true;
	}
	const body = original.replace(leaf, "");
	if (
		/<(?:\/?[a-z][\w:-]*(?=[\s/>])|!--|\?)/iu.test(body) ||
		/(?:^|\s):{1,3}[\w-]+(?:\[|\{)|^ {0,3}:::[\w-]+|^\s*\[\/?grid\]/imu.test(
			body,
		)
	)
		return true;
	const references = images(body);
	if (!body.includes("![")) return false;
	if (!references.sortable || !references.items.length) return true;
	// Structured documents can only represent trailing whole-line images.
	let cursor = references.items[0].start;
	for (const image of references.items) {
		if (body.slice(cursor, image.start).trim()) return true;
		cursor = image.end;
	}
	return !!body.slice(cursor).trim();
}

export function studioMediaUrl(slot: StudioMediaSlot): string | undefined {
	return (
		slot.url ||
		(slot.mediaId
			? `/__managed-media/${slot.mediaId}/original`
			: slot.fullUrl || slot.previewUrl || slot.thumbUrl)
	);
}

function attribute(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("{", "&#123;")
		.replaceAll("}", "&#125;")
		.replace(/\r\n|\r|\n/gu, "&#10;");
}

export function serializeDynamicDocument(input: DynamicDocumentInput): string {
	if (input.mode === "markdown") return input.markdown ?? input.content;
	const topics = mergeStudioTopics(input.topics);
	const existingTopics = new Set(
		extractStudioTopics(input.content).map((t) =>
			t.normalize("NFC").toLowerCase(),
		),
	);
	const extraTopics = topics.filter(
		(t) => !existingTopics.has(t.normalize("NFC").toLowerCase()),
	);
	const header = [
		"---",
		`published: ${input.displayTime}`,
		`draft: ${input.draft}`,
		`pinned: ${input.pinned}`,
		`location: ${JSON.stringify(input.location)}`,
		`topics: ${JSON.stringify(input.topics)}`,
		`refs: ${JSON.stringify(input.refs)}`,
		"---",
	].join("\n");
	const blocks = input.content ? [input.content] : [];
	if (extraTopics.length)
		blocks.push(extraTopics.map((t) => `#${t}`).join(" "));
	if (input.bilibili?.title) {
		const { bvid, title, author, cover, duration, desc, views, danmaku } =
			input.bilibili;
		const attributes = Object.entries({
			bvid,
			title,
			author,
			cover,
			duration,
			desc,
			views,
			danmaku,
		})
			.filter((entry): entry is [string, string] => !!entry[1])
			.map(([key, value]) => `${key}="${attribute(value)}"`);
		blocks.push(`::bilibili{${attributes.join(" ")}}`);
	}
	for (const slot of input.media) {
		const url = studioMediaUrl(slot);
		if (!url) continue;
		const alt = slot.alt
			.replace(/([\\\[\]])/gu, "\\$1")
			.replace(/\r\n|\r|\n/gu, " ");
		blocks.push(
			`![${alt}](${url.replace(/[\s()<>]/gu, (char) => encodeURIComponent(char).replace("(", "%28").replace(")", "%29"))})`,
		);
	}
	return `${header}\n\n${blocks.join("\n\n")}\n`;
}
