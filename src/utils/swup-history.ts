export function replacePageUrl(destination: string | URL): boolean {
	const next = new URL(destination, window.location.href);
	if (next.href === window.location.href) return false;
	const url = next.pathname + next.search + next.hash;
	window.history.replaceState({ ...window.history.state, url }, "", url);
	return true;
}
