<script lang="ts">
import { onMount, tick } from "svelte";
import { type CoverPaletteRecord, normalizeCoverKey } from "../../src/utils/color/palette.js";
import {
	type Configuration,
	editMusicLyrics,
	type MusicLyricsMode,
	musicLyricsError,
	musicLyricsValue,
	protectedAsset,
	serializeConfiguration,
	summarizeMusicLyrics,
	type Track,
	type Wallpaper,
} from "../shared/configuration.js";
import type { DraftDetail } from "../shared/contracts.js";
import { type Media, mediaMarker } from "../shared/media.js";
import {
	type AlbumView,
	avifMarker,
	collectionAsset,
	fileTitle,
	imageAccept,
	musicAccept,
	timeLabel,
	wallpaperDownload,
} from "./CollectionMedia.js";
import { musicPaletteControls, requestMusicPalette } from "./ConfigurationEditor.svelte";
import { EditorSession, type SaveResult } from "./editor-session.js";
import { apiMessage, configurationWords, editorWords, mediaWords } from "./i18n.js";
import { pushSnackbar } from "./task-center.js";
import type { PrimaryActionState } from "./Workspace.svelte";
import Icon from "./Icon.svelte";
import "./CollectionDesk.css";

type Row = Wallpaper | Track;
type Device = Wallpaper["device"];
type BatchItem = { id: string; file: File; device: Device; error: string };
type Dialog = "wallpaper" | "track" | "trash" | "album" | "device";
import type {Job} from "../shared/publishing";
let {
 receipt=null,
	mode,
	blogOrigin = "",
	onexpired,
	onpublish,
	onactionstate,
}: {
	mode: "wallpapers" | "music";
 receipt?:Job|null;
	blogOrigin?: string;
	onexpired: () => void;
	onpublish: (detail: DraftDetail) => void;
	onactionstate?: (state: PrimaryActionState) => void;
} = $props();
const walls = $derived(mode === "wallpapers");
const kind = $derived(walls ? "gallery" : "music");
const label = $derived(walls ? "壁纸" : "歌曲");
const groups = [
	{ value: "all", text: "全部" },
	{ value: "desktop", text: "桌面" },
	{ value: "mobile", text: "手机" },
] as const;
const lyricsWords = configurationWords.lyrics;
let configuration = $state<Configuration>({ version: 1 });
let session = $state.raw<EditorSession | null>(null);
let refresh = $state(0);
let loading = $state(true);
let loadFailed = $state(false);
let busy = $state(false);
let issue = $state("");
let status = $state("");
let unindexedUploads = $state<string[]>([]);
let group = $state<Device | "all">("all");
let query = $state("");
let dragOver = $state(false);
let uploadInput: HTMLInputElement;
let coverInput = $state<HTMLInputElement>();
let modal: HTMLDialogElement;
let audio: HTMLAudioElement;
let playing = $state<Track | null>(null);
let paused = $state(true);
let position = $state(0);
let duration = $state(NaN);
let lengths = $state<Record<string, number>>({});
let dialog = $state<Dialog | null>(null);
let selected = $state<Wallpaper | null>(null);
let trackEdits = $state<Track | null>(null);
let lyricsDraft = $state(editMusicLyrics());
const lyricsMode = $derived(lyricsDraft.mode);
let songSaveError = $state("");
let lyricsInput = $state<HTMLInputElement>();
let lyricsUploading = $state(false);
let lyricsUploadError = $state("");
let lyricsRequest: AbortController | undefined;
let lyricsLoading = $state(false);
let lyricsMessage = $state("");
let lyricsError = $state("");
let lyricsPreview = $state.raw<ReturnType<typeof summarizeMusicLyrics> | null>(null);
let trackPalette = $state<CoverPaletteRecord>();
let paletteEdited = $state(false);
let paletteBusy = $state(false);
let paletteFailure = $state("");
let coverReceipt = $state<{ marker: string; size: number } | null>(null);
let coverFailure = $state("");
let coverAttempt: BatchItem | null = null;
let queuedFiles: File[] = [];
let uploadDevice = $state<Device>("desktop");
let failures = $state<BatchItem[]>([]);
let batchProgress = $state<{ current: number; total: number; fileName: string; completed: number; failed: number } | null>(null);
let album = $state<AlbumView | null>(null);
let albumLoading = $state(false);
let albumError = $state("");
let stopped = false;
let creation: { requestId: string; kind: typeof kind; path: string; fromSource: true } | null = null;

const sourceRows = $derived(walls ? configuration.wallpapers ?? [] : configuration.tracks ?? []);
const active = $derived(sourceRows.filter((row) => !row.removed));
const recycled = $derived(sourceRows.filter((row) => row.removed));
const visibleWalls = $derived((configuration.wallpapers ?? []).filter(
	(row) => !row.removed && (group === "all" || row.device === group),
));
const visibleMusic = $derived((configuration.tracks ?? []).filter(
	(row) => !row.removed && `${row.name} ${row.artist}`.toLowerCase().includes(query.trim().toLowerCase()),
));
const coverKey = $derived(normalizeCoverKey(trackEdits?.cover ?? ""));
const sharesCover = $derived(configuration.tracks?.some((row) =>
	!row.removed && row.id !== trackEdits?.id && normalizeCoverKey(row.cover ?? "") === coverKey,
) === true);
const saveState = $derived.by(() => {
	refresh;
	return session?.state ?? "saved";
});
const dirty = $derived.by(() => {
	refresh;
	return session?.dirty ?? false;
});
const pendingPublication = $derived.by(() => {
	refresh;
	if (!session?.detail.draft.baseSource || session.dirty) return false;
 if(receipt?.draftId===session.detail.draft.id&&receipt?.revision===session.revision&&
 (receipt?.status!=="failed"||receipt.effects.pushed))return false;
	return JSON.stringify(JSON.parse(session.savedSource)) !==
		JSON.stringify(JSON.parse(session.detail.draft.baseSource));
});
const albumHref = $derived.by(() => {
	try { return blogOrigin ? new URL("/gallery/automatic/", blogOrigin).href : ""; }
	catch { return ""; }
});
const blocked = $derived(loading || loadFailed || busy || paletteBusy || saveState === "conflict" || saveState === "failed");
const blockedReason = $derived.by(() => {
	if (loading) return "正在读取" + label + "…";
	if (loadFailed) return label + "读取失败，请先重新读取";
	if (paletteBusy) return "正在提取封面配色…";
	if (busy) return batchProgress
		? `正在上传 ${batchProgress.current} / ${batchProgress.total} · ${batchProgress.fileName}`
		: "正在处理更改，请稍候…";
	if (saveState === "conflict") return "草稿或站点配置已更新，请先处理冲突";
	if (saveState === "failed") return "当前更改尚未私存，请先重试私存";
	return "";
});
$effect(() => {
	onactionstate?.({ disabled: blocked, reason: blockedReason || undefined });
});
const deviceName = (device: Device) => device === "desktop" ? "桌面" : "手机";
const href = (url: string) => collectionAsset(url, blogOrigin);

async function response<T>(path: string, init?: RequestInit): Promise<T> {
	const request = await fetch(path, { cache: "no-store", credentials: "same-origin", ...init });
	const result = await request.json();
	if (!result.ok) {
		if (request.status === 401) onexpired();
		throw new Error(apiMessage(result.error));
	}
	return result.data;
}

function post(body: unknown): RequestInit {
	return {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	};
}

function install(detail: DraftDetail) {
	session?.dispose();
	configuration = JSON.parse(detail.draft.source);
	session = new EditorSession(
		detail,
		async (input) => {
			const request = await fetch(`/api/drafts/${detail.draft.id}/save`, post(input));
			if (request.status === 401) onexpired();
			const result = await request.json() as SaveResult;
			return result.ok ? result : { ...result, status: request.status };
		},
		() => { refresh++; },
	);
	refresh++;
}

async function load() {
	loading = true;
	loadFailed = false;
	issue = "";
	try {
		const list = await response<{ items: { id: string; snapshot: boolean }[] }>(`/api/drafts?kind=${kind}&page=1`);
		const latest = list.items.find((row) => !row.snapshot);
		if (latest) {
			const detail = await response<DraftDetail>(`/api/drafts/${latest.id}`);
			if (!stopped) install(detail);
		} else {
			const current = await response<Configuration>(`/api/configuration/current?kind=${kind}`);
			if (!stopped) configuration = current;
		}
	} catch (error) {
		issue = (error as Error).message;
		loadFailed = true;
	} finally {
		loading = false;
	}
}

async function start() {
	creation ??= { requestId: crypto.randomUUID(), kind, path: `${kind}.json`, fromSource: true };
	const detail = await response<DraftDetail>("/api/drafts", post(creation));
	creation = null;
	if (stopped) throw new Error("已离开");
	install(detail);
	return session!;
}

async function current() {
	if (saveState === "conflict") {
		const old = $state.snapshot(configuration);
		const base = JSON.parse(session?.detail.draft.baseSource || "{}") as Configuration;
		if (!window.confirm("使用当前站点配置创建新草稿？可以继续恢复这份草稿里从未公开的已移除项目。")) return;
		if (busy) return;
		busy = true;
		issue = "";
		try {
			const next = await start();
			const activeRows = walls ? configuration.wallpapers ?? [] : configuration.tracks ?? [];
			const prior = walls ? old.wallpapers ?? [] : old.tracks ?? [];
			const priorPublic = walls ? base.wallpapers ?? [] : base.tracks ?? [];
			let restored = false;
			for (const row of prior) {
				if (row.removed && !priorPublic.some(({ id }) => id === row.id) && !activeRows.some(({ id }) => id === row.id)) {
					if (walls && "original" in row) {
						configuration.wallpapers ??= [];
						configuration.wallpapers.push(row as Wallpaper);
					}
					if (!walls && "url" in row) {
						configuration.tracks ??= [];
						configuration.tracks.push(row as Track);
					}
					restored = true;
				}
			}
			if (restored) await keep(next);
		} catch (error) {
			issue = (error as Error).message;
		} finally {
			busy = false;
		}
	}
}

onMount(() => {
	void load();
	return () => {
		stopped = true;
		clearLyricsPreview();
		session?.dispose();
		audio?.pause();
		audio?.removeAttribute("src");
		audio?.load();
	};
});

export function canLeave() {
	return (!busy && !paletteBusy && !dirty && !failures.length) || window.confirm(editorWords.leave);
}
export function addFiles() {
	if (!blocked) uploadInput?.click();
}

async function keep(next: EditorSession) {
	next.edit(serializeConfiguration($state.snapshot(configuration)));
	await next.save();
	return next.state === "saved";
}

async function change(mutator: () => void, success: string) {
	if (blocked) return false;
	busy = true;
	issue = "";
	status = "";
	try {
		const next = session ?? await start();
		if (next.state === "conflict") return false;
		mutator();
		if (await keep(next) && !stopped) {
			status = success;
			return true;
		}
		if (next.error === "CONFIG_INVALID")
			issue = next.errorMessage || apiMessage({ code: next.error });
	} catch (error) {
		issue = (error as Error).message;
	} finally {
		busy = false;
	}
	return false;
}

async function setRemoved(row: Row, removed: boolean) {
	const text = removed ? `已移入回收站：${row.name}` : `已恢复：${row.name}`;
	const saved = await change(() => {
		const item = (walls ? configuration.wallpapers : configuration.tracks)?.find(({ id }) => id === row.id);
		if (!item) throw new Error("项目可能已更改，请重新读取");
		if (removed) {
			item.removed = true;
			if (playing?.id === row.id) stopPlaying();
		} else {
			delete item.removed;
		}
	}, text);
	if (!saved || stopped) return;
	if (removed) {
		pushSnackbar({
			tone: "info", text, actionLabel: "撤销",
			onAction: () => {
				if (stopped) return;
				if (blocked) {
					pushSnackbar({ tone: "error", text: "当前忙碌或存在冲突，暂无法撤销，可稍后在回收站恢复" });
					return;
				}
				void setRemoved(row, false);
			},
		});
	} else pushSnackbar({ tone: "success", text });
}

async function retrySave() {
	if (busy || saveState !== "failed" || !session) return;
	busy = true;
	try {
		await session.save();
		if (session.state === "saved") status = "已私存当前更改";
	} finally {
		busy = false;
	}
}

function accept(files: File[]) {
	if (blocked || !files.length) return;
	if (walls && group === "all") {
		queuedFiles = files;
		open("device");
	} else enqueue(files, group === "mobile" ? "mobile" : "desktop");
}

function enqueue(files: File[], device: Device) {
	void upload(files.map((file) => ({ file, device, id: crypto.randomUUID(), error: "" })));
}

async function sendFile(item: BatchItem, purpose: "wallpaper" | "music") {
	return await response<Media>("/api/library/upload", {
		method: "POST",
		headers: {
			"content-type": "application/octet-stream",
			"x-media-request": item.id,
			"x-media-name": encodeURIComponent(item.file.name),
			"x-media-purpose": purpose,
		},
		body: item.file,
	});
}

async function upload(items: BatchItem[]) {
	if (blocked || !items.length) return;
	busy = true;
	issue = "";
	status = "";
	batchProgress = { current: 1, total: items.length, fileName: items[0].file.name, completed: 0, failed: 0 };
	unindexedUploads = [];
	failures = failures.filter((item) => !items.some(({ id }) => id === item.id));
	let nextIndex = 0;
	let awaitingSave = false;
	try {
		const next = session ?? await start();
		if (next.state === "conflict") {
			failures.push(...items.map((item) => ({ ...item, error: "请先处理冲突再重试" })));
			batchProgress.failed = items.length;
			return;
		}
		for (const [index, item] of items.entries()) {
			if (stopped) break;
			batchProgress.current = index + 1;
			batchProgress.fileName = item.file.name;
			try {
				const valid = walls ? `${imageAccept},.mp4` : musicAccept;
				const extension = item.file.name.match(/\.[^.]+$/u)?.[0].toLowerCase();
				if (!extension || !valid.split(",").includes(extension))
					throw new Error(walls ? "请选择图片或 MP4 文件" : "请选择 MP3、FLAC 或 WAV 文件");
				const media = await sendFile(item, walls ? "wallpaper" : "music");
				if (stopped) break;
				if (walls && (media.kind === "image" || media.kind === "video")) {
					const avif = media.kind === "image" ? avifMarker(media) : null;
					configuration.wallpapers ??= [];
					configuration.wallpapers.push({
						id: `wall-${media.id}`,
						name: fileTitle(item.file),
						device: item.device,
						kind: media.kind,
						original: avif?.marker ?? mediaMarker(media.id),
						...(avif ? { sha256: avif.object.sha256, width: media.width, height: media.height } : {}),
					});
				} else if (!walls && media.kind === "audio") {
					if (media.flacSeektableUnavailable) unindexedUploads.push(item.file.name);
					configuration.tracks ??= [];
					configuration.tracks.push({
						id: `track-${media.id}`,
						name: fileTitle(item.file),
						artist: "",
						url: mediaMarker(media.id),
					});
				} else throw new Error("文件类型和当前用途不符");
			} catch (error) {
				failures.push({ ...item, error: (error as Error).message });
				batchProgress.failed++;
				nextIndex = index + 1;
				continue;
			}
			// The current item is already in configuration, so retry its private save
			// rather than uploading it again. Preserve every unattempted file.
			nextIndex = index + 1;
			awaitingSave = true;
			if (!(await keep(next))) {
				failures.push(...items.slice(index + 1).map((unfinished) => ({
					...unfinished,
					error: "请先私存当前项目再重试",
				})));
				batchProgress.failed += items.length - nextIndex;
				break;
			}
			awaitingSave = false;
			batchProgress.completed++;
		}
	} catch (error) {
		issue = (error as Error).message;
		failures.push(...items.slice(nextIndex).map((item) => ({
			...item,
			error: awaitingSave ? "请先私存当前项目再重试" : issue,
		})));
		batchProgress.failed += items.length - nextIndex;
	} finally {
		status = batchProgress.failed || awaitingSave
			? `已私存 ${batchProgress.completed} 项，${batchProgress.failed} 项失败${awaitingSave ? "，当前项目待私存" : ""}`
			: batchProgress.completed ? `已私存 ${batchProgress.completed} 项` : "";
		batchProgress = null;
		busy = false;
	}
}

async function open(surface: Dialog) {
	dialog = surface;
	await tick();
	if (!modal.open) modal.showModal();
}

function close() {
	clearLyricsPreview();
	modal?.close();
}

function viewWallpaper(row: Wallpaper) {
	selected = row;
	void open("wallpaper");
}

function editSong(track: Track) {
	clearLyricsPreview();
	trackEdits = { ...track };
	lyricsDraft = editMusicLyrics(track.lrc);
	songSaveError = "";
	lyricsUploadError = "";
	loadTrackPalette(normalizeCoverKey(track.cover ?? ""));
	coverReceipt = null;
	coverAttempt = null;
	coverFailure = "";
	void open("track");
}

function loadTrackPalette(key: string) {
	trackPalette = Object.hasOwn(configuration.coverPalettes ?? {}, key)
		? configuration.coverPalettes?.[key]
		: undefined;
	paletteEdited = false;
	paletteFailure = "";
}

function updateTrackPalette(record: CoverPaletteRecord) {
	trackPalette = record;
	paletteEdited = true;
}

async function regeneratePalette() {
	if (!coverKey || blocked) return;
	paletteBusy = true;
	paletteFailure = "";
	try {
		const generated = await requestMusicPalette(coverKey, onexpired);
		updateTrackPalette({ ...generated, ...(trackPalette?.override ? { override: trackPalette.override } : {}) });
	} catch (cause) {
		paletteFailure = (cause as Error).message;
	} finally {
		paletteBusy = false;
	}
}

async function addCover(item: BatchItem) {
	if (blocked || !trackEdits) return;
	busy = true;
	coverFailure = "";
	coverAttempt = item;
	try {
		const media = await sendFile(item, "music");
		const { marker, object } = avifMarker(media);
		trackEdits.cover = marker;
		loadTrackPalette(normalizeCoverKey(marker));
		coverReceipt = { marker, size: object.size };
		coverAttempt = null;
	} catch (error) {
		coverFailure = (error as Error).message;
	} finally {
		busy = false;
	}
}

function clearLyricsPreview() {
	lyricsRequest?.abort();
	lyricsRequest = undefined;
	lyricsLoading = false;
	lyricsMessage = "";
	lyricsError = "";
	lyricsPreview = null;
}

function setLyrics(mode: "inline" | "file", value: string) {
	clearLyricsPreview();
	lyricsUploadError = "";
	songSaveError = "";
	lyricsDraft[mode] = value;
}

function selectLyricsMode(mode: MusicLyricsMode) {
	if (mode === lyricsMode) return;
	clearLyricsPreview();
	lyricsUploadError = "";
	songSaveError = "";
	lyricsDraft.mode = mode;
}

async function uploadLyrics(file: File) {
	const track = trackEdits;
	if (blocked || !track || lyricsMode !== "file") return;
	if (!/\.(lrc|txt)$/iu.test(file.name)) {
		lyricsUploadError = "请选择 .lrc 或 .txt 歌词文件。";
		return;
	}
	clearLyricsPreview();
	lyricsUploadError = "";
	lyricsUploading = true;
	busy = true;
	try {
		const media = await sendFile({ id: crypto.randomUUID(), file, device: "desktop", error: "" }, "music");
		if (!stopped && trackEdits === track && modal.open && lyricsMode === "file")
			setLyrics("file", mediaMarker(media.id));
	} catch (error) {
		lyricsUploadError = (error as Error).message;
	} finally {
		lyricsUploading = false;
		busy = false;
	}
}

async function viewLyrics() {
	clearLyricsPreview();
	const source = lyricsDraft.file.trim();
	if (!source) return;
	const invalid = musicLyricsError(lyricsDraft);
	if (invalid) {
		lyricsError = invalid;
		return;
	}
	const target = protectedAsset(source);
	if (target === source) {
		lyricsMessage = lyricsWords.external;
		return;
	}
	const controller = new AbortController();
	const current = () => lyricsRequest === controller && modal.open;
	lyricsRequest = controller;
	lyricsLoading = true;
	try {
		const result = await fetch(target, {
			credentials: "same-origin",
			cache: "no-store",
			redirect: "error",
			signal: controller.signal,
		});
		if (!current()) return;
		if (!result.ok) {
			if (result.status === 401) onexpired();
			throw new Error(lyricsWords.readFailure);
		}
		const content = await result.text();
		if (current()) lyricsPreview = summarizeMusicLyrics(content);
	} catch {
		if (current()) lyricsError = lyricsWords.readFailure;
	} finally {
		if (current()) {
			lyricsRequest = undefined;
			lyricsLoading = false;
		}
	}
}

function lyricsTime(seconds: number) {
	const milliseconds = Math.round(seconds * 1000);
	const minutes = String(Math.floor(milliseconds / 60000)).padStart(2, "0");
	const remainder = ((milliseconds % 60000) / 1000).toFixed(3).padStart(6, "0");
	return `${minutes}:${remainder}`;
}

async function saveSong() {
	if (!trackEdits?.name.trim() || blocked) return;
	songSaveError = musicLyricsError(lyricsDraft);
	if (songSaveError) return;
	const { id, name, artist, cover } = trackEdits;
	const lrc = musicLyricsValue(lyricsDraft, trackEdits.lrc);
	const palette = paletteEdited && trackPalette ? $state.snapshot(trackPalette) : undefined;
	let before: Configuration | undefined;
	const saved = await change(() => {
		const track = configuration.tracks?.find((row) => row.id === id);
		if (!track) throw new Error("歌曲可能已更改，请重新读取");
		before = $state.snapshot(configuration);
		Object.assign(track, { name, artist, ...(cover === undefined ? {} : { cover }) });
		if (lyricsMode === "none" || lrc !== undefined) track.lrc = lrc;
		if (palette && cover)
			configuration.coverPalettes = { ...configuration.coverPalettes, [normalizeCoverKey(cover)]: palette };
	}, `已保存歌曲：${name}`);
	if (stopped) return;
	if (session?.error === "CONFIG_INVALID" && before) {
		songSaveError = issue;
		issue = "";
		configuration = before;
		session.edit(serializeConfiguration(before));
	} else if (saved || saveState === "failed" || saveState === "conflict") {
		close();
	} else {
		songSaveError = issue;
	}
}

function playbackState() {
	paused = audio.paused;
	position = audio.currentTime;
	duration = audio.duration;
	if (playing && Number.isFinite(duration)) lengths[playing.id] = duration;
}

async function listen(track: Track) {
	issue = "";
	if (playing?.id === track.id && !audio.paused) {
		audio.pause();
		return;
	}
	try {
		if (playing?.id !== track.id) {
			const url = href(track.url);
			if (!url) throw new Error("当前音频地址不可用");
			playing = track;
			audio.src = url;
		}
		await audio.play();
	} catch {
		issue = "暂时无法播放这首歌曲";
	}
}

function stopPlaying() {
	playing = null;
	audio.pause();
	audio.removeAttribute("src");
	audio.load();
}

async function openAlbum() {
	void open("album");
	albumLoading = true;
	albumError = "";
	try {
		album = await response<AlbumView>("/api/album");
	} catch (error) {
		albumError = (error as Error).message;
	} finally {
		albumLoading = false;
	}
}

async function download(row: Wallpaper) {
	issue = "";
	try {
		const url = wallpaperDownload(row.original);
		if (!url) throw new Error();
		const result = await fetch(url, { credentials: "same-origin" });
		if (!result.ok) throw new Error();
		const object = URL.createObjectURL(await result.blob());
		const link = document.createElement("a");
		link.href = object;
		link.download = `${row.name}.avif`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(object), 1000);
	} catch {
		issue = "暂时无法保存图片，可打开原图后保存";
	}
}
</script>

{#snippet art(row: Wallpaper, full: boolean)}
	{#if row.kind === "video"}
		{#if full}
			<video src={href(row.original) || undefined} controls playsinline preload="metadata">
				<track kind="captions" />
			</video>
		{:else}
			<span class="video-art" aria-hidden="true"><Icon name="play" /></span>
		{/if}
	{:else}
		<img src={href(full ? row.original : row.preview || row.original) || undefined} alt={full ? row.name : ""} loading={full ? "eager" : "lazy"} />
	{/if}
{/snippet}

{#snippet cover(track: Track, lazy: boolean)}
	{#if track.cover && href(track.cover)}
		<img src={href(track.cover)} alt="" loading={lazy ? "lazy" : "eager"}/>
	{:else}
		<Icon name="music-2" />
	{/if}
{/snippet}

{#snippet wallLabel(row: Wallpaper)}
	{#if row.width && row.height}{row.width} × {row.height} · {/if}
	{row.kind === "video" ? "MP4" : "AVIF"}
{/snippet}

{#snippet removeItem(row: Row)}
	<button class="icon remove-item" type="button" disabled={blocked}
		aria-label={`移除「${row.name}」`}
		onclick={() => void setRemoved(row, true)}><Icon name="delete-2" /></button>
{/snippet}

<section class:music={!walls} class:drop-active={dragOver} class="lib collection-desk"
	aria-label={walls ? "管理壁纸" : "管理歌曲"}
	ondragover={(event) => { if (!blocked && event.dataTransfer?.types.includes("Files")) { event.preventDefault(); dragOver = true; } }}
	ondragleave={(event) => { if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) dragOver = false; }}
	ondrop={(event) => {
		event.preventDefault();
		dragOver = false;
		accept(Array.from(event.dataTransfer?.files ?? []));
	}}>
	<input class="collection-file" type="file" multiple bind:this={uploadInput}
		accept={walls ? `${imageAccept},.mp4` : musicAccept}
		onchange={(event) => {
			accept(Array.from(event.currentTarget.files ?? []));
			event.currentTarget.value = "";
		}} />
	<div class="lib-bar">
		{#if walls}
			<div class="segments" aria-label="按设备筛选">
				{#each groups as item (item.value)}
					<button type="button" class:selected={group === item.value} aria-pressed={group === item.value} onclick={() => { group = item.value; }}>
						{item.text}
						{#if !loading && !loadFailed}
							<span>{item.value === "all" ? active.length : (configuration.wallpapers ?? []).filter((row) => !row.removed && row.device === item.value).length}</span>
						{/if}
					</button>
				{/each}
			</div>
		{:else}
			<label class="search"><Icon name="search" /><input type="search" bind:value={query} aria-label="搜索歌名或歌手" placeholder="搜索歌名或歌手" /></label>
		{/if}
		<div class="lib-actions">
			{#if walls}<button class="plain photos-link" type="button" aria-label="查看相册" onclick={() => void openAlbum()}><Icon name="photo-album" /><span>查看相册</span></button>{/if}
			<button class="plain trash-link" type="button" aria-label="回收站" onclick={() => void open("trash")} disabled={loading || loadFailed}><Icon name="restore" /><span>回收站{recycled.length ? ` (${recycled.length})` : ""}</span></button>
		</div>
	</div>
	<p class="lib-note">
		<Icon name="upload" />
		{walls ? "可拖入多张图片或 MP4，图片自动转为 AVIF。发布后的壁纸图片收录到相册。" : "可拖入多首 MP3、FLAC 或 WAV，点歌名编辑封面和歌手。"}
	</p>
	{#if loading}<div class="lib-empty" role="status">正在读取{label}…</div>
	{:else if loadFailed}
		<div class="lib-empty" role="alert">{issue}<button type="button" class="soft" onclick={() => void load()}>重新读取</button></div>
	{:else}
		{#if pendingPublication || dirty || status || saveState === "conflict" || issue || failures.length || batchProgress}
			<div class="collection-state">
				{#if batchProgress}
					<div class="batch-progress">
						<div class="batch-progress-label" role="status">
							<span>正在导入 {batchProgress.current} / {batchProgress.total} · {batchProgress.fileName}</span>
							<small>已私存 {batchProgress.completed} · 失败 {batchProgress.failed}</small>
						</div>
						<progress aria-label="批量导入进度" max={batchProgress.total} value={batchProgress.completed + batchProgress.failed}></progress>
					</div>
				{/if}
				{#if status}<span role="status">{status}</span>{/if}
				{#if unindexedUploads.length}
					<p class="muted" role="status">{mediaWords.flacSeektableUnavailable} {unindexedUploads.join("、")}</p>
				{/if}
				{#if issue}<span role="alert">{issue}</span>{/if}
				{#if saveState === "conflict"}
					<span role="alert">草稿或站点源文件已更新，当前草稿已保留。</span>
					<button class="soft" type="button" onclick={() => void load()} disabled={busy}>读取最新草稿</button>
					<button class="plain" type="button" onclick={() => void current()} disabled={busy}>使用当前站点配置</button>
				{:else if saveState === "failed"}
					<span role="alert">{apiMessage({ code: session?.error || "NETWORK" })}</span>
					<button class="soft" type="button" onclick={() => void retrySave()} disabled={busy}>重试私存</button>
				{:else if pendingPublication}
					<span>已私存 · 发布后对访客生效</span>
					<button type="button" class="primary" disabled={blocked} onclick={() => { if (session) onpublish(session.detail); }}>发布更改</button>
				{/if}
				{#if failures.length}
					<button class="soft" type="button" disabled={blocked} onclick={() => void upload(failures)}>重试全部失败项（{failures.length}）</button>
				{/if}
				{#each failures as item (item.id)}
					<div class="import-error">
						<span>{item.file.name} · {item.error === "请先私存当前项目再重试" && saveState === "saved" ? "尚未导入，可重试" : item.error}</span>
						<button class="soft" type="button" disabled={blocked} onclick={() => void upload([item])}>重试</button>
						<button class="icon" type="button" aria-label={`关闭 ${item.file.name} 的错误`} onclick={() => { failures = failures.filter(({ id }) => id !== item.id); }}><Icon name="close" /></button>
					</div>
				{/each}
			</div>
		{/if}
		{#if walls}
			<div class:portrait={group === "mobile"} class="wall-grid">
				{#each visibleWalls as row (row.id)}
					<article class:vertical={(row.height ?? 0) > (row.width ?? 0)} class="wall">
						<button class="art" type="button" aria-label={`预览「${row.name}」`} onclick={() => viewWallpaper(row)}>
							{@render art(row, false)}
							<span class="device"><Icon name={row.device === "mobile" ? "cellphone" : "monitor"} />{deviceName(row.device)}</span>
						</button>
						<div class="wall-foot">
							<button class="desc" type="button" onclick={() => viewWallpaper(row)}><b>{row.name}</b><small>{@render wallLabel(row)}</small></button>
							{@render removeItem(row)}
						</div>
					</article>
				{:else}
					<div class="lib-empty"><Icon name="mountain-2" /><span>还没有{group === "all" ? "" : deviceName(group)}壁纸</span><button class="soft" type="button" disabled={blocked} onclick={addFiles}>添加壁纸</button></div>
				{/each}
			</div>
		{:else}
			<div class="card music-panel">
				{#if playing}
					<div class="transport">
						<button class="icon" type="button" aria-label={paused ? "继续播放" : "暂停播放"} onclick={() => { if (playing) void listen(playing); }}><Icon name={paused ? "play" : "pause"} /></button>
						<b>{playing.name}</b>
						<small>{timeLabel(position)}</small>
						<input type="range" aria-label="播放进度" min="0" step="0.1" max={Number.isFinite(duration) ? duration : 0}
							value={position} disabled={!Number.isFinite(duration)}
							oninput={(event) => { audio.currentTime = event.currentTarget.valueAsNumber; }} />
						<small>{timeLabel(duration)}</small>
						<button class="icon" type="button" aria-label="关闭试听" onclick={stopPlaying}><Icon name="close" /></button>
					</div>
				{/if}
				{#each visibleMusic as track (track.id)}
					{@const format = /\.(mp3|flac|wav)(?:[?#].*)?$/iu.exec(track.url)?.[1]?.toUpperCase() ?? ""}
					<article class:listening={playing?.id === track.id} class="song">
						<button class="song-art" type="button" disabled={blocked} aria-label={`编辑「${track.name}」的封面`} onclick={() => editSong(track)}>{@render cover(track, true)}</button>
						<button class="desc" type="button" disabled={blocked} onclick={() => editSong(track)}><b>{track.name}</b><small>{track.artist || "未知歌手"}</small></button>
						<small class="song-format">{format}</small>
						<small class="duration">{timeLabel(lengths[track.id])}</small>
						<button class="icon listen" type="button" aria-label={`${playing?.id === track.id && !paused ? "暂停" : "试听"}「${track.name}」`} onclick={() => void listen(track)}><Icon name={playing?.id === track.id && !paused ? "pause" : "play"} /></button>
						<button class="icon song-edit" type="button" disabled={blocked} aria-label={`编辑「${track.name}」`} onclick={() => editSong(track)}><Icon name="edit" /></button>
						{@render removeItem(track)}
					</article>
				{:else}
					<div class="lib-empty">
						<Icon name="music-2" />
						{#if query}<span>没有找到歌曲</span><button class="soft" type="button" onclick={() => { query = ""; }}>清除搜索</button>
						{:else}<span>还没有歌曲</span><button class="soft" type="button" disabled={blocked} onclick={addFiles}>添加歌曲</button>{/if}
					</div>
				{/each}
			</div>
		{/if}
	{/if}
	<audio bind:this={audio} preload="none" onplay={playbackState} onpause={playbackState} ontimeupdate={playbackState} onloadedmetadata={playbackState} onended={playbackState}></audio>

	<dialog bind:this={modal} class="collection-dialog" aria-labelledby="collection-dialog-title"
		onclose={() => { clearLyricsPreview(); dialog = null; queuedFiles = []; }}
		oncancel={(event) => {
			if ((busy || paletteBusy) && dialog === "track") event.preventDefault();
			else clearLyricsPreview();
		}}>
		{#if dialog}
			<header>
				<h2 id="collection-dialog-title">{dialog === "track" ? "编辑歌曲" : dialog === "wallpaper" ? selected?.name : dialog === "trash" ? "回收站" : dialog === "album" ? "自动相册" : "选择壁纸分组"}</h2>
				<button class="icon" type="button" aria-label="关闭" onclick={close} disabled={(busy || paletteBusy) && dialog === "track"}><Icon name="close" /></button>
			</header>
			<div class="collection-dialog-body">
				{#if dialog === "wallpaper" && selected}
					<div class="wall-full">{@render art(selected, true)}</div>
					<div class="wall-info">
						<span>{deviceName(selected.device)} · {@render wallLabel(selected)}</span>
						{#if selected.kind === "image"}
							<button type="button" class="soft" onclick={() => { if (selected) void download(selected); }}><Icon name="download" />保存 AVIF</button>
							{#if href(selected.original)}<a href={href(selected.original)} target="_blank" rel="noopener">打开原图</a>{/if}
							{#if issue}<span role="alert">{issue}</span>{/if}
						{/if}
					</div>
				{:else if dialog === "track" && trackEdits}
					<div class="song-cover">
						<div id="coverDraft">{@render cover(trackEdits, false)}</div>
						<div>
							<input class="collection-file" type="file" bind:this={coverInput} accept={imageAccept}
								onchange={(event) => {
									const file = event.currentTarget.files?.[0];
									if (file) void addCover({ id: crypto.randomUUID(), device: "desktop", error: "", file });
									event.currentTarget.value = "";
								}} />
							<button class="soft" type="button" disabled={blocked} onclick={() => coverInput?.click()}><Icon name="photo-album" />{trackEdits.cover ? "更换封面" : "添加封面"}</button>
							{#if busy && !lyricsUploading}<small role="status">正在转换封面…</small>
							{:else if coverFailure}
								<small role="alert">{coverFailure}</small>
								<button type="button" class="plain" onclick={() => { if (coverAttempt) void addCover(coverAttempt); }}>重试</button>
							{:else if coverReceipt}<small>AVIF · {Math.ceil(coverReceipt.size / 1024)} KB</small>{/if}
						</div>
					</div>
					<form id="collection-song-form" onsubmit={(event) => { event.preventDefault(); saveSong(); }}>
						{#if coverKey}
							{@render musicPaletteControls(trackPalette, sharesCover, paletteBusy, blocked, paletteFailure, () => void regeneratePalette(), updateTrackPalette)}
						{/if}
						<label>歌名<input required maxlength="300" bind:value={trackEdits.name} disabled={busy} /></label>
						<label>歌手<input maxlength="300" bind:value={trackEdits.artist} disabled={busy} /></label>
						<label>{lyricsWords.mode}
							<select value={lyricsMode} disabled={busy}
								onchange={(event) => selectLyricsMode(event.currentTarget.value as MusicLyricsMode)}>
								{#each Object.entries(lyricsWords.modes) as [value, label] (value)}
									<option {value}>{label}</option>
								{/each}
							</select>
						</label>
						{#if lyricsMode === "file"}
							<label>{lyricsWords.address}
								<input value={lyricsDraft.file} disabled={busy}
									oninput={(event) => setLyrics("file", event.currentTarget.value)} />
							</label>
							<input class="collection-file" type="file" accept=".lrc,.txt" bind:this={lyricsInput}
								onchange={(event) => {
									const file = event.currentTarget.files?.[0];
									if (file) void uploadLyrics(file);
									event.currentTarget.value = "";
								}} />
							<div class="collection-lyrics-actions">
								<button class="soft" type="button" disabled={blocked} onclick={() => lyricsInput?.click()}>
									{lyricsUploading ? "正在上传歌词…" : "上传歌词"}
								</button>
								<button class="soft" type="button" disabled={busy || lyricsLoading || !lyricsDraft.file.trim()}
									onclick={() => void viewLyrics()}>{lyricsLoading ? configurationWords.loading : lyricsWords.view}</button>
							</div>
							{#if lyricsUploadError}<small class="error" role="alert">{lyricsUploadError}</small>{/if}
							{#if lyricsMessage}<small class="muted" role="status">{lyricsMessage}</small>{/if}
							{#if lyricsError}<small class="error" role="alert">{lyricsError}</small>{/if}
							{#if lyricsPreview}
								{@render lyricsSummary(lyricsPreview)}
								{#if lyricsPreview.lineCount}
									<pre class="collection-lyrics-preview" aria-label={lyricsWords.preview}>{lyricsPreview.lines.map(({ time, text, translation }) =>
										`[${lyricsTime(time)}] ${text}` + (translation ? `\n             ${translation}` : ""),
									).join("\n")}</pre>
								{/if}
							{/if}
						{:else if lyricsMode === "inline"}
							<label>{lyricsWords.modes.inline}
								<textarea rows="5" maxlength="262144" value={lyricsDraft.inline} disabled={busy}
									oninput={(event) => setLyrics("inline", event.currentTarget.value)}></textarea>
							</label>
							{@render lyricsSummary(summarizeMusicLyrics(lyricsDraft.inline))}
						{/if}
						{#if songSaveError}<small class="error" role="alert">{songSaveError}</small>{/if}
					</form>
				{:else if dialog === "trash"}
					<p class="bin-help">恢复的项目将在发布后重新显示。历史文件仍会保留。</p>
					{#each recycled as row (row.id)}
						<div class="bin-row">
							<div class="bin-thumb">
								{#if walls}{@render art(row as Wallpaper, false)}
								{:else}{@render cover(row as Track, true)}{/if}
							</div>
							<span class="desc"><b>{row.name}</b><small>{walls ? deviceName((row as Wallpaper).device) : (row as Track).artist || "未知歌手"}</small></span>
							<button type="button" class="soft" disabled={blocked} onclick={() => void setRemoved(row, false)}>恢复</button>
						</div>
					{:else}<p class="lib-empty">回收站是空的</p>{/each}
				{:else if dialog === "album"}
					{#if albumLoading}<p role="status">正在读取公开相册…</p>
					{:else if albumError}<p role="alert">{albumError}</p>
					{:else if !album?.verified}<p>暂无已核验的公开相册版本。</p>
					{:else}
						<div class="collection-album">
							{#each album.photos as photo (photo.src)}
								<figure>
									{#if href(photo.src)}<img src={href(photo.src)} alt="" loading="lazy" />{/if}
									<figcaption>{photo.sources.join(" · ")}</figcaption>
								</figure>
							{:else}<p>暂无公开图片。</p>{/each}
						</div>
					{/if}
				{:else if dialog === "device"}
					<div class="segments">
						{#each groups.slice(1) as item (item.value)}
							<button type="button" class:selected={uploadDevice === item.value} aria-pressed={uploadDevice === item.value} onclick={() => { uploadDevice = item.value as Device; }}>{item.text}</button>
						{/each}
					</div>
				{/if}
			</div>
			<footer>
				{#if dialog === "track"}
					<button type="button" class="plain" disabled={busy} onclick={close}>取消</button>
					<button type="submit" form="collection-song-form" class="primary" disabled={blocked || !trackEdits?.name.trim()}><Icon name="check" />保存</button>
				{:else if dialog === "device"}
					<button type="button" class="plain" onclick={close}>取消</button>
					<button type="button" class="primary" onclick={() => { enqueue(queuedFiles, uploadDevice); close(); }}>添加壁纸</button>
				{:else if dialog === "album" && albumHref}
					<a class="primary" href={albumHref} target="_blank" rel="noopener">打开博客相册</a>
				{:else}
					<button type="button" class="soft" onclick={close}>完成</button>
				{/if}
			</footer>
		{/if}
	</dialog>
</section>

{#snippet lyricsSummary(summary: ReturnType<typeof summarizeMusicLyrics>)}
	<small class={summary.formatIssue ? "error" : "muted"} role="status">
		{#if summary.formatIssue}
			{lyricsWords.invalid}
		{:else if summary.startTime !== null && summary.endTime !== null}
			{lyricsWords.summary(summary.lineCount, summary.hasTranslation)}
			· {lyricsTime(summary.startTime)} – {lyricsTime(summary.endTime)}
			{#if summary.instrumental} · {lyricsWords.modes.instrumental}{/if}
		{:else}
			{lyricsWords.empty}
		{/if}
	</small>
{/snippet}
