export const canonicalOrigin: string;
export const origins: Readonly<{ cloudflare: string; edgeone: string }>;
export const probePath: string;
export const versionPath: string;
export const probeBytes: number;
export const maximumReleaseExpandedBytes: number;
export const maximumReleaseArchiveBytes: number;
export function sha256(bytes: Uint8Array | string): string;
export function makeProbe(): Buffer;
export function routeHeaders(): {
	path: string;
	headers: Record<string, string>;
}[];
export function cloudflareHeaders(): string;
export function edgeoneConfig(): {
	outputDirectory: string;
	headers: { source: string; headers: { key: string; value: string }[] }[];
};
