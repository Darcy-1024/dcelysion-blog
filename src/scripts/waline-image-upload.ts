import { getLikeToken } from "./content-like-auth";

export const MAX_COMMENT_IMAGE_INPUT_BYTES: number = 10 * 1024 * 1024;
export const MAX_COMMENT_IMAGE_UPLOAD_BYTES: number = 2 * 1024 * 1024;
const DIRECT_STATIC_UPLOAD_BYTES = 512 * 1024;
const TARGET_COMPRESSED_BYTES = Math.floor(1.5 * 1024 * 1024);
const MAX_DIMENSION = 1920;

const ALLOWED_MIME_TYPES = new Set([
	"image/jpeg",
	"image/jpg",
	"image/png",
	"image/webp",
	"image/gif",
]);

const EXTENSION_MIME_MAP: Record<string, string> = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
	gif: "image/gif",
};

function inferMimeType(file: Pick<File, "type" | "name">): string {
	const rawType = (file.type || "").toLowerCase().trim();
	if (rawType === "image/jpg") return "image/jpeg";
	if (ALLOWED_MIME_TYPES.has(rawType)) return rawType;
	if (rawType) return "";
	const ext = (file.name || "").split(".").pop()?.toLowerCase() || "";
	return EXTENSION_MIME_MAP[ext] || "";
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const chunkSize = 0x8000;
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += chunkSize) {
		binary += String.fromCharCode(
			...bytes.subarray(offset, offset + chunkSize),
		);
	}
	return btoa(binary);
}

async function blobToBase64(blob: Blob): Promise<string> {
	return arrayBufferToBase64(await blob.arrayBuffer());
}

function loadHtmlImage(file: Blob): Promise<{
	width: number;
	height: number;
	draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
	cleanup: () => void;
}> {
	return new Promise((resolve, reject) => {
		const url = URL.createObjectURL(file);
		const img = new Image();
		img.onload = () => {
			resolve({
				width: img.naturalWidth || img.width,
				height: img.naturalHeight || img.height,
				draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
				cleanup: () => URL.revokeObjectURL(url),
			});
		};
		img.onerror = () => {
			URL.revokeObjectURL(url);
			reject(new Error("无法读取图片内容，请更换其他图片重试。"));
		};
		img.src = url;
	});
}

function canvasToBlob(
	canvas: HTMLCanvasElement,
	type: string,
	quality: number,
): Promise<Blob | null> {
	return new Promise((resolve) => {
		canvas.toBlob((blob) => resolve(blob), type, quality);
	});
}

async function compressStaticImage(file: File): Promise<Blob> {
	if (typeof document === "undefined" || typeof Image === "undefined") {
		if (file.size <= MAX_COMMENT_IMAGE_UPLOAD_BYTES) return file;
		throw new Error("当前环境无法压缩大图，请先将图片压缩至 2 MB 以内再上传。");
	}

	const decoded = await loadHtmlImage(file);
	try {
		const { width, height } = decoded;
		if (!width || !height) {
			throw new Error("无法读取图片尺寸，请更换其他图片重试。");
		}
		if (
			file.size <= DIRECT_STATIC_UPLOAD_BYTES &&
			width <= MAX_DIMENSION &&
			height <= MAX_DIMENSION
		) {
			return file;
		}

		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			if (file.size <= MAX_COMMENT_IMAGE_UPLOAD_BYTES) return file;
			throw new Error("浏览器暂不支持图片压缩，请先压缩至 2 MB 以内再上传。");
		}

		const dimensionSteps = [MAX_DIMENSION, 1440, 1080];
		const qualitySteps = [0.86, 0.76, 0.66, 0.54];
		const mimeCandidates = ["image/webp", "image/jpeg"];

		let smallestBlob: Blob | null = null;

		for (const maxEdge of dimensionSteps) {
			const scale = Math.min(1, maxEdge / Math.max(width, height));
			const targetW = Math.max(1, Math.round(width * scale));
			const targetH = Math.max(1, Math.round(height * scale));
			canvas.width = targetW;
			canvas.height = targetH;
			ctx.clearRect(0, 0, targetW, targetH);
			decoded.draw(ctx, targetW, targetH);

			for (const mime of mimeCandidates) {
				for (const quality of qualitySteps) {
					const candidate = await canvasToBlob(canvas, mime, quality);
					if (!candidate || candidate.size === 0) continue;
					if (!smallestBlob || candidate.size < smallestBlob.size) {
						smallestBlob = candidate;
					}
					if (candidate.size <= TARGET_COMPRESSED_BYTES) {
						return candidate;
					}
				}
			}
		}

		if (smallestBlob && smallestBlob.size <= MAX_COMMENT_IMAGE_UPLOAD_BYTES) {
			return smallestBlob;
		}
		if (file.size <= MAX_COMMENT_IMAGE_UPLOAD_BYTES) {
			return file;
		}
		throw new Error("图片压缩后仍超过 2 MB，请适当裁剪或降低分辨率后再试。");
	} finally {
		decoded.cleanup();
	}
}

export interface UploadDeps {
	fetchImpl?: typeof fetch;
	getToken?: () => string;
	compressImage?: (file: File) => Promise<Blob>;
}

export function createWalineImageUploader(
	serverURL: string,
	deps: UploadDeps = {},
): (file: File) => Promise<string> {
	const endpoint = `${serverURL.replace(/\/+$/, "")}/api/comment-image`;
	const fetchFn = deps.fetchImpl ?? fetch;
	const getToken = deps.getToken ?? getLikeToken;
	const compressImage = deps.compressImage ?? compressStaticImage;

	return async (file: File): Promise<string> => {
		if (!file || typeof file.size !== "number" || file.size <= 0) {
			throw new Error("请选择有效的图片文件。");
		}
		if (file.size > MAX_COMMENT_IMAGE_INPUT_BYTES) {
			throw new Error("图片大小不能超过 10 MB。");
		}

		const mimeType = inferMimeType(file);
		if (!mimeType) {
			throw new Error("仅支持上传 JPG、PNG、WebP 或 GIF 图片。");
		}

		let payloadBlob: Blob = file;
		if (mimeType === "image/gif") {
			if (file.size > MAX_COMMENT_IMAGE_UPLOAD_BYTES) {
				throw new Error("GIF 动图不能超过 2 MB，请压缩后再上传。");
			}
		} else {
			payloadBlob = await compressImage(file);
			if (payloadBlob.size > MAX_COMMENT_IMAGE_UPLOAD_BYTES) {
				throw new Error("图片压缩后仍超过 2 MB，请适当裁剪后再试。");
			}
		}

		const base64 = await blobToBase64(payloadBlob);
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};
		const token = getToken();
		if (token) {
			headers.Authorization = `Bearer ${token}`;
		}

		let response: Response;
		try {
			response = await fetchFn(endpoint, {
				method: "POST",
				headers,
				body: JSON.stringify({ image: base64 }),
			});
		} catch {
			throw new Error("图片上传网络异常，请检查网络后重试。");
		}

		let body: {
			errno?: number;
			errmsg?: string;
			data?: { url?: string };
		} | null = null;
		try {
			body = (await response.json()) as {
				errno?: number;
				errmsg?: string;
				data?: { url?: string };
			};
		} catch {
			body = null;
		}

		if (response.status === 429) {
			throw new Error(body?.errmsg || "图片上传太频繁，请稍后再试。");
		}
		if (response.status === 413) {
			throw new Error(
				body?.errmsg || "图片体积超过服务端限制，请换一张小一点的图片。",
			);
		}
		if (!response.ok || body?.errno !== 0 || !body?.data?.url) {
			throw new Error(body?.errmsg || "图片上传失败，请稍后重试。");
		}

		return body.data.url;
	};
}
