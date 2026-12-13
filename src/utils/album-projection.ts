import { marked } from "marked";
export type PhotoReference = { src: string; source: string; sha256?: string };
export type AlbumEntry = { src: string; sources: string[] };
export function articleImages(post: {
	data: { draft?: boolean; encrypted?: boolean; password?: string };
	body?: string;
}): string[] {
	if (
		post.data.draft ||
		post.data.encrypted ||
		post.data.password?.trim() ||
		!post.body
	)
		return [];
	const urls = new Set<string>();
	marked.walkTokens(marked.lexer(post.body), (token) => {
		if (token.type === "image") urls.add(token.href);
		if (token.type === "html" && !token.raw.includes("<!--")) {
			for (const match of token.raw.matchAll(
				/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/giu,
			))
				urls.add(match[1]);
		}
	});
	return [...urls].filter(publicImage);
}
export function publicImage(src: string): boolean {
	if (
		!src ||
		/[\\?#%]/u.test(src) ||
		[...src].some((c) => c.charCodeAt(0) <= 31) ||
		/^\/\//.test(src) ||
		/^(?!https:)[a-z][a-z\d+.-]*:/i.test(src)
	)
		return false;
	try {
		const url = new URL(src, "https://local.invalid/");
		return (
			url.protocol === "https:" &&
			!url.username &&
			!url.password &&
			!/(?:^|\/)(?:api|__managed-media|__admin_media|private|previews|protected)(?:\/|$)/i.test(
				url.pathname,
			) &&
			/\.(?:png|avif|gif|webp|jpe?g)$/i.test(url.pathname)
		);
	} catch {
		return false;
	}
}
export function projectAlbum(refs: PhotoReference[]): AlbumEntry[] {
	const digestBySrc = new Map(
		refs.filter((r) => r.sha256).map((r) => [r.src, r.sha256]),
	);
	const groups = new Map<string, AlbumEntry>();
	for (const ref of refs) {
		if (!publicImage(ref.src)) continue;
		const key = digestBySrc.get(ref.src) || ref.src;
		const photo = groups.get(key) ?? { src: ref.src, sources: [] as string[] };
		if (!photo.sources.includes(ref.source)) photo.sources.push(ref.source);
		groups.set(key, photo);
	}
	return [...groups.values()];
}
