export interface LoadedMusicData {
	localPlaylist: Array<{
		id?: string;
		name: string;
		artist: string;
		url: string;
		pic?: string;
		lrc?: string;
	}>;
	coverPalettes: Record<string, unknown>;
}

export function loadMusicData(url: string): Promise<LoadedMusicData>;
export function ensureMusicManager(): void;
