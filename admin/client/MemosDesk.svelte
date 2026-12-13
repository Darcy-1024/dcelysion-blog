<script lang="ts">
import { onMount } from "svelte";
import {
	type DeskMemo,
	type MemoHistory,
	type MemoImageType,
	memoImageCount,
	memoImageLimit,
	memoImageTypes,
	memoImagesLimit,
	memoTextLimit,
} from "../shared/memos.js";
import MemosEmbed from "./MemosEmbed.svelte";
import { deskWords as words } from "./memos-words.js";

export let onexpired: () => void = () => {};
const endpoint = "/api/memos/desk";
type Picture = { id: string; name: string; type: MemoImageType; url: string; size: number };
type Result<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

let history: DeskMemo[] | undefined;
let content = "";
let images: Picture[] = [];
let cursor = "";
let archive = false;
let loading = false;
let sending = false;
let reading = false;
let failure = "";
let historyError = "";
let feedback = "";
let fallback = false;
let backup: MemosEmbed | undefined;
let picker: HTMLInputElement;
let attempt: string | undefined;
let uncertain = false;
let disposed = false;

export function canLeave() {
	return (
		!sending &&
		!reading &&
		(!content && !images.length || window.confirm(words.leaveDraft)) &&
		(!fallback || !backup || backup.canLeave())
	);
}

class DeskError extends Error {
	code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

async function request<T>(path: string, input?: unknown): Promise<T> {
	let result: Result<T>;
	try {
		const response = await fetch(path, {
			cache: "no-store",
			credentials: "same-origin",
			...(input ? {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(input),
			} : {}),
		});
		if (response.status === 401) onexpired();
		result = await response.json() as Result<T>;
	} catch {
		throw new DeskError(
			input ? "MEMOS_WRITE_UNKNOWN" : "MEMOS_UNAVAILABLE",
			input ? words.unknown : words.unavailable,
		);
	}
	if (!result.ok) throw new DeskError(result.error.code, result.error.message);
	return result.data;
}

async function load(next = "", archived = archive) {
	if (loading) return;
	loading = true;
	historyError = "";
	try {
		const query = new URLSearchParams({
			...(next ? { cursor: next } : {}),
			...(archived ? { archived: "1" } : {}),
		});
		const response = await request<MemoHistory>(`${endpoint}?${query}`);
		if (disposed) return;
		history = next
			? [...new Map([...(history ?? []), ...response.items].map((item) => [item.id, item])).values()]
			: response.items;
		cursor = response.cursor;
	} catch (cause) {
		if (disposed) return;
		historyError = cause instanceof DeskError ? cause.message : words.unavailable;
	} finally {
		loading = false;
	}
}

function changeArchive(next: boolean) {
	if (archive === next) return;
	archive = next;
	history = undefined;
	cursor = "";
	void load();
}

function dataURL(file: File) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = reject;
		reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject();
		reader.readAsDataURL(file);
	});
}

function changed() {
	failure = "";
	feedback = "";
}

async function addFiles(files: FileList | File[]) {
	if (sending || reading || uncertain || !files.length) return;
	reading = true;
	changed();
	try {
		for (const file of files) {
			const type = file.type as MemoImageType;
			if (
				!memoImageTypes.includes(type) ||
				file.size > memoImageLimit ||
				!file.size ||
				images.length >= memoImageCount ||
				images.reduce((size, item) => size + item.size, 0) + file.size > memoImagesLimit
			) {
				failure = words.imageLimits;
				continue;
			}
			try {
				const url = await dataURL(file);
				if (disposed) return;
				images = [...images, { id: crypto.randomUUID(), name: file.name, type, url, size: file.size }];
			} catch {
				failure = words.imageRead;
			}
		}
	} finally {
		reading = false;
	}
}

async function send() {
	if (sending || reading || (!content.trim() && !images.length)) return;
	sending = true;
	failure = feedback = "";
	attempt ??= crypto.randomUUID().replaceAll("-", "");
	try {
		await request<DeskMemo>(endpoint, {
			id: attempt,
			content,
			images: images.map(({ type, url }) => ({ type, content: url.slice(url.indexOf(",") + 1) })),
		});
		if (disposed) return;
		content = "";
		images = [];
		attempt = undefined;
		uncertain = false;
		archive = false;
		feedback = words.sent;
		await load();
	} catch (cause) {
		if (disposed) return;
		failure = cause instanceof DeskError ? cause.message : words.unknown;
		if (!(cause instanceof DeskError) || ["MEMOS_WRITE_UNKNOWN", "MEMOS_UNAVAILABLE", "UNAUTHORIZED"].includes(cause.code))
			uncertain = true;
	} finally {
		sending = false;
	}
}

function onPaste(event: ClipboardEvent) {
	if (event.clipboardData?.files.length) void addFiles(event.clipboardData.files);
}

function onDrop(event: DragEvent) {
	event.preventDefault();
	if (event.dataTransfer?.files.length) void addFiles(event.dataTransfer.files);
}

const date = (value: string) =>
	new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
onMount(() => {
	void load();
	return () => { disposed = true; };
});
</script>

<section class="memos-desk">
	<section class="card secondary">
		<div class="head"><h2>{words.compose}</h2></div>
		<form onsubmit={(event) => { event.preventDefault(); void send(); }}>
			<textarea
				rows="4"
				aria-label={words.compose}
				placeholder={words.placeholder}
				maxlength={memoTextLimit}
				readOnly={sending || uncertain}
				bind:value={content}
				oninput={changed}
				onpaste={onPaste}
				ondragover={(event) => event.preventDefault()}
				ondrop={onDrop}
			></textarea>
			{#if images.length}
				<div class="pictures">
					{#each images as picture (picture.id)}
						<div>
							<img src={picture.url} alt={picture.name} />
							<button type="button" class="btn plain" disabled={sending || uncertain} aria-label={`${words.remove} ${picture.name}`} onclick={() => { images = images.filter(({ id }) => id !== picture.id); changed(); }}>{words.remove}</button>
						</div>
					{/each}
				</div>
			{/if}
			<input type="file" accept={memoImageTypes.join(",")} multiple hidden bind:this={picker} onchange={() => { if (picker.files) void addFiles([...picker.files]); picker.value = ""; }} />
			{#if failure}<p role="alert" class="feedback error">{failure}</p>{/if}
			{#if feedback}<p role="status" class="notice">{feedback}</p>{/if}
			<div class="actions">
				<button type="button" class="btn soft" disabled={reading || sending || uncertain} onclick={() => picker.click()}>{reading ? words.reading : words.attach}</button>
				<button type="submit" class="btn primary" disabled={reading || sending || loading || history === undefined || (!content.trim() && !images.length)}>{sending ? words.sending : uncertain ? words.reconcile : words.send}</button>
				<small>{words.audience}</small>
			</div>
		</form>
	</section>

	<section class="card secondary" aria-busy={loading}>
		<div class="head history-head">
			<h2>{words.history}</h2>
			<div class="segments" role="group" aria-label={words.history}>
				<button class:selected={!archive} aria-pressed={!archive} disabled={loading || sending} onclick={() => changeArchive(false)}>{words.current}</button>
				<button class:selected={archive} aria-pressed={archive} disabled={loading || sending} onclick={() => changeArchive(true)}>{words.archive}</button>
			</div>
			<button class="btn plain" disabled={loading || sending} onclick={() => void load()}>{words.refresh}</button>
		</div>
		{#if historyError}<p role="alert" class="feedback error">{historyError}</p>{/if}
		{#if loading}<p class="entry" role="status">{words.loading}</p>{/if}
		{#if history?.length === 0 && !loading && !historyError}<p class="entry">{words.empty}</p>{/if}
		{#each history ?? [] as item (item.id)}
			<article class="entry">
				<small>{date(item.created)} · {words[item.visibility]}</small>
				{#if item.content}<p class="memo-text">{item.content}</p>{/if}
				{#if item.images.length}
					<div class="pictures">
						{#each item.images as image (image.id)}
							<img loading="lazy" src={`${endpoint}?${new URLSearchParams({ memo: item.id, image: image.id })}`} alt={image.filename} />
						{/each}
					</div>
				{/if}
			</article>
		{/each}
		{#if cursor}<button class="btn soft more" disabled={loading} onclick={() => void load(cursor)}>{words.more}</button>{/if}
	</section>

	<button class="btn plain backup" aria-expanded={fallback} onclick={() => { if (!backup || backup.canLeave()) fallback = !fallback; }}>{fallback ? words.closeFallback : words.fallback}</button>
	{#if fallback}<MemosEmbed bind:this={backup} {onexpired} />{/if}
</section>

<style>
.memos-desk { display: grid; gap: 1rem; min-width: 0; }
form { padding: 0 1rem 1rem; }
textarea { width: 100%; resize: vertical; min-height: 8rem; font: inherit; }
.actions { flex-wrap: wrap; }
.actions small { color: var(--muted); flex-basis: 100%; }
.history-head { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
.history-head h2 { margin-right: auto; }
.pictures { display: flex; flex-wrap: wrap; align-items: flex-start; gap: .6rem; margin: .6rem 0; }
.pictures > div { display: grid; justify-items: center; }
.pictures img { width: clamp(5rem, 20vw, 10rem); height: auto; aspect-ratio: 4 / 3; object-fit: cover; border-radius: .6rem; }
.memo-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.more { margin: .8rem 1rem; width: fit-content; }
.backup { justify-self: start; }
@media (max-width: 600px) {
	textarea { font-size: 16px; }
	button { min-height: 44px; }
}
</style>
