import type { CollectionEntry } from "astro:content";
import { getCollection } from "astro:content";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { APIContext, GetStaticPaths } from "astro";
import { ImageResponse } from "takumi-js/response";
import { profileConfig } from "@/config/profileConfig";
import { siteConfig } from "@/config/siteConfig";
import { getPublicPostDescription } from "@/utils/content-utils";
import { formatDateToYYYYMMDD } from "@/utils/date-utils";
import { removeFileExtension } from "@/utils/url-utils";

export const prerender = true;

const OG_TEMPLATE_VERSION = "v2-dcelysion-seal";
const OG_CACHE_DIR = path.resolve("./cache/build/og");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const getStaticPaths: GetStaticPaths = async () => {
	if (!siteConfig.post.generateOgImages) {
		return [];
	}

	const allPosts = await getCollection("posts");
	const publishedPosts = allPosts.filter((post) => !post.data.draft);

	return publishedPosts.map((post) => {
		// 将 id 转换为 slug（移除扩展名）以匹配路由参数
		const slug = removeFileExtension(post.id);
		return {
			params: { slug: `${slug}.png` },
			props: { post },
		};
	});
};

const miSansFont = fs.readFileSync("./public/assets/fonts/MiSansVF.ttf");

// Detect image format from magic bytes, returns mime type or null if unknown
const detectImageFormat = (buffer: Buffer): string | null => {
	if (buffer.length < 12) return null;

	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if (
		buffer[0] === 0x89 &&
		buffer[1] === 0x50 &&
		buffer[2] === 0x4e &&
		buffer[3] === 0x47 &&
		buffer[4] === 0x0d &&
		buffer[5] === 0x0a &&
		buffer[6] === 0x1a &&
		buffer[7] === 0x0a
	)
		return "image/png";

	// JPEG: FF D8 FF
	if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
		return "image/jpeg";

	// GIF: GIF87a or GIF89a
	if (
		buffer[0] === 0x47 &&
		buffer[1] === 0x49 &&
		buffer[2] === 0x46 &&
		buffer[3] === 0x38 &&
		(buffer[4] === 0x37 || buffer[4] === 0x39) &&
		buffer[5] === 0x61
	)
		return "image/gif";

	// WebP: RIFF ???? WEBP
	if (
		buffer[0] === 0x52 &&
		buffer[1] === 0x49 &&
		buffer[2] === 0x46 &&
		buffer[3] === 0x46 &&
		buffer[8] === 0x57 &&
		buffer[9] === 0x45 &&
		buffer[10] === 0x42 &&
		buffer[11] === 0x50
	)
		return "image/webp";

	return null;
};

// Formats natively supported — no conversion needed
const SUPPORTED_FORMATS = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);

// 缓存 sharp 模块，避免重复动态导入
let sharpPromise: Promise<typeof import("sharp")["default"]> | null = null;
function getSharp() {
	if (!sharpPromise) {
		sharpPromise = import("sharp").then((m) => m.default);
	}
	return sharpPromise;
}

// Minimal 1×1 transparent PNG, hardcoded — no sharp call needed for fallback,
// so it still works even if sharp itself failed to load.
const TRANSPARENT_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

let transparentPngBuffer: ArrayBuffer | null = null;
function getTransparentPngArrayBuffer(): ArrayBuffer {
	if (!transparentPngBuffer) {
		const buf = Buffer.from(TRANSPARENT_PNG_BASE64, "base64");
		transparentPngBuffer = buf.buffer.slice(
			buf.byteOffset,
			buf.byteOffset + buf.byteLength,
		) as ArrayBuffer;
	}
	return transparentPngBuffer;
}

// Log a warning and fall back to a transparent PNG
const warnAndFallback = (imagePath: string, detail: string): ArrayBuffer => {
	console.warn(
		"\n \x1b[33m[OG Image] Warning \n" +
			` 无法加载或处理图片 "${imagePath}"，可能是文件缺失、网络错误或不被支持的格式。\n` +
			" 已使用透明图片替代。\n" +
			` Failed to load or process image "${imagePath}", possibly missing file, network error, or unsupported format.\n` +
			" A transparent image was used instead.\n" +
			` ${detail}\x1b[0m`,
	);
	return getTransparentPngArrayBuffer();
};

const resolvedLocalPath = (imagePath: string): string | null => {
	if (!imagePath || imagePath.startsWith("http")) return null;
	const normalized = imagePath.replace(/^\.\//, "").replace(/^\//, "");
	const candidatePaths = [`./src/${normalized}`, `./public/${normalized}`];
	return candidatePaths.find((p) => fs.existsSync(p)) ?? null;
};

const fileFingerprintCache = new Map<string, string>();
const getAssetFingerprint = (imagePath: string): string => {
	const cached = fileFingerprintCache.get(imagePath);
	if (cached) return cached;
	let fingerprint = imagePath;
	const local = resolvedLocalPath(imagePath);
	if (local) {
		try {
			fingerprint = createHash("sha256")
				.update(fs.readFileSync(local))
				.digest("hex")
				.slice(0, 16);
		} catch {
			fingerprint = imagePath;
		}
	}
	fileFingerprintCache.set(imagePath, fingerprint);
	return fingerprint;
};

const imageBufferCache = new Map<string, Promise<ArrayBuffer>>();

// Helper to load avatar/favicon/seal with in-memory caching
const loadImageAsArrayBuffer = (
	imagePath: string,
	options?: { svgDensity?: number },
): Promise<ArrayBuffer> => {
	const cacheKey = `${imagePath}|${options?.svgDensity ?? 0}`;
	const existing = imageBufferCache.get(cacheKey);
	if (existing) return existing;

	const pending = (async (): Promise<ArrayBuffer> => {
		try {
			let buffer: Buffer;

			if (imagePath.startsWith("http")) {
				const res = await fetch(imagePath);
				if (!res.ok) throw new Error(`Fetch failed with status ${res.status}`);
				buffer = Buffer.from(await res.arrayBuffer());
			} else {
				const foundPath = resolvedLocalPath(imagePath);

				if (!foundPath) {
					return warnAndFallback(
						imagePath,
						`Unable to find local asset in ./src or ./public for "${imagePath}"`,
					);
				}

				buffer = fs.readFileSync(foundPath);
			}

			const detectedFormat = detectImageFormat(buffer);

			if (!detectedFormat || !SUPPORTED_FORMATS.has(detectedFormat)) {
				const sharp = await getSharp();
				const sharpInput = options?.svgDensity
					? sharp(buffer, { density: options.svgDensity })
					: sharp(buffer);
				buffer = Buffer.from(await sharpInput.png().toBuffer());
			}

			return buffer.buffer.slice(
				buffer.byteOffset,
				buffer.byteOffset + buffer.byteLength,
			) as ArrayBuffer;
		} catch (err) {
			return warnAndFallback(
				imagePath,
				`Error: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	})();

	imageBufferCache.set(cacheKey, pending);
	return pending;
};

const isValidPngBuffer = (buf: Buffer): boolean =>
	buf.length > PNG_MAGIC.length &&
	buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);

const readCachedOgPng = (hash: string): Buffer | null => {
	const target = path.join(OG_CACHE_DIR, `${hash}.png`);
	if (!fs.existsSync(target)) return null;
	try {
		const cached = fs.readFileSync(target);
		return isValidPngBuffer(cached) ? cached : null;
	} catch {
		return null;
	}
};

const writeCachedOgPng = (hash: string, pngBytes: Buffer): void => {
	if (!isValidPngBuffer(pngBytes)) return;
	try {
		fs.mkdirSync(OG_CACHE_DIR, { recursive: true });
		const target = path.join(OG_CACHE_DIR, `${hash}.png`);
		const temp = path.join(
			OG_CACHE_DIR,
			`.${hash}.${process.pid}.${Date.now()}.tmp`,
		);
		fs.writeFileSync(temp, pngBytes);
		try {
			fs.renameSync(temp, target);
		} catch {
			fs.rmSync(temp, { force: true });
		}
	} catch (err) {
		console.warn(
			`[OG Image] Failed to persist cache ${hash}:`,
			err instanceof Error ? err.message : String(err),
		);
	}
};

const OG_HEADERS = {
	"Content-Type": "image/png",
	"Cache-Control": "public, max-age=31536000, immutable",
};

export async function GET({
	props,
}: APIContext<{ post: CollectionEntry<"posts"> }>): Promise<Response> {
	const { post } = props;

	// Load and get static assets
	let iconPath = "/favicon/favicon-dark-192.png";
	if (siteConfig.favicon.length > 0) {
		const pngFavicon = siteConfig.favicon.find((f) =>
			f.src.toLowerCase().endsWith(".png"),
		);
		iconPath = (pngFavicon ?? siteConfig.favicon[0]).src;
	}

	const avatarPath = profileConfig.avatar ?? "";
	const sealPath =
		siteConfig.post.colophon?.enable !== false
			? (siteConfig.post.colophon?.defaultStampImageDark ?? "")
			: "";
	const hasSeal = Boolean(sealPath && resolvedLocalPath(sealPath));

	const hue = siteConfig.themeColor.hue;
	const primaryColor = `hsl(${hue}, 82%, 68%)`;
	const primarySoft = `hsla(${hue}, 85%, 62%, 0.16)`;
	const primaryBorder = `hsla(${hue}, 75%, 68%, 0.34)`;
	const textColor = "hsl(0, 0%, 96%)";
	const subtleTextColor = `hsl(${hue}, 12%, 74%)`;
	const backgroundColor = `hsl(${hue}, 16%, 11%)`;
	const cardSurface = `hsla(${hue}, 18%, 16%, 0.72)`;
	const cardBorder = `hsla(${hue}, 24%, 72%, 0.14)`;

	const pubDate = formatDateToYYYYMMDD(post.data.published);
	const description = getPublicPostDescription(post.data);
	const category =
		!post.data.encrypted && post.data.category?.trim()
			? post.data.category.trim()
			: "";

	const cacheKey = createHash("sha256")
		.update(
			JSON.stringify({
				v: OG_TEMPLATE_VERSION,
				title: post.data.title,
				description,
				pubDate,
				category,
				hue,
				siteTitle: siteConfig.title,
				author: profileConfig.name,
				icon: getAssetFingerprint(iconPath),
				avatar: getAssetFingerprint(avatarPath),
				seal: hasSeal ? getAssetFingerprint(sealPath) : "",
			}),
		)
		.digest("hex");

	const cachedPng = readCachedOgPng(cacheKey);
	if (cachedPng) {
		return new Response(new Uint8Array(cachedPng), { headers: OG_HEADERS });
	}

	const imageSources: { src: string; data: () => Promise<ArrayBuffer> }[] = [
		{
			src: "og-avatar",
			data: () => loadImageAsArrayBuffer(avatarPath),
		},
		{
			src: "og-icon",
			data: () => loadImageAsArrayBuffer(iconPath),
		},
	];
	if (hasSeal) {
		imageSources.push({
			src: "og-seal",
			data: () => loadImageAsArrayBuffer(sealPath, { svgDensity: 288 }),
		});
	}

	const rendered = new ImageResponse(
		{
			type: "div",
			props: {
				style: {
					height: "100%",
					width: "100%",
					display: "flex",
					flexDirection: "column",
					backgroundColor,
					backgroundImage: `radial-gradient(circle at 92% 10%, hsla(${hue}, 82%, 60%, 0.22), transparent 46%), radial-gradient(circle at 8% 95%, hsla(${hue}, 70%, 52%, 0.14), transparent 42%)`,
					fontFamily: '"MiSans VF", sans-serif',
					padding: "46px",
				},
				children: [
					{
						type: "div",
						props: {
							style: {
								height: "100%",
								width: "100%",
								display: "flex",
								flexDirection: "column",
								justifyContent: "space-between",
								backgroundColor: cardSurface,
								border: `1.5px solid ${cardBorder}`,
								borderRadius: "28px",
								padding: "46px 52px",
							},
							children: [
								{
									type: "div",
									props: {
										style: {
											width: "100%",
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											gap: "20px",
										},
										children: [
											{
												type: "div",
												props: {
													style: {
														display: "flex",
														alignItems: "center",
														gap: "16px",
													},
													children: [
														{
															type: "img",
															props: {
																src: "og-icon",
																width: 44,
																height: 44,
																style: {
																	borderRadius: "10px",
																	width: 44,
																	height: 44,
																	objectFit: "cover",
																},
															},
														},
														{
															type: "div",
															props: {
																style: {
																	fontSize: "30px",
																	fontWeight: 600,
																	color: subtleTextColor,
																},
																children: siteConfig.title,
															},
														},
													],
												},
											},
											...(category
												? [
														{
															type: "div",
															props: {
																style: {
																	display: "flex",
																	alignItems: "center",
																	padding: "8px 20px",
																	borderRadius: "999px",
																	backgroundColor: primarySoft,
																	border: `1px solid ${primaryBorder}`,
																	color: primaryColor,
																	fontSize: "24px",
																	fontWeight: 600,
																},
																children: category,
															},
														},
													]
												: []),
										],
									},
								},
								{
									type: "div",
									props: {
										style: {
											display: "flex",
											flexDirection: "column",
											justifyContent: "center",
											flexGrow: 1,
											gap: "20px",
											paddingTop: "16px",
											paddingBottom: "16px",
										},
										children: [
											{
												type: "div",
												props: {
													style: {
														display: "flex",
														alignItems: "flex-start",
													},
													children: [
														{
															type: "div",
															props: {
																style: {
																	width: "9px",
																	height: "62px",
																	backgroundColor: primaryColor,
																	borderRadius: "6px",
																	marginTop: "12px",
																	flexShrink: 0,
																},
															},
														},
														{
															type: "div",
															props: {
																style: {
																	fontSize: "62px",
																	fontWeight: 700,
																	color: textColor,
																	marginLeft: "24px",
																	lineHeight: 1.24,
																	overflow: "hidden",
																	textOverflow: "ellipsis",
																	lineClamp: 3,
																	WebkitLineClamp: 3,
																	WebkitBoxOrient: "vertical",
																	display: "flex",
																	flexDirection: "column",
																},
																children: post.data.title,
															},
														},
													],
												},
											},
											...(description
												? [
														{
															type: "div",
															props: {
																style: {
																	fontSize: "28px",
																	color: subtleTextColor,
																	paddingLeft: "33px",
																	lineHeight: 1.45,
																	overflow: "hidden",
																	textOverflow: "ellipsis",
																	lineClamp: 2,
																	WebkitLineClamp: 2,
																	WebkitBoxOrient: "vertical",
																	display: "flex",
																	flexDirection: "column",
																},
																children: description,
															},
														},
													]
												: []),
										],
									},
								},
								{
									type: "div",
									props: {
										style: {
											display: "flex",
											justifyContent: "space-between",
											alignItems: "center",
											width: "100%",
										},
										children: [
											{
												type: "div",
												props: {
													style: {
														display: "flex",
														alignItems: "center",
														gap: "18px",
													},
													children: [
														{
															type: "img",
															props: {
																src: "og-avatar",
																width: 54,
																height: 54,
																style: {
																	borderRadius: "50%",
																	width: 54,
																	height: 54,
																	objectFit: "cover",
																},
															},
														},
														{
															type: "div",
															props: {
																style: {
																	display: "flex",
																	flexDirection: "column",
																	gap: "2px",
																},
																children: [
																	{
																		type: "div",
																		props: {
																			style: {
																				fontSize: "26px",
																				fontWeight: 600,
																				color: textColor,
																			},
																			children: profileConfig.name,
																		},
																	},
																	{
																		type: "div",
																		props: {
																			style: {
																				fontSize: "21px",
																				color: subtleTextColor,
																			},
																			children: pubDate,
																		},
																	},
																],
															},
														},
													],
												},
											},
											...(hasSeal
												? [
														{
															type: "img",
															props: {
																src: "og-seal",
																width: 58,
																height: 58,
																style: {
																	width: 58,
																	height: 58,
																	objectFit: "contain",
																	opacity: 0.9,
																},
															},
														},
													]
												: []),
										],
									},
								},
							],
						},
					},
				],
			},
		},
		{
			width: 1200,
			height: 630,
			format: "png",
			images: {
				cache: "auto",
				sources: imageSources,
			},
			fonts: [{ name: "MiSans VF", data: miSansFont }],
			headers: OG_HEADERS,
		},
	);

	const pngBytes = Buffer.from(await rendered.arrayBuffer());
	writeCachedOgPng(cacheKey, pngBytes);
	return new Response(new Uint8Array(pngBytes), { headers: OG_HEADERS });
}
