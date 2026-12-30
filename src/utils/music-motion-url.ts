export const MUSIC_MOTION_VERSION = 2;
export const MUSIC_MOTION_LEGACY_VERSION = 1;
export const MUSIC_MOTION_MAGIC = "DCM1";
export const MUSIC_MOTION_HEADER_BYTES = 20;
export const MUSIC_MOTION_CHANNELS = 5;
export const MUSIC_MOTION_SAMPLE_RATE = 60;

const REMOTE_MOTION_BASE = "https://music.dcelysion.cn/motion";
const LOCAL_DEV_MOTION_BASE = "/assets/music/motion";

/**
 * Derive a deterministic, filesystem-safe stem from the track's logical audio URL.
 * Tracks with identical covers (e.g. same album) still have distinct audio URLs.
 */
export function motionStemFromTrackUrl(trackUrl: string): string | null {
	const trimmed = trackUrl.trim();
	if (!trimmed) return null;
	let pathname = trimmed;
	try {
		pathname = new URL(trimmed, "https://music.dcelysion.cn").pathname;
	} catch {
		pathname = trimmed.split(/[?#]/, 1)[0] ?? "";
	}
	const lastSegment = decodeURIComponent(pathname.split("/").pop() ?? "");
	const withoutExt = lastSegment.replace(/\.[^.]+$/u, "");
	const sanitized = withoutExt
		.replace(/[^a-zA-Z0-9._-]+/gu, "-")
		.replace(/^-+|-+$/gu, "");
	return sanitized || null;
}

export function motionFilenameFromTrackUrl(
	trackUrl: string,
	version: number = MUSIC_MOTION_VERSION,
): string | null {
	const stem = motionStemFromTrackUrl(trackUrl);
	return stem ? `${stem}.v${version}.bin` : null;
}

/**
 * Resolve candidate URLs for a track's precomputed motion binary.
 * Prefer the current v2 (60Hz) sidecar and fall back to v1 (20Hz) until remote mirrors finish syncing.
 */
export function resolveMotionUrls(
	trackUrl: string,
	preferLocalDev: boolean,
): string[] {
	const versions = [MUSIC_MOTION_VERSION, MUSIC_MOTION_LEGACY_VERSION];
	const urls: string[] = [];
	for (const version of versions) {
		const filename = motionFilenameFromTrackUrl(trackUrl, version);
		if (!filename) continue;
		if (preferLocalDev) {
			urls.push(`${LOCAL_DEV_MOTION_BASE}/${filename}`);
		}
		urls.push(`${REMOTE_MOTION_BASE}/${filename}`);
	}
	return urls;
}
