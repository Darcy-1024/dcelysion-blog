import type { SearchResult } from "@/global";

const PREVIEW_LIMIT = 5;

// The two quick-search controls only render five hits. Pagefind loads a
// separate fragment for each data() call, so keep the total separately.
export async function searchPreview(
	query: string,
	isCurrent: () => boolean,
): Promise<{ items: SearchResult[]; total: number } | undefined> {
	await window.__loadPagefind?.();
	if (!isCurrent()) return;
	if (!window.pagefind) throw new Error("Pagefind unavailable");
	const { results } = await window.pagefind.search(query);
	if (!isCurrent()) return;
	const items = await Promise.all(
		results.slice(0, PREVIEW_LIMIT).map((hit) => hit.data()),
	);
	if (isCurrent()) return { items, total: results.length };
}
