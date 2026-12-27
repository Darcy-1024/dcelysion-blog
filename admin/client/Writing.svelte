<script lang="ts">
import { onMount, tick } from "svelte";
import type { Conflict, DraftDetail } from "../shared/contracts";
import { inspect, frontmatter, insertImage, patchField } from "../shared/editor";
import type { Media } from "../shared/media";
import { mediaMarker } from "../shared/media";
import type { Job, PostSchedule } from "../shared/publishing";
import { EditorSession } from "./editor-session";
import {
	canUseBodyView, changePart, chunks, clampCaretToParts, insertSnippet, offset,
	resolveEditorView, shiftAnchor, suggestedName,
} from "./compose";
import type { EditorView, WritingLayout } from "./compose";
import { ApiFailure, request, remove, decode, privateImage, message } from "./request";
import { apiMessage } from "./i18n";
import { jobStatus, running } from "./publication";
import { pushSnackbar, upsertTask, snackbars, dismissSnackbar } from "./task-center";
import Icon from "./Icon.svelte";
import ThemeButton from "./ThemeButton.svelte";
import ArticleSettings from "./ArticleSettings.svelte";
import ArticlePicker from "./ArticlePicker.svelte";
import PublishPanel from "./PublishPanel.svelte";
import SyntaxDrawer from "./SyntaxDrawer.svelte";
import type { SyntaxSnippet } from "./syntax-snippets";
import LivePreview from "./LivePreview.svelte";
import { findBlockIndexForOffset, type LivePreviewResult } from "./live-preview.js";
export let go: (target: string) => void;
export let params: URLSearchParams;
export let onaddress: (value: string) => void;
export let dark: boolean;
export let toggle: () => void;
const rawFrom = params.get("from") || "home";
const from = rawFrom === "posts" || rawFrom.startsWith("posts?") ? rawFrom : "home";
const live = params.get("live") === "1";
const initialPath = params.get("path"),
	initialId = params.get("draft");
const id = crypto.randomUUID();
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(
	new Date(),
);
const empty = '---\ntitle: ""\npublished: ' + today + "\ndraft: false\n---\n\n";
let source = empty,
	custom = "",
	error = "",
	loadError = "",
	jobError = "";
let loading = !!(initialId || initialPath),
	saving = false,
	active = true,
	settings = false,
	blocked = false,
	composing = false,
	syntaxOpen = false,
	comparing = false,
	deleting = false,
	deleted = false;
let deleteError = "";
let deleteDialog: HTMLDialogElement;
let layout: WritingLayout = "focus";
let editorView: EditorView = "blocks";
let focusPreferredView: "blocks" | "body" = "blocks";
let splitPane: "edit" | "preview" = "edit";
let narrow = false;
let editorScroll = 0;
let continuousScroll = 0;
let segmentedScroll = 0;
let titleScroll = 0;
let titleFocused = false;
let instantScroll = 0;
let syncScroll = true;
let syncLock: "editor" | "preview" | undefined;
let syncTimer: ReturnType<typeof setTimeout> | undefined;
let syncFrame = 0;
let pendingSync: "caret" | "editor" | "preview" | undefined;
let panelRestores = 0;
let previewResult: LivePreviewResult | undefined;
let previewSource: string | undefined;
let previewRefreshKey = 0;
let measure: { node: HTMLDivElement; text: Text; range: Range; styleKey: string } | undefined;
let releaseUpload: (() => void) | undefined;
let session: EditorSession | null = null,
	detail: DraftDetail | null = null;
let pending: { requestId: string; kind: string; source: string; path: string } | null = null;
let copyRequest: { requestId: string; copyFrom: string; source: string } | null = null;
let panel: Job["kind"] | null = null,
	picker: "cover" | "body" | null = null,
	job: Job | null = null;
let latestPreviewJob: Job | null = null;
let activeSchedule: PostSchedule | null = null;
let hasPublishedJob = false;
let cancellingSchedule = false;
let previewLookup: AbortController | undefined;
let retryPreviewLookup = false;
let dismissedJobId: string | undefined;
let previewMenuOpen = false, viewMenuOpen = false;
let previewMenuWrap: HTMLDivElement, viewMenuWrap: HTMLDivElement;
let previewButton: HTMLButtonElement, viewButton: HTMLButtonElement;
let wordCount = 0;
let countTimer: ReturnType<typeof setTimeout> | undefined;
let title: HTMLTextAreaElement, manuscript: HTMLDivElement;
let instantContent: HTMLDivElement | undefined;
let syntaxButton: HTMLButtonElement;
let timer: ReturnType<typeof setTimeout>, poll: ReturnType<typeof setTimeout>;
let caret = -1,
	end = -1;
type Upload = {
	file: File;
	id: string;
	at: number;
	cover: boolean;
	error: string;
	busy: boolean;
};
let queue: Upload[] = [];
const tools = [
	["heading", "heading-2", "二级标题"],
	["bold", "bold", "加粗", "加粗 (Ctrl/Cmd+B)"],
	["italic", "italic", "斜体", "斜体 (Ctrl/Cmd+I)"],
	["quote", "blockquote", "引用"],
	["link", "link", "链接", "链接 (Ctrl/Cmd+K)"],
	["image", "pic", "插图"],
];
const layouts = [
	["focus", "编辑"],
	["split", "对照"],
	["preview", "预览"],
] as const;
const views = [
	["blocks", "分段"],
	["body", "连续"],
	["source", "源码"],
] as const;
$: meta = inspect(source, "posts");
$: fm = frontmatter(source);
$: bodyStart = fm?.bodyStart ?? 0;
$: bodyAvailable = !!fm && meta.editable.includes("title");
$: parts = chunks(source, editorView);
$: syncEnabled = layout === "split" && !narrow && syncScroll;
$: if (syncEnabled && !composing) queueSync("caret", caret, source);
$: if (!syncEnabled) clearSync();
$: if (layout !== "split") {
	previewResult = undefined;
	previewSource = undefined;
}
$: path =
	detail?.draft.path ||
	pending?.path ||
	custom ||
	suggestedName(String(meta.values.title || ""), id);
$: dirty = source !== (detail?.draft.source ?? empty) || !!pending || !!session?.pending;
$: conflict = session?.conflict;
$: synced = !!latestPreviewJob && !dirty && latestPreviewJob.revision === detail?.draft.revision;
$: previewBusy = job?.kind === "preview" && running(job);
$: previewFailed = job?.kind === "preview" && job.status === "failed";
$: previewStatus = previewBusy ? "生成中…" : previewFailed ? "预览失败" : synced ? "已同步" : latestPreviewJob ? "预览待更新" : "未预览";
$: taskDisabled = saving || composing || !!conflict || (!!job && running(job)) || !!panel;
$: time = detail
	? new Date(detail.draft.updatedAt).toLocaleTimeString("zh-CN", {
			hour: "2-digit",
			minute: "2-digit",
		})
	: "";
$: state = conflict
	? "保存已暂停"
	: saving
		? "正在保存…"
		: error && dirty
			? "未保存"
			: dirty
				? "等待保存"
				: detail
					? "已保存 " + time
					: "私有草稿";
function address(value: DraftDetail) {
	const q = new URLSearchParams({
		draft: value.draft.id,
		from,
		...(live ? { live: "1" } : {}),
	});
	history.replaceState(null, "", "#write?" + q);
	onaddress(location.hash);
}
function attach(value: DraftDetail, replace = false) {
	session?.dispose();
	clearTimeout(poll);
	job = latestPreviewJob = null;
	activeSchedule = null;
	hasPublishedJob = false;
	jobError = "";
	dismissedJobId = undefined;
	retryPreviewLookup = false;
	detail = value;
	if (replace) {
		source = value.draft.source;
		updateWordCount();
		editorView = /\.mdx$/i.test(value.draft.path) || !canUseBodyView(source) ? "source" : "blocks";
	}
	session = new EditorSession(
		value,
		async (input) => {
			try {
				return {
					ok: true,
					data: await request<DraftDetail>("/api/drafts/" + value.draft.id + "/save", input),
				};
			} catch (cause) {
				if (!(cause instanceof ApiFailure)) throw cause;
				return {
					ok: false,
					error: {
						code: cause.code,
						details:
							"REVISION_CONFLICT" === cause.code || "SOURCE_CONFLICT" === cause.code
								? (cause.details as Conflict)
								: undefined,
					},
				};
			}
		},
		() => {
			session = session;
		},
	);
	session.edit(source);
	address(value);
	void restorePreview(value.draft.id);
}
function keepPreview(next: Job) {
	if (
		next.kind === "preview" &&
		next.status === "succeeded" &&
		(!latestPreviewJob || next.createdAt >= latestPreviewJob.createdAt)
	)
		latestPreviewJob = next;
}
async function restorePreview(draftId: string) {
	previewLookup?.abort();
	const { signal } = (previewLookup = new AbortController());
	retryPreviewLookup = false;
	try {
		const [tasks, schedules] = await Promise.all([
			request<Job[]>("/api/jobs", undefined, signal),
			request<PostSchedule[]>("/api/schedules?draftId=" + encodeURIComponent(draftId), undefined, signal).catch(() => [] as PostSchedule[]),
		]);
		if (!active || signal.aborted || detail?.draft.id !== draftId) return;
		activeSchedule = schedules.find((item) => item.status === "scheduled") ?? null;
		const pubTasks = tasks.filter(
			(task) => task.draftId === draftId && (task.kind === "publish" || task.kind === "withdraw") && task.effects.pushed,
		).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		hasPublishedJob = pubTasks[0]?.kind === "publish";
		const previews = tasks
			.filter((task) => task.draftId === draftId && task.kind === "preview")
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		const ready = previews.find((task) => task.status === "succeeded");
		if (ready) {
			keepPreview(ready);
			upsertTask(ready);
		}
		const current = previews.find(running) ?? (previews[0]?.status === "failed" ? previews[0] : undefined);
		if (current) {
			if (!job && !panel) trackJob(current);
			else upsertTask(current);
		}
	} catch (cause) {
		if (active && !signal.aborted && cause instanceof ApiFailure && cause.code === "UNAUTHORIZED")
			retryPreviewLookup = true;
	}
}
async function load() {
	loadError = "";
	loading = true;
	try {
		if (initialId || initialPath) {
			const value = initialId
				? await request<DraftDetail>("/api/drafts/" + encodeURIComponent(initialId))
				: await request<DraftDetail>("/api/drafts", {
						kind: "posts",
						path: initialPath,
						fromSource: true,
						requestId: id,
					});
			if (!active) return;
			if (value.draft.kind !== "posts") throw new ApiFailure("INPUT");
			attach(value, true);
		}
	} catch (cause) {
		if (active) loadError = message(cause);
	} finally {
		if (active) {
			loading = false;
			await tick();
			if (active && !initialId && !initialPath) title?.focus();
		}
	}
}
function computeWordCount(text: string) {
	return text.replace(/!\[[^\]]*\]\([^)]*\)|\s/g, "").length;
}
function updateWordCount() {
	clearTimeout(countTimer);
	if (!composing) wordCount = computeWordCount(source.slice(frontmatter(source)?.bodyStart ?? 0));
}
function scheduleWordCount() {
	clearTimeout(countTimer);
	if (!composing) countTimer = setTimeout(updateWordCount, 280);
}
function schedule() {
	clearTimeout(timer);
	if (active && !saving && !composing && !session?.conflict && !(settings && !detail))
		timer = setTimeout(() => void save(), 1100);
}
function edit(next: string) {
	if (composing || source === next) return;
	for (const file of queue) file.at = shiftAnchor(source, next, file.at);
	if (caret >= 0) {
		caret = shiftAnchor(source, next, caret);
		end = shiftAnchor(source, next, end);
	}
	source = next;
	scheduleWordCount();
	session?.edit(next);
	error = "";
	panel = null;
	schedule();
}
async function save() {
	clearTimeout(timer);
	if (saving || composing || session?.conflict || !active) return false;
	if (!dirty) return !!detail;
	saving = true;
	error = "";
	try {
		if (!session) {
			pending ??= {
				requestId: id,
				source,
				path: custom && !/\.mdx?$/.test(custom) ? custom + ".md" : path,
				kind: "posts",
			};
			const result = await request<DraftDetail>("/api/drafts", pending);
			if (!active) return false;
			pending = null;
			attach(result);
		}
		const current = session as EditorSession | null;
		if (!current || composing) return false;
		if (current.dirty) await current.save();
		if (!active) return false;
		detail = current.detail;
		if (current.error) {
			error = apiMessage({ code: current.error });
			return false;
		}
		return source === current.savedSource;
	} catch (cause) {
		if (!active) return false;
		if (cause instanceof ApiFailure && ["PATH", "PATH_COLLISION", "INPUT"].includes(cause.code))
			pending = null;
		error = message(cause);
		return false;
	} finally {
		if (active) {
			saving = false;
			if (!error && source !== detail?.draft.source && source !== empty) schedule();
		}
	}
}
export function afterLogin() {
	if (latestPreviewJob) previewRefreshKey++;
	if (loadError) void load();
	else if (dirty) void save();
	if (retryPreviewLookup && detail) void restorePreview(detail.draft.id);
	if (jobError && job) void follow(job.id);
}
function checkPreviewSession() {
	// The opaque iframe cannot report its HTTP status to the workspace.
	void request("/api/me").catch(() => {});
}
export function canLeave() {
	if (deleted) return true;
	return (
		!(dirty || saving || queue.length) ||
		confirm("还有未保存的输入或图片，确定离开并放弃这些更改？")
	);
}
async function deleteDraft() {
	if (!detail || deleting) return;
	const draftId = detail.draft.id;
	deleting = true;
	deleteError = "";
	try {
		clearTimeout(timer);
		await remove<{ id: string; deleted: true }>(
			"/api/drafts/" + encodeURIComponent(draftId),
		);
		if (!active || detail?.draft.id !== draftId) return;
		session?.dispose();
		deleted = true;
		deleteDialog?.close();
		go(from);
	} catch (cause) {
		if (active) deleteError = message(cause);
	} finally {
		if (active) deleting = false;
	}
}
async function copy() {
	if (!detail || saving || composing) return;
	saving = true;
	try {
		copyRequest ??= { requestId: crypto.randomUUID(), copyFrom: detail.draft.id, source };
		const value = await request<DraftDetail>("/api/drafts", copyRequest);
		if (active) {
			attach(value);
			copyRequest = null;
			error = "";
			comparing = false;
		}
	} catch (cause) {
		if (active) error = message(cause);
	} finally {
		if (active) {
			saving = false;
			if (source !== detail?.draft.source && !error) schedule();
		}
	}
}
function remember(el: HTMLTextAreaElement, part: (typeof parts)[number]) {
	if (composing) return;
	titleFocused = false;
	caret = part.start + offset(part.text, el.selectionStart);
	end = part.start + offset(part.text, el.selectionEnd);
}
function selection() {
	const position = caret < 0 ? bodyStart : caret;
	return clampCaretToParts(parts, position, caret < 0 ? position : end);
}
async function focusAt(position: number, until = position, reveal = true) {
	await tick();
	if (composing || layout === "preview" || (layout === "split" && narrow && splitPane === "preview")) return;
	const range = clampCaretToParts(parts, position, until);
	if (!range) return;
	const el = manuscript?.querySelector<HTMLTextAreaElement>('[data-part="' + range.partIndex + '"]');
	if (!el) return;
	const part = parts[range.partIndex];
	const index = (n: number) => source.slice(part.start, n).replace(/\r\n?/g, "\n").length;
	el.focus({ preventScroll: !reveal });
	el.setSelectionRange(index(range.start), index(range.end));
	remember(el, part);
	if (reveal && layout === "split") {
		const measured = measureTextarea(el);
		if (!measured) return;
		const top = measured.top(el.selectionStart);
		const bottom = top + measured.lineHeight;
		if (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight)
			el.scrollTop = top - el.clientHeight * 0.28;
		if (!syncEnabled) releaseMeasure();
	}
}
function setView(requested: EditorView) {
	if (composing) return;
	const range = selection();
	editorView = resolveEditorView(source, requested);
	if (layout === "focus" && editorView !== "source") focusPreferredView = editorView;
	if (range) void focusAt(range.start, range.end);
}
function setLayout(next: WritingLayout) {
	if (composing || next === layout) return;
	const range = selection();
	rememberPanelPosition();
	if (next === "split" && editorView === "blocks")
		editorView = resolveEditorView(source, "body");
	if (next === "focus" && editorView === "body")
		editorView = resolveEditorView(source, focusPreferredView);
	if (next === "preview") syntaxOpen = false;
	viewMenuOpen = previewMenuOpen = false;
	layout = next;
	if (next !== "preview") void restorePanelPosition(range);
}
function setPane(next: typeof splitPane) {
	if (composing || next === splitPane) return;
	rememberPanelPosition();
	splitPane = next;
	if (next === "preview") syntaxOpen = false;
	void restorePanelPosition(selection(), titleFocused);
}
function continuousEditor() {
	return manuscript?.querySelector<HTMLTextAreaElement>('textarea[data-part="0"]');
}
function rememberPanelPosition() {
	if (title?.clientWidth) titleScroll = title.scrollTop;
	if (layout === "focus") editorScroll = manuscript.scrollTop;
	if (layout === "split") {
		if (!narrow || splitPane === "edit") {
			if (editorView === "blocks") segmentedScroll = manuscript.scrollTop;
			else continuousScroll = continuousEditor()?.scrollTop ?? 0;
		}
		if (instantContent && (!narrow || splitPane === "preview")) instantScroll = instantContent.scrollTop;
	}
}
async function restorePanelPosition(range: ReturnType<typeof selection>, restoreTitle = false) {
	panelRestores++;
	clearSync();
	try {
		await tick();
		if (composing || layout === "preview") return;
		if (layout !== "split" || !narrow || splitPane === "edit") {
			if (restoreTitle && title) title.focus({ preventScroll: true });
			else if (range && caret >= 0) await focusAt(range.start, range.end, false);
			if (title) title.scrollTop = titleScroll;
			const editor = continuousEditor();
			if (layout === "split" && editorView === "blocks") manuscript.scrollTop = segmentedScroll;
			else if (layout === "split" && editor) editor.scrollTop = continuousScroll;
			else manuscript.scrollTop = editorScroll;
		}
		if (layout === "split" && instantContent && (!narrow || splitPane === "preview"))
			instantContent.scrollTop = instantScroll;
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	} finally {
		panelRestores--;
		queueSync("caret");
	}
}

function releaseMeasure() {
	measure?.node.remove();
	measure = undefined;
}
function clearSync() {
	clearTimeout(syncTimer);
	syncLock = undefined;
	cancelAnimationFrame(syncFrame);
	syncFrame = 0;
	pendingSync = undefined;
	releaseMeasure();
}
function lockSync(owner: typeof syncLock) {
	syncLock = owner;
	clearTimeout(syncTimer);
	syncTimer = setTimeout(() => { syncLock = undefined; }, 150);
}
const mirrorProperties = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-kerning",
	"font-variant", "font-feature-settings", "font-variation-settings", "line-height", "letter-spacing", "word-spacing",
	"white-space", "overflow-wrap", "word-break", "tab-size", "text-indent", "text-transform", "direction",
	"padding-top", "padding-right", "padding-bottom", "padding-left"];
function measureTextarea(el: HTMLTextAreaElement) {
	const width = el.clientWidth;
	if (!width) return;
	if (!measure) {
		const node = document.createElement("div");
		node.className = "writing-text-measure";
		node.setAttribute("aria-hidden", "true");
		const text = document.createTextNode("");
		node.append(text);
		document.body.append(node);
		measure = { node, text, range: document.createRange(), styleKey: "" };
	}
	const { node, text, range } = measure;
	const css = getComputedStyle(el);
	const values = mirrorProperties.map((prop) => css.getPropertyValue(prop));
	const styleKey = [width, ...values].join("|");
	if (measure.styleKey !== styleKey) {
		measure.styleKey = styleKey;
		node.style.width = `${width}px`;
		for (const [i, prop] of mirrorProperties.entries()) node.style.setProperty(prop, values[i]);
	}
	// The sentinel keeps the empty last line measurable after a final newline.
	const value = el.value + "\u200b";
	const length = value.length - 1;
	if (text.data !== value) text.data = value;
	function rectAt(index: number) {
		range.setStart(text, index);
		range.collapse(true);
		return range.getBoundingClientRect();
	}
	const origin = rectAt(0).top - (parseFloat(css.paddingTop) || 0);
	const lineHeight = parseFloat(css.lineHeight) || 24;
	const top = (index: number) => rectAt(Math.max(0, Math.min(index, length))).top - origin;
	const indexAt = (y: number) => {
		let low = 0;
		let high = length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (top(mid) < y - lineHeight / 2) low = mid + 1;
			else high = mid;
		}
		return low;
	};
	return { top, indexAt, lineHeight };
}
function queueSync(origin: "caret" | "editor" | "preview", _caret = caret, _source = source) {
	if (!active || !syncEnabled || composing || panelRestores) return;
	if (origin === "preview" ? syncLock === "editor" : syncLock === "preview") return;
	if (origin === "caret" || pendingSync !== "caret") pendingSync = origin;
	if (!syncFrame) syncFrame = requestAnimationFrame(syncPanels);
}
function syncPanels() {
	syncFrame = 0;
	const origin = pendingSync;
	pendingSync = undefined;
	const editor = continuousEditor();
	const preview = instantContent;
	const blocks = previewResult?.blocks;
	if (!origin || !syncEnabled || composing || !editor || !preview || !blocks?.length || previewSource !== source || panelRestores) return;
	if (origin === "preview" ? syncLock === "editor" : syncLock === "preview") return;
	const part = parts[0];
	const measured = origin === "caret" ? undefined : measureTextarea(editor);
	if (origin !== "caret" && !measured) return;
	const viewport = preview.getBoundingClientRect();
	if (origin === "preview") {
		const elements = preview.querySelectorAll<HTMLElement>("[data-block-index]");
		let low = 0;
		let high = elements.length - 1;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (elements[mid].getBoundingClientRect().bottom <= viewport.top) low = mid + 1;
			else high = mid;
		}
		const element = elements[low];
		if (!element) return;
		const bounds = element.getBoundingClientRect();
		const ratio = Math.min(1, Math.max(0, (viewport.top - bounds.top) / Math.max(1, bounds.height)));
		const start = Number(element.dataset.start);
		const end = Number(element.dataset.end);
		const position = start + Math.round(ratio * (end - start));
		const normalized = source.slice(part.start, position).replace(/\r\n?/g, "\n").length;
		lockSync("preview");
		if (measured) editor.scrollTop = measured.top(normalized);
		return;
	}
	const position = measured ? part.start + offset(part.text, measured.indexAt(editor.scrollTop)) : caret;
	if (position < 0) return;
	const index = findBlockIndexForOffset(blocks, position);
	const block = blocks[index];
	const element = preview.querySelector<HTMLElement>(`[data-block-index="${index}"]`);
	if (!block || !element) return;
	const bounds = element.getBoundingClientRect();
	const ratio = Math.min(1, Math.max(0, (position - block.start) / Math.max(1, block.end - block.start)));
	const anchor = origin === "caret" ? preview.clientHeight * 0.28 : 0;
	const target = preview.scrollTop + bounds.top - viewport.top + bounds.height * ratio - anchor;
	lockSync("editor");
	preview.scrollTop = target;
}
function previewRendered(result: LivePreviewResult, renderedSource: string) {
	previewResult = result;
	previewSource = renderedSource;
	queueSync("caret");
}
function jumpToBlock(start: number) {
	if (previewSource === source) void focusAt(start);
}
function closeSyntax() {
	if (composing) return;
	const returnFocus = document.getElementById("syntax-drawer")?.contains(document.activeElement);
	syntaxOpen = false;
	if (returnFocus) syntaxButton?.focus({ preventScroll: true });
}
async function toggleSyntax(event: MouseEvent) {
	if (composing) return;
	if (syntaxOpen) closeSyntax();
	else {
		syntaxOpen = true;
		if (event.detail === 0) {
			await tick();
			document.querySelector<HTMLInputElement>("#syntax-drawer input")?.focus();
		}
	}
}
function addSnippet(item: SyntaxSnippet) {
	const range = selection();
	if (composing || !range) return;
	const result = insertSnippet(source, item.snippet, range.start, range.end, {
		block: item.block,
		cursorOffset: item.cursorOffset,
		bodyStart,
	});
	edit(result.source);
	if (narrow) syntaxOpen = false;
	void focusAt(result.caret);
}
function beginComposition() {
	composing = true;
	clearTimeout(timer);
	clearTimeout(countTimer);
}
function inComposition(event: Event) {
	return composing || (event instanceof InputEvent && event.isComposing);
}
function finishComposition(commit: () => void) {
	// Some browsers dispatch the final input immediately after compositionend.
	queueMicrotask(() => {
		if (!active) return;
		composing = false;
		commit();
		updateWordCount();
		updateNarrow();
		releaseUpload?.();
		releaseUpload = undefined;
		if (dirty) schedule();
	});
}
function writePart(el: HTMLTextAreaElement, part: (typeof parts)[number], index: number) {
	const next = changePart(source, part, el.value);
	const text = next.slice(part.start, part.end + next.length - source.length);
	const position = part.start + offset(text, el.selectionStart);
	const until = part.start + offset(text, el.selectionEnd);
	edit(next);
	caret = position;
	end = until;
	void tick().then(() => {
		if (source !== next || composing || !active) return;
		const range = clampCaretToParts(parts, position, until);
		if (range && (range.partIndex !== index || range.start !== position) &&
			(document.activeElement === el || !el.isConnected && document.activeElement === document.body))
			void focusAt(position, until);
	});
}
function format(action: string) {
	if (composing) return;
	if (action === "image") {
		picker = "body";
		return;
	}
	const range = selection();
	if (!range) return;
	const { start: at, end: stop } = range;
	const selected = source.slice(at, stop);
	const [left, right] = (
		{
			heading: ["## ", ""],
			bold: ["**", "**"],
			italic: ["*", "*"],
			quote: ["> ", ""],
			link: ["[", "](https://)"],
		} as Record<string, string[]>
	)[action];
	edit(source.slice(0, at) + left + selected + right + source.slice(stop));
	void focusAt(at + left.length, at + left.length + selected.length);
}
function closeMenus(returnFocus = false) {
	const focused = document.activeElement;
	if (returnFocus && previewMenuOpen && previewMenuWrap?.contains(focused))
		previewButton?.focus({ preventScroll: true });
	if (returnFocus && viewMenuOpen && viewMenuWrap?.contains(focused))
		viewButton?.focus({ preventScroll: true });
	previewMenuOpen = viewMenuOpen = false;
}
async function toggleMenu(menu: "preview" | "view", event: MouseEvent) {
	const open = menu === "preview" ? previewMenuOpen : viewMenuOpen;
	closeMenus();
	if (open) return;
	if (menu === "preview") previewMenuOpen = true;
	else viewMenuOpen = true;
	if (event.detail === 0) {
		await tick();
		if (active) (menu === "preview" ? previewMenuWrap : viewMenuWrap)
			?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus();
	}
}
function menuOutside(event: PointerEvent) {
	if (event.target instanceof Node &&
		!previewMenuWrap?.contains(event.target) && !viewMenuWrap?.contains(event.target))
		closeMenus();
}
function menuKeys(event: KeyboardEvent) {
	if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
	const menu = event.currentTarget as HTMLElement;
	const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'));
	if (!items.length) return;
	event.preventDefault();
	const index = items.indexOf(document.activeElement as HTMLButtonElement);
	const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
		(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
	items[next]?.focus();
}
async function handleKeydown(event: KeyboardEvent) {
	if (event.key === "Escape") {
		if (!document.querySelector("dialog[open]") && (previewMenuOpen || viewMenuOpen)) {
			event.preventDefault();
			closeMenus(true);
		}
		return;
	}
	if (!active || composing || event.isComposing || event.altKey || event.shiftKey ||
		document.querySelector("dialog[open]") || !(event.ctrlKey || event.metaKey)) return;
	const key = event.key.toLowerCase();
	if (key === "s") {
		event.preventDefault();
		if (saving) return;
		if (conflict) {
			pushSnackbar({ tone: "error", text: "版本冲突，保存已暂停" });
			return;
		}
		if (!dirty && detail) {
			pushSnackbar({ tone: "info", text: "已是最新草稿" });
			return;
		}
		const ok = await save();
		if (active) {
			if (ok) pushSnackbar({ tone: "success", text: "已保存草稿" });
			else if (error) pushSnackbar({ tone: "error", text: error });
		}
		return;
	}
	const action = key === "b" ? "bold" : key === "i" ? "italic" : key === "k" ? "link" : undefined;
	const el = document.activeElement;
	if (!action || !(el instanceof HTMLTextAreaElement) || !manuscript?.contains(el) || el.dataset.part === undefined) return;
	const part = parts[Number(el.dataset.part)];
	if (!part) return;
	event.preventDefault();
	event.stopPropagation();
	remember(el, part);
	format(action);
}
function choose(url: string, cover: boolean, at = caret < 0 ? bodyStart : caret) {
	if (composing) return;
	if (cover) edit(patchField(source, "posts", "image", url));
	else {
		const old = source.length;
		edit(insertImage(source, url, "", at));
		void focusAt(at + source.length - old);
	}
	picker = null;
}
function files(list: File[], cover = false) {
	picker = null;
	const at = caret < 0 ? bodyStart : caret;
	queue = [
		...queue,
		...list.map((file) => ({
			file,
			id: crypto.randomUUID(),
			at,
			cover,
			error: "",
			busy: false,
		})),
	];
	void upload();
}
let uploading = false;
async function upload() {
	if (uploading) return;
	uploading = true;
	try {
		for (;;) {
			const item = queue.find((v) => !v.busy && !v.error);
			if (!item || !active) return;
			item.busy = true;
			queue = queue;
			try {
				const response = await fetch("/api/library/upload", {
					method: "POST",
					headers: {
						"content-type": "application/octet-stream",
						"x-media-purpose": "article",
						"x-media-request": item.id,
						"x-media-name": encodeURIComponent(item.file.name),
					},
					body: item.file,
				});
				const media = await decode<Media>(response);
				while (active && composing) await new Promise<void>((resolve) => { releaseUpload = resolve; });
				if (!active) return;
				if (media.kind !== "image") throw new ApiFailure("MEDIA_TYPE");
				const at = item.at,
					old = source.length;
				if (item.cover) edit(patchField(source, "posts", "image", mediaMarker(media.id)));
				else {
					edit(insertImage(source, mediaMarker(media.id), "", at));
					const delta = source.length - old;
					for (const next of queue.slice(queue.indexOf(item) + 1))
						if (next.at === at) next.at += delta;
					if (caret === at) caret = end = at + delta;
				}
				queue = queue.filter((v) => v !== item);
			} catch (cause) {
				item.error = message(cause);
				item.busy = false;
				queue = queue;
			}
		}
	} finally {
		uploading = false;
	}
}
async function publish(kind: Job["kind"]) {
	if (composing) return;
	if (kind === "withdraw") {
		if (!detail) return;
		if (queue.length) {
			error = "请先完成或取消图片上传。";
			return;
		}
		panel = "withdraw";
		return;
	}
	blocked = kind === "publish" && meta.values.draft === true;
	if (blocked) {
		settings = true;
		return;
	}
	if (queue.length) {
		error = "请先完成或取消图片上传。";
		return;
	}
	if (
		meta.errors.length ||
		!String(meta.values.title ?? "").trim() ||
		!source.slice(bodyStart).trim()
	) {
		error = meta.errors[0] || "请先填写标题和正文。";
		return;
	}
	if ((await save()) && active && !composing && detail && source === detail.draft.source) panel = kind;
}
function handleScheduled(next: PostSchedule) {
	activeSchedule = next;
	pushSnackbar({
		tone: "success",
		text: `已安排定时发布：${new Date(next.scheduledAt).toLocaleString("zh-CN")}`,
		actionLabel: "查看记录",
		onAction: () => go("history"),
	});
}
async function cancelActiveSchedule() {
	if (!activeSchedule || cancellingSchedule) return;
	cancellingSchedule = true;
	error = "";
	try {
		await request<PostSchedule>(`/api/schedules/${encodeURIComponent(activeSchedule.id)}/cancel`, {});
		if (!active) return;
		activeSchedule = null;
		pushSnackbar({ tone: "info", text: "已取消定时发布计划" });
	} catch (cause) {
		if (active) error = message(cause);
	} finally {
		cancellingSchedule = false;
	}
}
async function follow(jobId: string) {
	clearTimeout(poll);
	jobError = "";
	try {
		const next = await request<Job>("/api/jobs/" + jobId);
		if (!active || job?.id !== jobId) return;
		job = next;
		upsertTask(next);
		keepPreview(next);
		if (running(next)) poll = setTimeout(() => void follow(jobId), 1600);
	} catch (cause) {
		if (active && job?.id === jobId) jobError = message(cause);
	}
}
function trackJob(next: Job) {
	clearTimeout(poll);
	jobError = "";
	dismissedJobId = undefined;
	job = next;
	if (next.kind === "withdraw") activeSchedule = null;
	if (next.kind === "publish" && next.effects.pushed) hasPublishedJob = true;
	if (next.kind === "withdraw" && next.effects.pushed) hasPublishedJob = false;
	upsertTask(next);
	keepPreview(next);
	if (running(next)) void follow(next.id);
}
function fit(node: HTMLTextAreaElement, options: { text: string; enabled: boolean }) {
	function resize() {
		if (!options.enabled) { node.style.removeProperty("height"); return; }
		if (!node.clientWidth) return;
		let scrollParent = node.parentElement;
		while (scrollParent && !/^(auto|scroll|overlay)$/.test(getComputedStyle(scrollParent).overflowY))
			scrollParent = scrollParent.parentElement;
		const scrollTop = scrollParent?.scrollTop ?? 0;
		node.style.height = "auto";
		node.style.height = node.scrollHeight + "px";
		if (scrollParent) scrollParent.scrollTop = scrollTop;
	}
	const observer = new ResizeObserver(() => {
		if (node.clientWidth && node.clientWidth !== width) {
			width = node.clientWidth;
			resize();
		}
	});
	let width = node.clientWidth;
	observer.observe(node);
	void tick().then(resize);
	return {
		update(next: typeof options) {
			options = next;
			void tick().then(resize);
		},
		destroy() {
			observer.disconnect();
		},
	};
}
const narrowQuery = matchMedia("(max-width: 960px)");
function updateNarrow() {
	if (composing || narrow === narrowQuery.matches) return;
	narrow = narrowQuery.matches;
	if (!narrow && layout === "split" && editorView === "blocks") setView("body");
}
onMount(() => {
	updateWordCount();
	updateNarrow();
	narrowQuery.addEventListener("change", updateNarrow);
	void load();
	return () => {
		active = false;
		narrowQuery.removeEventListener("change", updateNarrow);
		clearTimeout(timer);
		clearTimeout(countTimer);
		clearTimeout(poll);
		clearSync();
		previewLookup?.abort();
		releaseUpload?.();
		session?.dispose();
	};
});
</script>
<svelte:window onkeydown={handleKeydown} onpointerdown={menuOutside} onbeforeunload={event=>{if(dirty||queue.length||saving){event.preventDefault();event.returnValue=true;}}}/>
<main class="writing">
 <header class="top"><div class="left"><button class="plain return" aria-label="返回" onclick={()=>go(from)}><Icon name="arrow-left"/><span>{from==="home"?"首页":"文章"}</span></button><i class="sep"></i><small id="save" role="status" title={state}><Icon name={error?"cloud-alert":saving||dirty?"time":detail?"cloud-check":"lock"} size={16}/><span class="writing-save-text">{state}</span></small></div>
 <div class="actions"><ThemeButton {dark} {toggle}/>
 <div class="writing-layout-switch" role="group" aria-label="写作布局">
  {#each layouts as [value, label]}
   <button type="button" class="plain" class:writing-split-option={value === "split"} aria-pressed={layout === value} disabled={loading || !!loadError} onmousedown={e => e.preventDefault()} onclick={() => setLayout(value)}>{label}</button>
  {/each}
 </div>
 <div class="writing-menu-wrap writing-preview-wrap" bind:this={previewMenuWrap}>
  <button bind:this={previewButton} type="button" class="writing-preview-status" class:is-busy={previewBusy} class:is-failed={previewFailed} class:is-stale={!previewBusy && !previewFailed && !!latestPreviewJob && !synced}
   aria-label={previewStatus} title={previewStatus} aria-haspopup="menu" aria-expanded={previewMenuOpen} disabled={loading || !!loadError} onmousedown={e => e.preventDefault()} onclick={e => toggleMenu("preview", e)}>
   <Icon name={previewBusy ? "time" : previewFailed || (latestPreviewJob && !synced) ? "warning" : synced ? "check-circle" : "lock"} size={16}/><span>{previewStatus}</span><Icon name="down" size={12}/>
  </button>
  {#if previewMenuOpen}
   <div class="writing-menu" role="menu" aria-label="私有预览" tabindex="-1" onkeydown={menuKeys}>
    <div class="writing-menu-status" role="presentation">
     <p>当前草稿第 {detail?.draft.revision ?? "0（未保存）"} 版</p>
     <p>{#if latestPreviewJob}私有预览第 {latestPreviewJob.revision} 版（{synced ? "已同步" : "已有新改动"}）{:else}尚未生成私有预览{/if}</p>
     {#if latestPreviewJob?.effects.buildMode === "fixture"}<p class="writing-fixture">隔离测试页，非正式排版</p>{/if}
     {#if previewFailed}<p class="error">预览失败：{job?.error ? apiMessage({code: job.error}) : "请重新生成预览。"}</p>{/if}
    </div>
    <button type="button" role="menuitem" disabled={taskDisabled} onmousedown={e => e.preventDefault()} onclick={() => {closeMenus(true); void publish("preview");}}><Icon name="refresh-1" size={16}/>{latestPreviewJob ? "重新生成预览" : "生成私有预览"}</button>
    {#if layout !== "preview"}<button type="button" role="menuitem" onmousedown={e => e.preventDefault()} onclick={() => {closeMenus(true); setLayout("preview");}}><Icon name="eye" size={16}/>查看完整预览</button>{/if}
    {#if job}<button type="button" role="menuitem" onmousedown={e => e.preventDefault()} onclick={() => {closeMenus(true); go("history?job=" + job?.id);}}><Icon name="time" size={16}/>查看记录</button>{/if}
   </div>
  {/if}
 </div>
 <button class="plain editor-action" aria-label="文章设置" disabled={loading||!!loadError} onclick={()=>{if(!detail)clearTimeout(timer);settings=true;blocked=false}}><Icon name="settings-horizontal"/><span>文章设置</span></button>
 <button class="primary" disabled={loading||!!loadError||taskDisabled} onclick={()=>publish("publish")}>{live?"更新文章":"发布"}</button></div>
 </header>
 {#if loading}<div class="empty">正在打开…</div>
 {:else if loadError}<div class="empty error" role="alert">{loadError}<button class="soft" onclick={load}>重试</button></div>
 {:else}
 {#if layout !== "preview"}
  <div class="tools">
   <div class="writing-tools-scroll">
    {#if layout === "split" && narrow}
     <div class="writing-switch" role="group" aria-label="对照面板">
      <button type="button" class="plain" aria-pressed={splitPane === "edit"} onmousedown={e => e.preventDefault()} onclick={() => setPane("edit")}>编辑</button>
      <button type="button" class="plain" aria-pressed={splitPane === "preview"} onmousedown={e => e.preventDefault()} onclick={() => setPane("preview")}>即时预览</button>
     </div>
    {/if}
    <div class="writing-format" role="group" aria-label="正文格式">
     {#each tools as [action, icon, label, shortcut]}
      <button type="button" class="tool" data-a={action} aria-label={label} title={shortcut ?? label} disabled={layout === "split" && narrow && splitPane === "preview"} onmousedown={e => e.preventDefault()} onclick={() => format(action)}><Icon name={icon} size={18}/>{#if action === "image"}<span>{label}</span>{/if}</button>
     {/each}
    </div>
   </div>
   <div class="writing-tools-end">
    <button bind:this={syntaxButton} type="button" class="tool syntax-toggle" aria-expanded={syntaxOpen} aria-controls={syntaxOpen ? "syntax-drawer" : undefined} disabled={layout === "split" && narrow && splitPane === "preview"} onmousedown={e => e.preventDefault()} onclick={toggleSyntax}><Icon name="book-open-text" size={18}/><span>语法</span></button>
    <div class="writing-menu-wrap" bind:this={viewMenuWrap}>
     <button bind:this={viewButton} type="button" class="writing-view-btn plain" aria-haspopup="menu" aria-expanded={viewMenuOpen} onmousedown={e => e.preventDefault()} onclick={e => toggleMenu("view", e)}>视图<Icon name="down" size={14}/></button>
     {#if viewMenuOpen}
      <div class="writing-menu writing-view-menu" role="menu" aria-label="编辑视图" tabindex="-1" onkeydown={menuKeys}>
       {#each views as [value, label]}
        {#if layout !== "split" || narrow || value !== "blocks"}
         <button type="button" role="menuitemradio" aria-checked={editorView === value} disabled={value !== "source" && !bodyAvailable} onmousedown={e => e.preventDefault()} onclick={() => {closeMenus(true); setView(value);}}><span class="writing-menu-check">{#if editorView === value}<Icon name="check" size={16}/>{/if}</span>{label}</button>
        {/if}
       {/each}
       {#if layout === "split" && !narrow}
        <button type="button" role="menuitemcheckbox" aria-checked={syncScroll} onmousedown={e => e.preventDefault()} onclick={() => {syncScroll = !syncScroll; closeMenus(true);}}><span class="writing-menu-check">{#if syncScroll}<Icon name="check" size={16}/>{/if}</span>联动滚动</button>
       {/if}
       {#if narrow}
        <button type="button" role="menuitem" onmousedown={e => e.preventDefault()} onclick={() => {closeMenus(true); setLayout("split");}}><Icon name="layout-grid" size={16}/>双栏对照</button>
       {/if}
      </div>
     {/if}
    </div>
    <small id="count" class="writing-count">{wordCount} 字</small>
   </div>
  </div>
 {/if}
 {#if activeSchedule}
 <div id="schedule-bar" class="editor-notice card" role="status">
  <span><Icon name="time" size={16}/> 已安排定时发布：{new Date(activeSchedule.scheduledAt).toLocaleString("zh-CN")}（第 {activeSchedule.revision} 版）{#if detail && detail.draft.revision !== activeSchedule.revision} · 草稿已更新至第 {detail.draft.revision} 版，到时将被拦截，请取消后重新定时{/if}</span>
  <button type="button" class="text" disabled={cancellingSchedule} onclick={cancelActiveSchedule}>{cancellingSchedule ? "正在取消…" : "取消定时"}</button>
  <button type="button" class="text" onclick={() => go("history")}>查看记录</button>
 </div>
 {/if}
 {#if job && (running(job) || job.status === "failed" || !!jobError) && dismissedJobId !== job.id}
 <div id="progress" role="status"><span class:error={job.status==="failed"}>{jobStatus(job)}{job.error?" · "+apiMessage({code:job.error}):""}</span>
 {#if jobError}<button class="text" onclick={()=>job&&follow(job.id)}>{jobError} · 重新查询</button>{/if}
 <button class="text" onclick={()=>go("history?job="+job?.id)}>查看记录</button>
 {#if job.status === "failed"}<button type="button" class="icon" aria-label="关闭任务提示" onclick={() => dismissedJobId = job?.id}><Icon name="close" size={16}/></button>{/if}</div>
 {/if}
 {#if conflict||error||queue.length}
 <section class="editor-notice card">
 {#if error}<div class="error" role="alert"><Icon name="warning"/> {error}{#if dirty&&!conflict}<button class="text" disabled={saving} onclick={save}>重试保存</button>{/if}</div>{/if}
 {#if conflict}<p>版本已变化，已暂停自动保存。当前输入仍在本页。</p><button class="soft" disabled={saving} onclick={copy}>另存副本</button> <button class="text" onclick={()=>comparing=!comparing}>对比版本</button>
 {#if comparing}<h3>当前输入</h3><pre>{source}</pre><h3>最新版本</h3><pre>{conflict.reason==="source"?conflict.saved.sourceState.current??"原文已移除":conflict.saved.draft.source}</pre>{/if}{/if}
 {#each queue as item}<p>{item.file.name} · {item.error||(item.busy?"正在上传":"等待上传")}{#if item.error}<button class="text" onclick={()=>{item.error="";void upload()}}>重试此图片</button><button class="text" onclick={()=>queue=queue.filter(v=>v!==item)}>取消</button>{/if}</p>{/each}
 </section>
 {/if}
 <div class="writing-stage">
  <div class="writing-workspace" class:with-syntax={syntaxOpen} hidden={layout === "preview"}>
   <div class="writing-columns" class:split={layout === "split"} class:segmented={editorView === "blocks"}>
    <section class="sheet card writing-editor" aria-label="文章编辑" hidden={narrow && layout === "split" && splitPane === "preview"}>
     <div class="manuscript" bind:this={manuscript}>
      {#if editorView === "source"}
       <small>Markdown 源码 · {path}</small>
      {:else}
       <textarea bind:this={title} rows="1" id="title" aria-label="文章标题" placeholder="输入标题" disabled={!bodyAvailable} value={String(meta.values.title ?? "")} use:fit={{ text: String(meta.values.title ?? ""), enabled: true }}
        onfocus={() => titleFocused = true}
        oncompositionstart={beginComposition}
        oncompositionend={e => { const el = e.currentTarget; finishComposition(() => edit(patchField(source, "posts", "title", el.value))); }}
        oninput={e => { if (!inComposition(e)) edit(patchField(source, "posts", "title", e.currentTarget.value)); }}
        onkeydown={e => { if (e.key === "Enter" && !e.isComposing && !composing) { e.preventDefault(); void focusAt(bodyStart); } }}></textarea>
      {/if}
      <div id="body">
       {#each parts as part, i}
        {#if part.url}
         {@const image = privateImage(part.url, path)}
         <figure>
          {#if image}<img class="inset" alt="文章插图" src={image} referrerpolicy="no-referrer"/>{:else}<code>{part.text}</code>{/if}
          <button class="icon" aria-label="移除插图" onclick={() => edit(source.slice(0, part.start) + source.slice(part.end))}><Icon name="close"/></button>
         </figure>
        {:else}
         <textarea rows="1" class="part" class:raw={editorView === "source"} data-part={i} aria-label={editorView === "source" ? "文章源码" : "文章正文"} placeholder={i === 0 ? "开始写作…" : ""} value={part.text} use:fit={{ text: part.text, enabled: layout === "focus" || editorView === "blocks" }}
          oncompositionstart={beginComposition}
          oncompositionend={e => { const el = e.currentTarget; finishComposition(() => writePart(el, part, i)); }}
          oninput={e => { if (!inComposition(e)) writePart(e.currentTarget, part, i); }}
          onkeydown={e => { if (e.key.toLowerCase() === "k") void handleKeydown(e); }}
          onselect={e => remember(e.currentTarget, part)} onclick={e => remember(e.currentTarget, part)} onkeyup={e => remember(e.currentTarget, part)} onblur={e => remember(e.currentTarget, part)}
          onscroll={() => queueSync("editor")}
          onpaste={e => { const list = Array.from(e.clipboardData?.files ?? []); if (list.length) { e.preventDefault(); remember(e.currentTarget, part); files(list); } }}
          ondragover={e => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); }} ondrop={e => { const list = Array.from(e.dataTransfer?.files ?? []); if (list.length) { e.preventDefault(); remember(e.currentTarget, part); files(list); } }}></textarea>
        {/if}
       {/each}
      </div>
     </div>
    </section>
    {#if layout === "split"}
     <section class="card writing-instant" aria-label="即时预览" hidden={narrow && splitPane === "edit"}>
      <LivePreview {source} activeOffset={caret} bind:container={instantContent}
       onscroll={() => queueSync("preview")} onjump={narrow ? undefined : jumpToBlock} onrender={previewRendered}/>
     </section>
    {/if}
   </div>
   <SyntaxDrawer open={syntaxOpen} oninsert={addSnippet} onclose={closeSyntax}/>
  </div>
  {#if layout === "preview"}
   <section class="card writing-preview" aria-label="完整预览">
    {#if latestPreviewJob?.effects.buildMode === "fixture" || previewFailed}
     <div class="writing-preview-notice" class:is-failed={previewFailed} role="status">
      {#if latestPreviewJob?.effects.buildMode === "fixture"}<span>隔离测试页，非正式排版</span>{/if}
      {#if previewFailed}<span>预览失败：{job?.error ? apiMessage({code: job.error}) : "请重新生成预览。"}</span>{/if}
     </div>
    {/if}
    {#if latestPreviewJob}
     {#key `${latestPreviewJob.id}:${dark}:${previewRefreshKey}`}
      <iframe title="受保护预览" sandbox="" src={`/api/previews/${latestPreviewJob.id}/posts/${latestPreviewJob.snapshot.contentId}/index.html?theme=${dark ? "dark" : "light"}`} onload={checkPreviewSession}></iframe>
     {/key}
    {:else}
     <div class="writing-preview-empty">
      <Icon name="lock" size={28}/>
       <h2>受保护预览</h2>
       <p>生成后可在这里核对文章的完整排版与附件。预览仅自己可见。</p>
       <button type="button" class="primary" disabled={taskDisabled} onclick={() => publish("preview")}>{previewFailed ? "重新生成预览" : "生成受保护预览"}</button>
     </div>
    {/if}
   </section>
  {/if}
 </div>
 {/if}
 <div class="snackbar-region" aria-live="polite">
  {#each $snackbars.slice(0, 1) as snack (snack.id)}
   <div class="desk-snackbar" class:snack-error={snack.tone === "error"}>
    <span>{snack.text}</span>
    {#if snack.onAction}<button onclick={() => {snack.onAction?.(); dismissSnackbar(snack.id);}}>{snack.actionLabel}</button>{/if}
    <button type="button" aria-label="关闭" onclick={() => dismissSnackbar(snack.id)}><Icon name="close" size={18}/></button>
   </div>
  {/each}
 </div>
</main>
{#if settings}<ArticleSettings {source} {blocked} {path} fixed={!!detail||!!pending} deletable={!!detail} deleteLabel={detail?.draft.snapshot?"删除副本":live?"放弃未发布修改":"删除草稿"} withdrawable={!!detail && !detail.draft.snapshot && (live || !!detail.draft.sourceId || hasPublishedJob)} onwithdraw={()=>{settings=false;void publish("withdraw")}} ondelete={()=>{settings=false;deleteError="";deleteDialog?.showModal()}} onpath={v=>custom=v} onfield={edit} oncover={()=>picker="cover"} onclose={()=>{settings=false;if(dirty)schedule()}}/>{/if}
<dialog bind:this={deleteDialog} oncancel={e=>{if(deleting)e.preventDefault()}}>
 <header><h2>{detail?.draft.snapshot?"删除草稿副本":live?"放弃未发布修改":"删除文章草稿"}</h2><button type="button" class="icon" aria-label="关闭" disabled={deleting} onclick={()=>deleteDialog.close()}><Icon name="close"/></button></header>
 <div class="inside">
  <p>{detail?.draft.snapshot?"确定删除此草稿副本吗？原文章不受影响，此操作无法撤销。":live?"确定放弃尚未发布的草稿修改吗？线上已公开版本和历史发布记录均会保留。":"确定删除这篇草稿吗？此操作无法撤销。"}</p>
  {#if deleteError}<p class="error" role="alert"><Icon name="warning" size={16}/>{deleteError}</p>{/if}
 </div>
 <footer><button type="button" class="plain" disabled={deleting} onclick={()=>deleteDialog.close()}>取消</button><button type="button" class="primary danger-btn" disabled={deleting} onclick={deleteDraft}>{deleting?"处理中…":detail?.draft.snapshot?"删除副本":live?"放弃修改":"确认删除"}</button></footer>
</dialog>
{#if picker}<ArticlePicker cover={picker==="cover"} onpick={url=>choose(url,picker==="cover")} onfiles={list=>files(list,picker==="cover")} onclose={()=>picker=null}/>{/if}
{#if panel&&detail}<PublishPanel {detail} {live} kind={panel} onclose={()=>panel=null} onjob={trackJob} onschedule={handleScheduled}/>{/if}
