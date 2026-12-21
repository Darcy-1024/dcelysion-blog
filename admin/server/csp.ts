export function adminCsp(origin = "", bridgeEnabled = false) {
	return `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; frame-src 'self'${origin ? ` ${origin}` : ""}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'${origin && bridgeEnabled ? ` ${origin}` : ""}`;
}
