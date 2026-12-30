import { existsSync } from "node:fs";

export function musicCoverPreviewPath(hash?: string): string | undefined {
	return hash && /^[a-f0-9]{64}$/.test(hash)
		? `/images/external/music/${hash.slice(0, 20)}.webp`
		: undefined;
}

// Missing or newly changed covers keep their original URL until the offline
// preview generation step has produced a matching file.
export function existingMusicCoverPreview(hash?: string): string | undefined {
	const path = musicCoverPreviewPath(hash);
	return path && existsSync(`public${path}`) ? path : undefined;
}
