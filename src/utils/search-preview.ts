import type { SearchResult } from "@/global";

const PREVIEW_LIMIT = 5;
const CANDIDATE_LIMIT = 20;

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
	const technicalTerms = [...new Set(phrase.match(/[a-z0-9]{2,}/g))];
	const chinesePhrases = [...new Set(phrase.match(/\p{Script=Han}+/gu))];
	const requireTechnicalMatch =
		technicalTerms.length > 0 &&
		(chinesePhrases.length > 0 || technicalTerms.length > 1);
	const shouldRank =
		requireTechnicalMatch || chinesePhrases.some((term) => term.length > 1);
	const limit =
		requireTechnicalMatch || (preview && shouldRank)
			? CANDIDATE_LIMIT
			: preview
				? PREVIEW_LIMIT
				: results.length;
	const candidates = await Promise.all(
		results.slice(0, limit).map((hit) => hit.data()),
	);
	if (!isCurrent()) return;

	let items = candidates;
	if (shouldRank) {
		const ranked = candidates
			.slice(0, CANDIDATE_LIMIT)
			.map((item) => {
				const fields = [
					item.meta.title,
					item.excerpt,
					item.content ?? "",
					decodeResultUrl(item.url),
				].map(normalize);
				const words = new Set(
					fields.flatMap((field) => field.match(/[a-z0-9]{2,}/g) ?? []),
				);
				const technicalHits = requireTechnicalMatch
					? technicalTerms.filter((term) => words.has(term)).length
					: 0;
				const chineseHits = requireTechnicalMatch
					? chinesePhrases.filter((term) =>
							fields.some((field) => field.includes(term)),
						).length
					: 0;
				const fullPhrase = fields.some((field) => field.includes(phrase));
				return { item, technicalHits, chineseHits, fullPhrase };
			})
			.filter(
				({ technicalHits }) => !requireTechnicalMatch || technicalHits > 0,
			)
			.sort(
				(a, b) =>
					Number(b.fullPhrase) - Number(a.fullPhrase) ||
					Number(b.chineseHits > 0) - Number(a.chineseHits > 0) ||
					b.technicalHits - a.technicalHits ||
					b.chineseHits - a.chineseHits,
			);
		items = [
			...ranked.map(({ item }) => item),
			...candidates.slice(CANDIDATE_LIMIT),
		];
	}

	return {
		items: preview ? items.slice(0, PREVIEW_LIMIT) : items,
		total: requireTechnicalMatch ? items.length : results.length,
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
