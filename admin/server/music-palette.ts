import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createReadStream } from "node:fs";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";
import { aborted } from "node:util";
import sharp from "sharp";
import {
	type CoverPaletteRecord,
	extractCoverPaletteFromRgba,
	normalizeCoverKey,
	PALETTE_ALGORITHM_VERSION,
} from "../../src/utils/color/palette.js";
import { uuid } from "./drafts.js";
import { safeFile } from "./executor.js";
import type { MediaService } from "./media.js";

const maxBytes = 16 * 1024 * 1024;
const raster = /\.(?:avif|webp|png|jpe?g|gif|tiff?)$/iu;
const rasterMime = /^image\/(?:avif|webp|png|jpeg|gif|tiff)(?:\s*;|$)/iu;
const nonPublic = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const)
	nonPublic.addSubnet(address, prefix);

export class MusicCoverUrlError extends Error {}

function hasControlCharacters(value: string) {
	return Array.from(value).some((character) => {
		const code = character.charCodeAt(0);
		return code < 32 || code === 127;
	});
}

export function musicCoverSource(value: unknown, mediaBases: string[] = []) {
	const invalid = () =>
		new MusicCoverUrlError(
			"封面地址无效，请使用站内图片、媒体库或受信任的音乐媒体地址",
		);
	if (typeof value !== "string" || value.length > 2048) throw invalid();
	const key = normalizeCoverKey(value);
	if (!key || /[\\\s]/u.test(key) || hasControlCharacters(key)) throw invalid();
	const marker =
		/^\/__managed-media\/([a-f0-9-]{36})\/(original|preview)$/u.exec(key);
	if (marker) {
		try {
			return {
				kind: "managed",
				id: uuid(marker[1]),
				variant: marker[2] as "original" | "preview",
			} as const;
		} catch {
			throw invalid();
		}
	}
	if (/^\/(?!\/)/u.test(key)) {
		let path: string;
		try {
			path = decodeURIComponent(key.slice(1).split("?", 1)[0]);
		} catch {
			throw invalid();
		}
		if (
			!raster.test(path) ||
			/[\\:]/u.test(path) ||
			hasControlCharacters(path) ||
			path.split("/").some((part) => !part || part.startsWith(".")) ||
			/^(?:api\/|__)/u.test(path)
		)
			throw invalid();
		return { kind: "local", path: `public/${path}` } as const;
	}
	const url = URL.parse(key);
	if (
		!url ||
		!/^https:\/\//iu.test(key) ||
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.port ||
		isIP(url.hostname.replace(/^\[|\]$/gu, "")) ||
		!raster.test(url.pathname) ||
		/%(?:2f|5c)/iu.test(url.pathname) ||
		!["https://music.dcelysion.cn/covers/", ...mediaBases].some((base) => {
			const allowed = URL.parse(base);
			return (
				allowed?.protocol === "https:" &&
				url.origin === allowed.origin &&
				url.pathname.startsWith(`${allowed.pathname.replace(/\/$/u, "")}/`)
			);
		})
	)
		throw invalid();
	return { kind: "remote", url } as const;
}

async function readImage(stream: AsyncIterable<Buffer>) {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		size += chunk.length;
		if (size > maxBytes) throw new Error("封面文件过大");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, size);
}

async function downloadCover(url: URL) {
	const signal = AbortSignal.timeout(10_000);
	const addresses = await Promise.race([
		lookup(url.hostname, { all: true, family: 4 }),
		aborted(signal, signal).then(() => {
			throw signal.reason;
		}),
	]);
	if (
		!addresses.length ||
		addresses.some(({ address }) => nonPublic.check(address))
	)
		throw new MusicCoverUrlError("封面媒体地址必须解析到公开网络");
	const response = await new Promise<IncomingMessage>((resolve, reject) => {
		// Keep TLS verification on the approved hostname and connect only to the checked address.
		const req = request(
			url,
			{
				agent: false,
				family: 4,
				signal,
				lookup: (_host, _options, callback) =>
					callback(null, addresses[0].address, 4),
			},
			resolve,
		);
		req.on("error", reject);
		req.end();
	});
	if (
		response.statusCode !== 200 ||
		!rasterMime.test(response.headers["content-type"] ?? "") ||
		Number(response.headers["content-length"]) > maxBytes
	) {
		response.destroy();
		throw new Error("封面下载失败");
	}
	return readImage(response);
}

export async function extractMusicPalette(
	bytes: Buffer,
): Promise<CoverPaletteRecord> {
	const source = sharp(bytes, { limitInputPixels: 40_000_000 });
	const { format } = await source.metadata();
	if (
		!format ||
		!["heif", "webp", "png", "jpeg", "gif", "tiff"].includes(format)
	)
		throw new Error("封面格式不受支持");
	source.autoOrient().toColourspace("srgb");
	const [pixels, blur] = await Promise.all([
		source
			.clone()
			.resize(64, 64, { fit: "fill" })
			.ensureAlpha()
			.raw()
			.toBuffer(),
		source
			.clone()
			.resize(48, 48, { fit: "cover" })
			.blur(3)
			.webp({ quality: 45 })
			.toBuffer(),
	]);
	const generated = extractCoverPaletteFromRgba(pixels, 64, 64);
	if (!generated) throw new Error("封面没有可见像素");
	return {
		generated,
		fingerprint: createHash("sha256").update(bytes).digest("hex"),
		algorithmVersion: PALETTE_ALGORITHM_VERSION,
		blurDataUrl: `data:image/webp;base64,${blur.toString("base64")}`,
	};
}

export async function extractMusicCover(
	cover: unknown,
	owner: number,
	root: string,
	media: MediaService | null,
) {
	const music = media?.config.destinations?.music;
	const source = musicCoverSource(
		cover,
		[
			media?.config.publicBase,
			media?.config.tencentBase,
			music?.publicBase,
			music?.tencentBase,
		].filter((base): base is string => !!base),
	);
	if (source.kind === "remote")
		return extractMusicPalette(await downloadCover(source.url));
	let file: string;
	if (source.kind === "local") file = await safeFile(root, source.path);
	else {
		const record = await media?.get(owner, source.id);
		const object = record?.[source.variant];
		if (
			!media ||
			record?.kind !== "image" ||
			(record.purpose && record.purpose !== "music") ||
			record.local !== "ready" ||
			!object ||
			!rasterMime.test(object.mime) ||
			object.size > maxBytes
		)
			throw new Error("媒体库封面暂不可读取");
		file = await safeFile(
			join(media.config.privateRoot, "originals"),
			object.key,
		);
	}
	return extractMusicPalette(await readImage(createReadStream(file)));
}
