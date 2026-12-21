import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { parseFile } from "music-metadata";
import sharp from "sharp";
import type { Media, MediaPurpose, MediaVariant } from "../shared/media.js";
import { DraftError } from "./drafts.js";
import { digest, verifyFile } from "./media-storage.js";

export const mediaLimits = {
	image: 20 * 1024 * 1024,
	audio: 64 * 1024 * 1024,
	video: 128 * 1024 * 1024,
	text: 256 * 1024,
	pixels: 24_000_000,
};
const dynamicDefaults = {
	maxBytes: 50 * 1024 * 1024,
	maxPixels: 64_000_000,
	thumbMaxEdge: 960,
	thumbQuality: 68,
	hdMaxEdge: 2560,
	hdQuality: 80,
};
export type DynamicMediaConfig = typeof dynamicDefaults & {
	specVersion: number;
};

export function resolveDynamicMediaConfig(
	overrides: Partial<DynamicMediaConfig> = {},
): DynamicMediaConfig {
	const settings = { ...dynamicDefaults };
	for (const key of Object.keys(settings) as (keyof typeof settings)[]) {
		const variable = `DYNAMIC_MEDIA_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
		const value =
			overrides[key] ?? Number(process.env[variable] ?? settings[key]);
		if (
			!Number.isSafeInteger(value) ||
			value <= 0 ||
			(key.endsWith("Quality") && value > 100)
		)
			throw new Error(`Invalid ${variable}`);
		settings[key] = value;
	}
	if (settings.thumbMaxEdge > settings.hdMaxEdge)
		throw new Error("Invalid dynamic media edge limits");
	// A changed encoding specification must never reuse an older derivative.
	const specVersion =
		overrides.specVersion ??
		(JSON.stringify(settings) === JSON.stringify(dynamicDefaults)
			? 1
			: 2 +
				createHash("sha256")
					.update(JSON.stringify(settings))
					.digest()
					.readUInt32BE(0));
	if (!Number.isSafeInteger(specVersion) || specVersion < 1)
		throw new Error("Invalid dynamic media specVersion");
	return { ...settings, specVersion };
}
export const dynamicMediaConfig = resolveDynamicMediaConfig();
sharp.cache({ memory: 32, files: 8, items: 16 });
sharp.concurrency(1);
type UploadInspection = {
	kind: Media["kind"];
	ext: string;
	mime: string;
	width?: number;
	height?: number;
	previewPath?: string;
	previewExt?: "avif" | "webp";
	exifTime?: string;
};

// Inspect PNG chunk boundaries without decoding image pixels. Sharp can read
// APNG as a single PNG frame, so acTL must be checked independently.
async function pngAnimated(file: string, size: number) {
	const handle = await open(file, "r");
	try {
		const header = Buffer.alloc(8);
		let chunks = 0;
		for (let position = 8; position + 12 <= size; ) {
			if (++chunks > 100_000) throw new DraftError(422, "MEDIA_TYPE");
			if ((await handle.read(header, 0, 8, position)).bytesRead !== 8)
				throw new DraftError(422, "MEDIA_TYPE");
			const length = header.readUInt32BE(0);
			const type = header.toString("ascii", 4);
			if (position + length + 12 > size)
				throw new DraftError(422, "MEDIA_TYPE");
			if (type === "acTL") return true;
			if (type === "IEND") return false;
			position += length + 12;
		}
		throw new DraftError(422, "MEDIA_TYPE");
	} finally {
		await handle.close();
	}
}

// Read only the EXIF capture timestamp. No EXIF block or location data is retained.
function captureTime(exif: Buffer | undefined): string | undefined {
	if (!exif) return;
	try {
		const tiff = exif.subarray(
			exif.toString("ascii", 0, 6) === "Exif\0\0" ? 6 : 0,
		);
		const order = tiff.toString("ascii", 0, 2);
		if (order !== "II" && order !== "MM") return;
		const little = order === "II";
		const short = (offset: number) =>
			little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
		const long = (offset: number) =>
			little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
		if (short(2) !== 42) return;
		const entry = (ifd: number, tag: number) => {
			const count = short(ifd);
			if (ifd + 2 + count * 12 > tiff.length) return;
			for (let index = 0; index < count; index++) {
				const offset = ifd + 2 + index * 12;
				if (short(offset) === tag) return offset;
			}
		};
		const pointer = entry(long(4), 0x8769);
		if (
			pointer === undefined ||
			short(pointer + 2) !== 4 ||
			long(pointer + 4) !== 1
		)
			return;
		const ifd = long(pointer + 8);
		const ascii = (tag: number) => {
			const offset = entry(ifd, tag);
			if (offset === undefined || short(offset + 2) !== 2) return;
			const size = long(offset + 4);
			if (size < 1 || size > 32) return;
			const start = size <= 4 ? offset + 8 : long(offset + 8);
			if (start + size > tiff.length) return;
			return tiff
				.toString("ascii", start, start + size)
				.replace(/\0+$/u, "")
				.trim();
		};
		const timestamp = ascii(0x9003);
		const match =
			timestamp &&
			/^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/u.exec(timestamp);
		if (!match) return;
		const local = `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
		if (
			!Number.isFinite(Date.parse(`${local}Z`)) ||
			new Date(`${local}Z`).toISOString().slice(0, 19) !== local
		)
			return;
		const zone = ascii(0x9011);
		return zone && /^[+-](?:0\d|1[0-4]):[0-5]\d$/u.test(zone)
			? local + zone
			: local;
	} catch {
		// EXIF is optional and malformed camera metadata must not prevent upload.
		return;
	}
}

export async function inspectDynamicUpload(
	file: string,
	name: string,
	size: number,
	config: DynamicMediaConfig = dynamicMediaConfig,
): Promise<UploadInspection> {
	if (!Number.isSafeInteger(size) || size <= 0 || size > config.maxBytes)
		throw new DraftError(422, "MEDIA_SIZE");
	const handle = await open(file, "r");
	const head = Buffer.alloc(64);
	try {
		await handle.read(head, 0, head.length, 0);
	} finally {
		await handle.close();
	}
	const fourcc = (start: number) => head.toString("ascii", start, start + 4);
	let ext: string;
	let mime: string;
	if (/^GIF8[79]a/.test(head.toString("ascii")))
		throw new DraftError(422, "MEDIA_ANIMATED_UNSUPPORTED");
	if (head.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
		ext = "jpg";
		mime = "image/jpeg";
	} else if (
		head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
	) {
		ext = "png";
		mime = "image/png";
		if (await pngAnimated(file, size))
			throw new DraftError(422, "MEDIA_ANIMATED_UNSUPPORTED");
	} else if (fourcc(0) === "RIFF" && fourcc(8) === "WEBP") {
		ext = "webp";
		mime = "image/webp";
		if (fourcc(12) === "VP8X" && head[20] & 2)
			throw new DraftError(422, "MEDIA_ANIMATED_UNSUPPORTED");
	} else if (
		fourcc(4) === "ftyp" &&
		/avif|avis/.test(head.toString("ascii", 8))
	) {
		ext = "avif";
		mime = "image/avif";
		if (
			head
				.toString("ascii", 8, Math.min(head.readUInt32BE(0), head.length))
				.includes("avis")
		)
			throw new DraftError(422, "MEDIA_ANIMATED_UNSUPPORTED");
	} else throw new DraftError(422, "MEDIA_PURPOSE_TYPE");
	const suffix = extname(name).slice(1).toLowerCase();
	if (suffix !== ext && !(ext === "jpg" && suffix === "jpeg"))
		throw new DraftError(422, "MEDIA_TYPE");
	const metadata = await sharp(file, {
		limitInputPixels: false,
		failOn: "warning",
	}).metadata();
	if ((metadata.pages ?? 1) > 1)
		throw new DraftError(422, "MEDIA_ANIMATED_UNSUPPORTED");
	if (
		ext === "avif" &&
		(metadata.format !== "heif" || metadata.compression !== "av1")
	)
		throw new DraftError(422, "MEDIA_TYPE");
	const { width, height } = metadata.autoOrient ?? metadata;
	if (!width || !height || width * height > config.maxPixels)
		throw new DraftError(422, "MEDIA_PIXELS");
	const exifTime = captureTime(metadata.exif);
	return {
		kind: "image",
		ext,
		mime,
		width,
		height,
		...(exifTime ? { exifTime } : {}),
	};
}

export async function transcodeDynamicImage(
	file: string,
	folder: string,
	id: string,
	config: DynamicMediaConfig = dynamicMediaConfig,
): Promise<NonNullable<Media["dynamicVariants"]>> {
	const encode = async (
		variant: "hd" | "thumb",
		edge: number,
		quality: number,
	): Promise<MediaVariant> => {
		const path = join(folder, `${variant}.avif`);
		await sharp(file, {
			limitInputPixels: config.maxPixels,
			failOn: "warning",
			sequentialRead: true,
		})
			.rotate()
			.resize({
				width: edge,
				height: edge,
				fit: "inside",
				withoutEnlargement: true,
			})
			.avif({ quality, effort: 4 })
			.timeout({ seconds: 90 })
			.toFile(path);
		const metadata = await sharp(path).metadata();
		if (
			metadata.format !== "heif" ||
			metadata.compression !== "av1" ||
			!metadata.width ||
			!metadata.height ||
			Math.max(metadata.width, metadata.height) > edge ||
			(metadata.pages ?? 1) > 1 ||
			metadata.exif
		)
			throw new DraftError(422, "MEDIA_FORMAT");
		const checked = await digest(
			createReadStream(path),
			Number.MAX_SAFE_INTEGER,
		);
		return {
			...checked,
			key: `${id}/${variant}-${checked.sha256}.avif`,
			mime: "image/avif",
			ext: "avif",
			width: metadata.width,
			height: metadata.height,
		};
	};
	// Recheck the original so direct callers and recovery cannot flatten animation.
	const metadata = await sharp(file, { limitInputPixels: false }).metadata();
	const ext =
		metadata.format === "jpeg"
			? "jpg"
			: metadata.format === "heif"
				? "avif"
				: metadata.format;
	const { size } = await stat(file);
	await inspectDynamicUpload(file, `image.${ext}`, size, config);
	const hd = await encode("hd", config.hdMaxEdge, config.hdQuality);
	const thumb = await encode("thumb", config.thumbMaxEdge, config.thumbQuality);
	return { hd, thumb };
}

export async function verifyDynamicVariant(file: string, object: MediaVariant) {
	await verifyFile(file, object);
	const metadata = await sharp(file).metadata();
	if (
		metadata.format !== "heif" ||
		metadata.compression !== "av1" ||
		metadata.width !== object.width ||
		metadata.height !== object.height ||
		(metadata.pages ?? 1) > 1 ||
		metadata.exif
	)
		throw new DraftError(422, "MEDIA_INTEGRITY");
}
export async function inspectUpload(
	file: string,
	name: string,
	size: number,
	previewPath: string,
	purpose?: MediaPurpose,
): Promise<UploadInspection> {
	if (purpose === "dynamic") return inspectDynamicUpload(file, name, size);
	const handle = await open(file, "r");
	const head = Buffer.alloc(64);
	await handle.read(head, 0, head.length, 0);
	await handle.close();
	let kind: Media["kind"];
	let ext: string;
	let mime: string;
	if (head.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
		kind = "image";
		ext = "jpg";
		mime = "image/jpeg";
	} else if (
		head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
	) {
		kind = "image";
		ext = "png";
		mime = "image/png";
	} else if (
		head.toString("ascii", 0, 4) === "RIFF" &&
		head.toString("ascii", 8, 12) === "WEBP"
	) {
		kind = "image";
		ext = "webp";
		mime = "image/webp";
	} else if (/^GIF8[79]a/.test(head.toString("ascii"))) {
		kind = "image";
		ext = "gif";
		mime = "image/gif";
	} else if (
		head.toString("ascii", 4, 8) === "ftyp" &&
		/avif|avis/.test(head.toString("ascii", 8, 40))
	) {
		kind = "image";
		ext = "avif";
		mime = "image/avif";
	} else if (head.toString("ascii", 0, 4) === "fLaC") {
		kind = "audio";
		ext = "flac";
		mime = "audio/flac";
	} else if (
		head.toString("ascii", 0, 4) === "RIFF" &&
		head.toString("ascii", 8, 12) === "WAVE"
	) {
		kind = "audio";
		ext = "wav";
		mime = "audio/wav";
	} else if (
		head.toString("ascii", 0, 3) === "ID3" ||
		(head[0] === 255 && (head[1] & 0xe0) === 0xe0 && (head[1] & 6) !== 0)
	) {
		kind = "audio";
		ext = "mp3";
		mime = "audio/mpeg";
	} else if (
		head.toString("ascii", 4, 8) === "ftyp" &&
		/isom|iso2|mp4[12]|avc1/.test(head.toString("ascii", 8, 40))
	) {
		kind = "video";
		ext = "mp4";
		mime = "video/mp4";
	} else if (/\.(?:txt|lrc)$/iu.test(name) && size <= mediaLimits.text) {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(
			await readFile(file),
		);
		if (
			[...text].some(
				(c) => c.charCodeAt(0) < 32 && !["\t", "\r", "\n"].includes(c),
			) ||
			/<\s*[!?/a-z]/iu.test(text)
		)
			throw new DraftError(422, "MEDIA_TYPE");
		kind = "text";
		ext = extname(name).slice(1).toLowerCase();
		mime = "text/plain; charset=utf-8";
	} else throw new DraftError(422, "MEDIA_TYPE");
	if (size > mediaLimits[kind]) throw new DraftError(422, "MEDIA_SIZE");
	// Extension is never used to choose binary type; misleading names are rejected.
	const suffix = extname(name).slice(1).toLowerCase();
	if (suffix !== ext && !(ext === "jpg" && suffix === "jpeg"))
		throw new DraftError(422, "MEDIA_TYPE");
	if (
		(purpose === "gallery" && kind !== "image") ||
		(purpose === "wallpaper" && kind !== "image" && kind !== "video") ||
		(purpose === "music" && kind === "video")
	)
		throw new DraftError(422, "MEDIA_PURPOSE_TYPE");
	if (kind === "image") {
		const image = sharp(file, {
			limitInputPixels: mediaLimits.pixels,
			failOn: "warning",
			sequentialRead: true,
		});
		const metadata = await image.metadata();
		if (
			!metadata.width ||
			!metadata.height ||
			metadata.width * metadata.height > mediaLimits.pixels ||
			(metadata.pages || 1) > 1
		)
			throw new DraftError(422, "MEDIA_PIXELS");
		const dimensions = metadata.autoOrient ?? metadata;
		const info = {
			kind,
			ext,
			mime,
			width: dimensions.width,
			height: dimensions.height,
		};
		if (purpose === "wallpaper" || purpose === "music") {
			if (mime === "image/avif") {
				if (metadata.format !== "heif" || metadata.compression !== "av1")
					throw new DraftError(422, "MEDIA_TYPE");
				await image.timeout({ seconds: 45 }).stats();
				return info;
			}
			await image
				.rotate()
				.avif({ lossless: true, chromaSubsampling: "4:4:4", effort: 4 })
				.timeout({ seconds: 90 })
				.toFile(previewPath);
			const encoded = await sharp(previewPath).metadata();
			if (
				encoded.format !== "heif" ||
				encoded.compression !== "av1" ||
				encoded.width !== dimensions.width ||
				encoded.height !== dimensions.height
			)
				throw new DraftError(422, "MEDIA_FORMAT");
			return { ...info, previewPath, previewExt: "avif" };
		}
		await image
			.rotate()
			.resize({
				width: 1200,
				height: 1200,
				fit: "inside",
				withoutEnlargement: true,
			})
			.webp({ quality: 78 })
			.timeout({ seconds: 15 })
			.toFile(previewPath);
		return {
			...info,
			previewPath,
			previewExt: "webp",
		};
	}
	if (kind === "audio") {
		const metadata = await parseFile(file, {
			skipCovers: true,
			duration: false,
		});
		if (
			!metadata.format.codec ||
			!metadata.format.sampleRate ||
			!metadata.format.numberOfChannels ||
			metadata.format.numberOfChannels > 8
		)
			throw new DraftError(422, "MEDIA_TYPE");
	}
	if (kind === "video") await inspectMp4(file, size);
	return { kind, ext, mime };
}
// Bounded structural MP4 validation; this does not transcode or promise codec/browser compatibility.
async function inspectMp4(file: string, size: number) {
	const handle = await open(file, "r");
	let position = 0;
	let moov = false;
	let data = false;
	let boxes = 0;
	try {
		while (position < size) {
			if (++boxes > 10000) throw new DraftError(422, "MEDIA_TYPE");
			const header = Buffer.alloc(16);
			if ((await handle.read(header, 0, 16, position)).bytesRead < 8)
				throw new DraftError(422, "MEDIA_TYPE");
			let length = header.readUInt32BE(0);
			let start = 8;
			if (length === 1) {
				const n = header.readBigUInt64BE(8);
				if (n > BigInt(size)) throw new DraftError(422, "MEDIA_TYPE");
				length = Number(n);
				start = 16;
			}
			if (length === 0) length = size - position;
			if (length < start || position + length > size)
				throw new DraftError(422, "MEDIA_TYPE");
			const type = header.toString("ascii", 4, 8);
			if (type === "mdat" && length > start) data = true;
			if (type === "moov") {
				if (length > 4 * 1024 * 1024) throw new DraftError(422, "MEDIA_TYPE");
				const contents = Buffer.alloc(length - start);
				await handle.read(contents, 0, contents.length, position + start);
				let video = false;
				let count = 0;
				function visit(bytes: Buffer, depth: number) {
					if (depth > 6) throw new DraftError(422, "MEDIA_TYPE");
					for (let offset = 0; offset < bytes.length; ) {
						if (offset + 8 > bytes.length || ++count > 10000)
							throw new DraftError(422, "MEDIA_TYPE");
						const n = bytes.readUInt32BE(offset);
						const t = bytes.toString("ascii", offset + 4, offset + 8);
						if (n < 8 || offset + n > bytes.length)
							throw new DraftError(422, "MEDIA_TYPE");
						if (
							t === "hdlr" &&
							n >= 20 &&
							bytes.toString("ascii", offset + 16, offset + 20) === "vide"
						)
							video = true;
						if (["trak", "mdia", "minf", "stbl"].includes(t))
							visit(bytes.subarray(offset + 8, offset + n), depth + 1);
						offset += n;
					}
				}
				visit(contents, 0);
				moov = video;
			}
			position += length;
		}
		if (!moov || !data) throw new DraftError(422, "MEDIA_TYPE");
	} finally {
		await handle.close();
	}
}
