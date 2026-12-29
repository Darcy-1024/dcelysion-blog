export function buildTrackShareUrl(
	locationHref: string,
	trackId: string,
): string {
	const url = new URL(locationHref);
	url.search = "";
	url.hash = "";
	url.searchParams.set("track", trackId);
	return url.href;
}

export function resolveSharedTrackIndex(
	tracks: ReadonlyArray<{ id?: string }>,
	url: URL,
): number | null {
	const trackId = url.searchParams.get("track");
	if (!trackId) return null;
	return tracks.findIndex((track) => track.id === trackId);
}

export function cleanSharedTrackUrl(locationHref: string): string {
	const url = new URL(locationHref);
	url.searchParams.delete("track");
	return url.href;
}
