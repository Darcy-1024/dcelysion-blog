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
