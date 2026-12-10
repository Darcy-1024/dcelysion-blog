/**
 * Normalize an HTTP(S) site URL into a stable matching key while leaving the
 * display URL untouched. Preserves protocol, normalized origin, and subpath,
 * stripping only trailing slashes.
 */
export function siteKey(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return trimmed;
		}
		const pathname = parsed.pathname.replace(/\/+$/, "");
		return `${parsed.origin}${pathname}`;
	} catch {
		return trimmed.replace(/\/+$/, "");
	}
}
