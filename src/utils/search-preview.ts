import type { SearchResult } from "@/global";

const PREVIEW_LIMIT = 5;
const CANDIDATE_LIMIT = 20;
const DETAIL_BATCH_SIZE = 32;

function normalize(text: string): string {
	return text
		.replace(/<[^>]*>/g, "")
		.normalize("NFKC")
		.toLowerCase()
		.replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

function decodeResultUrl(url: string): string {
	try {
		return decodeURIComponent(url);
	} catch {
		return url;
	}
}

async function loadSearchResults(
	query: string,
	isCurrent: () => boolean,
	preview: boolean,
): Promise<{ items: SearchResult[]; total: number } | undefined> {
	if (!window.pagefind) await window.__loadPagefind?.();
	if (!isCurrent()) return;
	if (!window.pagefind) throw new Error("Pagefind unavailable");
	const { results } = await window.pagefind.search(query);
	if (!isCurrent()) return;
	const phrase = normalize(query);
	const technicalTerms = [...new Set(phrase.match(/[a-z0-9]{2,}/g) ?? [])];
	const chinesePhrases = [...new Set(phrase.match(/\p{Script=Han}+/gu) ?? [])];
	const requireTechnicalMatch =
		technicalTerms.length > 0 &&
		(chinesePhrases.length > 0 || technicalTerms.length > 1);
	const shouldRank =
		requireTechnicalMatch || chinesePhrases.some((term) => term.length > 1);
	const limit =
		preview && !requireTechnicalMatch
			? Math.min(results.length, shouldRank ? CANDIDATE_LIMIT : PREVIEW_LIMIT)
			: results.length;
	const ranked: {
		item: SearchResult;
		technicalHits: number;
		chineseHits: number;
		fullPhrase: boolean;
	}[] = [];
	const remaining: SearchResult[] = [];
	let matched = 0;

	// Filtering requires inspecting all hits. Only rerank the first window.
	const batchSize = requireTechnicalMatch ? DETAIL_BATCH_SIZE : limit;
	for (let start = 0; start < limit; start += batchSize) {
		const candidates = await Promise.all(
			results
				.slice(start, Math.min(start + batchSize, limit))
				.map((hit) => hit.data()),
		);
		if (!isCurrent()) return;
		for (const [offset, item] of candidates.entries()) {
			const rank = shouldRank && start + offset < CANDIDATE_LIMIT;
			const fields =
				rank || requireTechnicalMatch
					? [
							item.meta.title,
							item.excerpt,
							item.content ?? "",
							decodeResultUrl(item.url),
						].map(normalize)
					: [];
			let technicalHits = 0;
			if (requireTechnicalMatch) {
				const words = new Set(
					fields.flatMap((field) => field.match(/[a-z0-9]{2,}/g) ?? []),
				);
				technicalHits = technicalTerms.filter((term) => words.has(term)).length;
				if (technicalHits === 0) continue;
			}
			matched++;
			if (rank) {
				ranked.push({
					item,
					technicalHits,
					chineseHits: requireTechnicalMatch
						? chinesePhrases.filter((term) =>
								fields.some((field) => field.includes(term)),
							).length
						: 0,
					fullPhrase: fields.some((field) => field.includes(phrase)),
				});
			} else if (!preview || remaining.length < PREVIEW_LIMIT) {
				remaining.push(item);
			}
		}
	}
	ranked.sort(
		(a, b) =>
			Number(b.fullPhrase) - Number(a.fullPhrase) ||
			Number(b.chineseHits > 0) - Number(a.chineseHits > 0) ||
			b.technicalHits - a.technicalHits ||
			b.chineseHits - a.chineseHits,
	);
	const items = [...ranked.map(({ item }) => item), ...remaining];

	return {
		items: preview ? items.slice(0, PREVIEW_LIMIT) : items,
		total: requireTechnicalMatch ? matched : results.length,
	};
}

export function searchPreview(
	query: string,
	isCurrent: () => boolean,
): Promise<{ items: SearchResult[]; total: number } | undefined> {
	return loadSearchResults(query, isCurrent, true);
}

export async function searchArticles(
	query: string,
	isCurrent: () => boolean,
): Promise<SearchResult[] | undefined> {
	return (await loadSearchResults(query, isCurrent, false))?.items;
}
