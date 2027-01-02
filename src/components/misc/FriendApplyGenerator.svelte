<script lang="ts">
import { onDestroy } from "svelte";

export interface FriendApplyGeneratorTexts {
	generatorTitle: string;
	generatorDesc: string;
	fieldTitle: string;
	fieldTitlePlaceholder: string;
	fieldSiteUrl: string;
	fieldSiteUrlPlaceholder: string;
	fieldImgUrl: string;
	fieldImgUrlPlaceholder: string;
	fieldDesc: string;
	fieldDescPlaceholder: string;
	fieldFeed: string;
	fieldFeedPlaceholder: string;
	fieldFeedHint: string;
	fieldTags: string;
	fieldTagsPlaceholder: string;
	optional: string;
	previewTitle: string;
	previewDefaultTitle: string;
	previewDefaultDesc: string;
	previewAvatarFallback: string;
	previewFeedActive: string;
	outputTitle: string;
	showMessage: string;
	hideMessage: string;
	copy: string;
	copied: string;
	copySelectFallback: string;
	clear: string;
	validationRequired: string;
	validationUrl: string;
	commentLabelName: string;
	commentLabelDesc: string;
	commentLabelUrl: string;
	commentLabelAvatar: string;
	commentLabelFeed: string;
	commentLabelTags: string;
}

interface Props {
	texts: FriendApplyGeneratorTexts;
}

const { texts }: Props = $props();

let title = $state("");
let siteurl = $state("");
let imgurl = $state("");
let desc = $state("");
let feed = $state("");
let tagsInput = $state("");

let failedAvatarUrl = $state("");
let showMessagePreview = $state(false);
let showValidation = $state(false);
let validationMessage = $state("");
let copied = $state(false);
let hasCopiedMessage = $state(false);
let copyFallbackNotice = $state("");
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let fallbackRafId: number | undefined;

let rootEl: HTMLElement | undefined;
let titleEl: HTMLInputElement | undefined;
let siteUrlEl: HTMLInputElement | undefined;
let imgUrlEl: HTMLInputElement | undefined;
let descEl: HTMLInputElement | undefined;
let feedEl: HTMLInputElement | undefined;
let codeEl: HTMLElement | undefined;

function isValidHttpUrl(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return false;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function parseTags(raw: string): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const part of raw.split(/[,，、]/)) {
		const tag = part.trim();
		if (tag && !seen.has(tag)) {
			seen.add(tag);
			result.push(tag);
		}
	}
	return result;
}

const trimmedTitle = $derived(title.trim());
const trimmedSiteUrl = $derived(siteurl.trim());
const trimmedImgUrl = $derived(imgurl.trim());
const trimmedDesc = $derived(desc.trim());
const trimmedFeed = $derived(feed.trim());
const parsedTags = $derived(parseTags(tagsInput));

const hasValidSiteUrl = $derived(isValidHttpUrl(trimmedSiteUrl));
const hasValidImgUrl = $derived(isValidHttpUrl(trimmedImgUrl));
const hasValidFeedUrl = $derived(
	trimmedFeed.length === 0 || isValidHttpUrl(trimmedFeed),
);
const showAvatarImage = $derived(
	hasValidImgUrl && failedAvatarUrl !== trimmedImgUrl,
);
const avatarLoadFailed = $derived(
	hasValidImgUrl && failedAvatarUrl === trimmedImgUrl,
);

const previewTitle = $derived(trimmedTitle || texts.previewDefaultTitle);
const previewDesc = $derived(trimmedDesc || texts.previewDefaultDesc);
const avatarInitial = $derived.by(() => {
	const firstChar = Array.from(trimmedTitle)[0];
	return firstChar ? firstChar.toUpperCase() : "";
});

const hasAnyInput = $derived(
	Boolean(
		trimmedTitle ||
			trimmedSiteUrl ||
			trimmedImgUrl ||
			trimmedDesc ||
			trimmedFeed ||
			tagsInput.trim(),
	),
);

const isFormReady = $derived(
	Boolean(
		trimmedTitle &&
			hasValidSiteUrl &&
			hasValidImgUrl &&
			trimmedDesc &&
			hasValidFeedUrl,
	),
);

const titleMissing = $derived(showValidation && !trimmedTitle);
const siteUrlInvalid = $derived(showValidation && !hasValidSiteUrl);
const imgUrlInvalid = $derived(showValidation && !hasValidImgUrl);
const descMissing = $derived(showValidation && !trimmedDesc);
const feedInvalid = $derived(showValidation && !hasValidFeedUrl);

const commentOutput = $derived.by(() => {
	const lines = [
		`${texts.commentLabelName}：${trimmedTitle || texts.previewDefaultTitle}`,
		`${texts.commentLabelDesc}：${trimmedDesc || texts.previewDefaultDesc}`,
		`${texts.commentLabelUrl}：${trimmedSiteUrl || texts.fieldSiteUrlPlaceholder}`,
		`${texts.commentLabelAvatar}：${trimmedImgUrl || texts.fieldImgUrlPlaceholder}`,
	];
	if (trimmedFeed) {
		lines.push(`${texts.commentLabelFeed}：${trimmedFeed}`);
	}
	if (parsedTags.length > 0) {
		lines.push(`${texts.commentLabelTags}：${parsedTags.join(", ")}`);
	}
	return lines.join("\n");
});

function clearCopyFeedback(): void {
	if (copyTimer) {
		clearTimeout(copyTimer);
		copyTimer = undefined;
	}
	copied = false;
	copyFallbackNotice = "";
}

function resetValidationOnEdit(): void {
	if (showValidation && !validationMessage) return;
	if (
		trimmedTitle &&
		hasValidSiteUrl &&
		hasValidImgUrl &&
		trimmedDesc &&
		hasValidFeedUrl
	) {
		showValidation = false;
		validationMessage = "";
	}
}

function validateForm(): boolean {
	if (!trimmedTitle || !trimmedSiteUrl || !trimmedImgUrl || !trimmedDesc) {
		showValidation = true;
		validationMessage = texts.validationRequired;
		if (!trimmedTitle) titleEl?.focus();
		else if (!trimmedSiteUrl) siteUrlEl?.focus();
		else if (!trimmedImgUrl) imgUrlEl?.focus();
		else if (!trimmedDesc) descEl?.focus();
		return false;
	}

	if (!hasValidSiteUrl || !hasValidImgUrl || !hasValidFeedUrl) {
		showValidation = true;
		validationMessage = texts.validationUrl;
		if (!hasValidSiteUrl) siteUrlEl?.focus();
		else if (!hasValidImgUrl) imgUrlEl?.focus();
		else if (!hasValidFeedUrl) feedEl?.focus();
		return false;
	}

	showValidation = false;
	validationMessage = "";
	return true;
}

function legacyTextareaCopy(text: string): boolean {
	const textarea = document.createElement("textarea");
	textarea.value = text;
	textarea.setAttribute("readonly", "");
	textarea.style.position = "fixed";
	textarea.style.top = "-9999px";
	textarea.style.opacity = "0";
	document.body.appendChild(textarea);
	textarea.select();
	textarea.setSelectionRange(0, text.length);

	let ok = false;
	try {
		const legacyCommand = Reflect.get(document, "execCommand");
		if (typeof legacyCommand === "function") {
			ok = Boolean(legacyCommand.call(document, "copy"));
		}
	} catch {
		ok = false;
	} finally {
		textarea.remove();
	}
	return ok;
}

async function copyTextSafely(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// 降级到传统选中复制路径
	}
	return legacyTextareaCopy(text);
}

async function handleCopy(): Promise<void> {
	clearCopyFeedback();
	if (!validateForm()) return;

	const ok = await copyTextSafely(commentOutput);
	if (ok) {
		copied = true;
		hasCopiedMessage = true;
		copyTimer = setTimeout(() => {
			copied = false;
			copyTimer = undefined;
		}, 2000);
		return;
	}

	showMessagePreview = true;
	if (fallbackRafId !== undefined) {
		cancelAnimationFrame(fallbackRafId);
	}
	fallbackRafId = requestAnimationFrame(() => {
		fallbackRafId = undefined;
		if (!rootEl?.isConnected || !codeEl) return;
		const selection = window.getSelection();
		if (selection) {
			const range = document.createRange();
			range.selectNodeContents(codeEl);
			selection.removeAllRanges();
			selection.addRange(range);
		}
	});
	copyFallbackNotice = texts.copySelectFallback;
}

function handleClear(): void {
	title = "";
	siteurl = "";
	imgurl = "";
	desc = "";
	feed = "";
	tagsInput = "";
	failedAvatarUrl = "";
	showValidation = false;
	validationMessage = "";
	hasCopiedMessage = false;
	clearCopyFeedback();
}

$effect(() => {
	if (!rootEl) return;
	rootEl.dispatchEvent(
		new CustomEvent("friend-apply:state", {
			bubbles: true,
			detail: {
				hasAnyInput,
				formReady: isFormReady,
				copiedMessage: hasCopiedMessage && isFormReady,
			},
		}),
	);
});

onDestroy(() => {
	if (copyTimer) {
		clearTimeout(copyTimer);
		copyTimer = undefined;
	}
	if (fallbackRafId !== undefined) {
		cancelAnimationFrame(fallbackRafId);
		fallbackRafId = undefined;
	}
});
</script>

<section
	bind:this={rootEl}
	id="friend-apply-generator"
	class="friend-generator relative w-full h-full flex flex-col"
	aria-label={texts.generatorTitle}
>
	<!-- 实时同款卡片预览（与左侧本站名片镜像对齐） -->
	<div class="mb-5">
		{#snippet previewCardContent()}
			<div class="absolute inset-0 bg-(--primary) opacity-0 group-hover:opacity-5 transition-opacity duration-300 pointer-events-none"></div>
			<span
				class="friend-apply-card-badge transition-opacity duration-200"
				class:group-hover:opacity-0={hasValidSiteUrl}
			>
				{texts.previewTitle}
			</span>
			{#if hasValidSiteUrl}
				<svg
					aria-hidden="true"
					class="absolute top-2.5 right-2.5 w-4 h-4 text-(--primary) opacity-0 -translate-x-1.5 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-300"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M7 17 17 7" />
					<path d="M7 7h10v10" />
				</svg>
			{/if}

			<div class="relative w-16 h-16 shrink-0 rounded-xl overflow-hidden bg-zinc-100 dark:bg-zinc-800 border border-black/5 dark:border-white/5 group-hover:scale-105 transition-transform duration-300">
				{#if showAvatarImage}
					<img
						src={trimmedImgUrl}
						alt={previewTitle}
						class="w-full h-full object-cover"
						referrerpolicy="no-referrer"
						onerror={() => {
							failedAvatarUrl = trimmedImgUrl;
						}}
					/>
				{:else}
					<div class="w-full h-full flex items-center justify-center bg-(--primary)/10 text-(--primary) font-bold text-xl select-none">
						{#if avatarInitial}
							<span>{avatarInitial}</span>
						{:else}
							<svg
								aria-hidden="true"
								class="w-6 h-6"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<circle cx="12" cy="12" r="9" />
								<path d="M3.6 9h16.8" />
								<path d="M3.6 15h16.8" />
								<path d="M11.5 3a17 17 0 0 0 0 18" />
								<path d="M12.5 3a17 17 0 0 1 0 18" />
							</svg>
						{/if}
					</div>
				{/if}
			</div>

			<div class="grow min-w-0 flex flex-col justify-center gap-0.5">
				<div
					class="font-bold text-base leading-snug transition-colors truncate pr-14"
					class:text-neutral-900={Boolean(trimmedTitle)}
					class:dark:text-neutral-100={Boolean(trimmedTitle)}
					class:group-hover:text-(--primary)={Boolean(trimmedTitle)}
					class:text-neutral-400={!trimmedTitle}
					class:dark:text-neutral-500={!trimmedTitle}
				>
					{previewTitle}
				</div>

				<div
					class="text-sm line-clamp-1"
					class:text-neutral-500={Boolean(trimmedDesc)}
					class:dark:text-neutral-400={Boolean(trimmedDesc)}
					class:text-neutral-400={!trimmedDesc}
					class:dark:text-neutral-500={!trimmedDesc}
					title={previewDesc}
				>
					{previewDesc}
				</div>

				<div class="flex flex-wrap gap-1 mt-1">
					{#if parsedTags.length > 0}
						{#each parsedTags.slice(0, 3) as tag (tag)}
							<span class="text-[0.65rem] px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400 transition-colors duration-300">
								{tag}
							</span>
						{/each}
					{:else}
						<span class="text-[0.65rem] px-1.5 py-0.5 rounded border border-dashed border-(--line-divider) text-neutral-400 dark:text-neutral-500 opacity-75">
							Blog
						</span>
					{/if}
				</div>
			</div>
		{/snippet}

		{#if hasValidSiteUrl}
			<a
				href={trimmedSiteUrl}
				target="_blank"
				rel="noopener noreferrer"
				class="friend-card friend-apply-mirror-card no-underline! group flex items-center gap-3 p-2.5 rounded-xl border border-(--line-divider) hover:border-(--primary)/40 transition-all duration-300 hover:shadow-[0_0_0_1px_color-mix(in_oklch,var(--primary)_18%,transparent),0_6px_20px_-6px_color-mix(in_oklch,var(--primary)_28%,transparent)] relative overflow-hidden"
			>
				{@render previewCardContent()}
			</a>
		{:else}
			<div class="friend-card friend-apply-mirror-card group flex items-center gap-3 p-2.5 rounded-xl border border-(--line-divider) hover:border-(--primary)/40 transition-all duration-300 relative overflow-hidden">
				{@render previewCardContent()}
			</div>
		{/if}

		{#if avatarLoadFailed}
			<div class="mt-2 text-[0.72rem] text-amber-600 dark:text-amber-400 leading-normal">
				{texts.previewAvatarFallback}
			</div>
		{:else if trimmedFeed && hasValidFeedUrl}
			<div class="mt-2 text-[0.72rem] text-neutral-500 dark:text-neutral-400 leading-normal">
				{texts.previewFeedActive}
			</div>
		{/if}
	</div>

	<!-- 舒展表单区：短字段并排，URL 与描述独占整行不截断 -->
	<form
		class="space-y-3.5 flex-1"
		onsubmit={(event) => {
			event.preventDefault();
			void handleCopy();
		}}
		novalidate
	>
		<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
			<div class="space-y-1.5">
				<label
					for="friend-gen-title"
					class="flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
				>
					<span>{texts.fieldTitle}</span>
					<span class="text-rose-500/90 dark:text-rose-400 font-semibold leading-none" aria-hidden="true">*</span>
				</label>
				<input
					id="friend-gen-title"
					bind:this={titleEl}
					bind:value={title}
					oninput={resetValidationOnEdit}
					type="text"
					required
					aria-invalid={titleMissing ? "true" : undefined}
					aria-describedby={validationMessage ? "friend-gen-validation" : undefined}
					placeholder={texts.fieldTitlePlaceholder}
					class="friend-gen-input"
					class:is-invalid={titleMissing}
				/>
			</div>

			<div class="space-y-1.5">
				<label
					for="friend-gen-tags"
					class="flex items-center justify-between gap-2 text-xs font-medium text-neutral-600 dark:text-neutral-300"
				>
					<span>{texts.fieldTags}</span>
					<span class="text-[0.68rem] font-normal text-neutral-400 dark:text-neutral-500">
						{texts.optional}
					</span>
				</label>
				<input
					id="friend-gen-tags"
					bind:value={tagsInput}
					type="text"
					placeholder={texts.fieldTagsPlaceholder}
					class="friend-gen-input"
				/>
			</div>
		</div>

		<div class="space-y-1.5">
			<label
				for="friend-gen-siteurl"
				class="flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
			>
				<span>{texts.fieldSiteUrl}</span>
				<span class="text-rose-500/90 dark:text-rose-400 font-semibold leading-none" aria-hidden="true">*</span>
			</label>
			<input
				id="friend-gen-siteurl"
				bind:this={siteUrlEl}
				bind:value={siteurl}
				oninput={resetValidationOnEdit}
				type="url"
				required
				aria-invalid={siteUrlInvalid ? "true" : undefined}
				aria-describedby={validationMessage ? "friend-gen-validation" : undefined}
				placeholder={texts.fieldSiteUrlPlaceholder}
				class="friend-gen-input"
				class:is-invalid={siteUrlInvalid}
			/>
		</div>

		<div class="space-y-1.5">
			<label
				for="friend-gen-imgurl"
				class="flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
			>
				<span>{texts.fieldImgUrl}</span>
				<span class="text-rose-500/90 dark:text-rose-400 font-semibold leading-none" aria-hidden="true">*</span>
			</label>
			<input
				id="friend-gen-imgurl"
				bind:this={imgUrlEl}
				bind:value={imgurl}
				oninput={resetValidationOnEdit}
				type="url"
				required
				aria-invalid={imgUrlInvalid ? "true" : undefined}
				aria-describedby={validationMessage ? "friend-gen-validation" : undefined}
				placeholder={texts.fieldImgUrlPlaceholder}
				class="friend-gen-input"
				class:is-invalid={imgUrlInvalid}
			/>
		</div>

		<div class="space-y-1.5">
			<label
				for="friend-gen-desc"
				class="flex items-center gap-1 text-xs font-medium text-neutral-600 dark:text-neutral-300"
			>
				<span>{texts.fieldDesc}</span>
				<span class="text-rose-500/90 dark:text-rose-400 font-semibold leading-none" aria-hidden="true">*</span>
			</label>
			<input
				id="friend-gen-desc"
				bind:this={descEl}
				bind:value={desc}
				oninput={resetValidationOnEdit}
				type="text"
				required
				aria-invalid={descMissing ? "true" : undefined}
				aria-describedby={validationMessage ? "friend-gen-validation" : undefined}
				placeholder={texts.fieldDescPlaceholder}
				class="friend-gen-input"
				class:is-invalid={descMissing}
			/>
		</div>

		<div class="space-y-1.5">
			<label
				for="friend-gen-feed"
				class="flex items-center justify-between gap-2 text-xs font-medium text-neutral-600 dark:text-neutral-300"
			>
				<span>{texts.fieldFeed}</span>
				<span class="text-[0.68rem] font-normal text-neutral-400 dark:text-neutral-500">
					{texts.optional}
				</span>
			</label>
			<input
				id="friend-gen-feed"
				bind:this={feedEl}
				bind:value={feed}
				oninput={resetValidationOnEdit}
				type="url"
				aria-invalid={feedInvalid ? "true" : undefined}
				aria-describedby={[
					texts.fieldFeedHint ? "friend-gen-feed-hint" : "",
					validationMessage ? "friend-gen-validation" : "",
				]
					.filter(Boolean)
					.join(" ") || undefined}
				placeholder={texts.fieldFeedPlaceholder}
				class="friend-gen-input"
				class:is-invalid={feedInvalid}
			/>
			{#if texts.fieldFeedHint}
				<p
					id="friend-gen-feed-hint"
					class="text-[0.72rem] text-neutral-500 dark:text-neutral-400 leading-normal"
				>
					{texts.fieldFeedHint}
				</p>
			{/if}
		</div>
	</form>

	<!-- 底部简洁操作栏 + 按需展开留言原文 -->
	<div class="mt-5 pt-4 border-t border-(--line-divider)">
		<div class="flex flex-wrap items-center justify-between gap-2.5">
			<button
				type="button"
				class="friend-gen-toggle-btn"
				aria-expanded={showMessagePreview}
				onclick={() => {
					showMessagePreview = !showMessagePreview;
				}}
			>
				<span>{showMessagePreview ? texts.hideMessage : texts.showMessage}</span>
				<svg
					aria-hidden="true"
					class="w-3.5 h-3.5 transition-transform duration-200"
					class:rotate-180={showMessagePreview}
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="m6 9 6 6 6-6" />
				</svg>
			</button>

			<div class="flex flex-wrap items-center gap-2">
				{#if hasCopiedMessage}
					<a
						href="#comment"
						data-no-swup
						class="friend-gen-jump-pill no-underline!"
					>
						<span>前往留言区</span>
						<svg
							aria-hidden="true"
							class="w-3.5 h-3.5"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M12 5v14" />
							<path d="m19 12-7 7-7-7" />
						</svg>
					</a>
				{/if}
				<button
					type="button"
					class="friend-gen-clear-btn"
					disabled={!hasAnyInput}
					onclick={handleClear}
				>
					{texts.clear}
				</button>
				<button
					type="button"
					class="friend-gen-copy-btn"
					class:is-copied={copied}
					onclick={() => void handleCopy()}
				>
					{#if copied}
						<svg
							aria-hidden="true"
							class="w-3.5 h-3.5"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.4"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M20 6 9 17l-5-5" />
						</svg>
						<span>{texts.copied}</span>
					{:else}
						<svg
							aria-hidden="true"
							class="w-3.5 h-3.5"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
							<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
						</svg>
						<span>{texts.copy}</span>
					{/if}
				</button>
			</div>
		</div>

		{#if validationMessage}
			<div id="friend-gen-validation" class="mt-2.5 text-xs text-rose-600 dark:text-rose-400" role="alert">
				{validationMessage}
			</div>
		{:else if copyFallbackNotice}
			<div class="mt-2.5 text-xs text-amber-600 dark:text-amber-400" role="status">
				{copyFallbackNotice}
			</div>
		{/if}

		{#if showMessagePreview}
			<div bind:this={codeEl} class="friend-gen-code hide-scrollbar mt-3">
				{commentOutput}
			</div>
		{/if}
	</div>
</section>

<style>
	.friend-gen-input {
		width: 100%;
		padding: 0.52rem 0.78rem;
		border-radius: 0.65rem;
		border: 1px solid var(--line-divider);
		background: color-mix(in oklch, var(--on-surface) 2.5%, transparent);
		color: var(--deep-text);
		font-size: 0.84rem;
		line-height: 1.4;
		outline: none;
		transition:
			border-color 0.16s var(--ease-standard),
			box-shadow 0.16s var(--ease-standard),
			background-color 0.16s var(--ease-standard);
	}

	:global(:root.dark) .friend-gen-input {
		color: rgba(255, 255, 255, 0.92);
		background: rgba(255, 255, 255, 0.03);
	}

	.friend-gen-input::placeholder {
		color: var(--on-surface-muted);
		opacity: 0.6;
	}

	.friend-gen-input:focus {
		border-color: var(--primary);
		background: var(--card-bg);
		box-shadow: 0 0 0 2px color-mix(in oklch, var(--primary) 18%, transparent);
	}

	:global(:root.dark) .friend-gen-input:focus {
		background: color-mix(in oklch, var(--surface-container) 65%, transparent);
	}

	.friend-gen-input.is-invalid {
		border-color: oklch(0.62 0.2 22);
		box-shadow: 0 0 0 2px color-mix(in oklch, oklch(0.62 0.2 22) 18%, transparent);
	}

	.friend-gen-toggle-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.32rem 0.45rem;
		margin-left: -0.45rem;
		border-radius: 0.5rem;
		background: transparent;
		color: var(--on-surface-muted);
		font-size: 0.76rem;
		font-weight: 500;
		cursor: pointer;
		transition:
			color 0.15s ease,
			background-color 0.15s ease;
	}

	.friend-gen-toggle-btn:hover {
		color: var(--primary);
		background: color-mix(in oklch, var(--primary) 8%, transparent);
	}

	.friend-gen-clear-btn {
		padding: 0.4rem 0.72rem;
		border-radius: 0.6rem;
		border: 1px solid transparent;
		background: transparent;
		color: var(--on-surface-muted);
		font-size: 0.78rem;
		font-weight: 500;
		cursor: pointer;
		transition:
			color 0.15s ease,
			background-color 0.15s ease;
	}

	.friend-gen-clear-btn:hover:not(:disabled) {
		color: var(--deep-text);
		background: color-mix(in oklch, var(--on-surface) 6%, transparent);
	}

	:global(:root.dark) .friend-gen-clear-btn:hover:not(:disabled) {
		color: rgba(255, 255, 255, 0.9);
	}

	.friend-gen-clear-btn:disabled {
		opacity: 0.38;
		cursor: not-allowed;
	}

	.friend-gen-copy-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.36rem;
		padding: 0.42rem 0.9rem;
		border-radius: 0.6rem;
		border: 1px solid color-mix(in oklch, var(--primary) 32%, transparent);
		background: color-mix(in oklch, var(--primary) 14%, transparent);
		color: var(--primary);
		font-size: 0.78rem;
		font-weight: 600;
		cursor: pointer;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease,
			color 0.15s ease,
			transform 0.12s ease;
	}

	.friend-gen-copy-btn:hover {
		background: color-mix(in oklch, var(--primary) 22%, transparent);
		border-color: color-mix(in oklch, var(--primary) 50%, transparent);
	}

	.friend-gen-copy-btn:active {
		transform: scale(0.97);
	}

	.friend-gen-jump-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.38rem 0.72rem;
		border-radius: 999px;
		border: 1px solid color-mix(in oklch, var(--primary) 30%, var(--line-divider));
		background: color-mix(in oklch, var(--primary) 10%, transparent);
		color: var(--primary);
		font-size: 0.76rem;
		font-weight: 600;
		line-height: 1.2;
		transition:
			background-color 0.15s ease,
			border-color 0.15s ease;
	}

	.friend-gen-jump-pill:hover {
		background: color-mix(in oklch, var(--primary) 18%, transparent);
		border-color: color-mix(in oklch, var(--primary) 48%, transparent);
	}

	.friend-gen-copy-btn.is-copied {
		border-color: color-mix(in oklch, oklch(0.62 0.16 150) 45%, transparent);
		background: color-mix(in oklch, oklch(0.62 0.16 150) 15%, transparent);
		color: oklch(0.46 0.15 150);
	}

	:global(:root.dark) .friend-gen-copy-btn.is-copied {
		color: oklch(0.76 0.14 150);
	}

	.friend-gen-code {
		padding: 0.8rem 0.95rem;
		border-radius: 0.7rem;
		border: 1px solid var(--line-divider);
		background: color-mix(in oklch, var(--on-surface) 3%, transparent);
		color: var(--deep-text);
		font-family: inherit;
		font-size: 0.8rem;
		line-height: 1.65;
		overflow-x: auto;
		white-space: pre-wrap;
		word-break: break-word;
		user-select: all;
	}

	:global(:root.dark) .friend-gen-code {
		background: rgba(0, 0, 0, 0.2);
		color: rgba(255, 255, 255, 0.86);
	}

	.friend-gen-input:focus-visible {
		outline: 2px solid color-mix(in oklch, var(--primary) 55%, transparent);
		outline-offset: 0;
	}

	@media (prefers-reduced-motion: reduce) {
		.friend-gen-input,
		.friend-gen-toggle-btn,
		.friend-gen-clear-btn,
		.friend-gen-copy-btn,
		.friend-generator :global(*) {
			transition: none !important;
		}
	}
</style>
