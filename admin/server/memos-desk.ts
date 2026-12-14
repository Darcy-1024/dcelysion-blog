import { createHash } from "node:crypto";
import sharp from "sharp";
import {
	type DeskMemo,
	type MemoHistory,
	type MemoImageType,
	memoImageCount,
	memoImageLimit,
	memoImagesLimit,
	memoImageTypes,
	memoTextLimit,
} from "../shared/memos.js";

export class MemosDeskError extends Error {
	constructor(
		public status: number,
		public code: string,
	) {
		super(code);
	}
}

export type DeskUpstream = (
	path: string,
	options?: { method?: "POST"; body?: object; limit?: number },
) => Promise<{ status: number; bytes: Buffer; type: string }>;

const badInput = () => new MemosDeskError(400, "MEMOS_INPUT");
const unavailable = () => new MemosDeskError(503, "MEMOS_UNAVAILABLE");
const unknown = () => new MemosDeskError(409, "MEMOS_WRITE_UNKNOWN");
const uid = "[A-Za-z0-9][A-Za-z0-9_-]{0,99}";
const memoPattern = new RegExp(`^memos/(?<id>${uid})$`, "u");
const attachmentPattern = new RegExp(`^attachments/(?<id>${uid})$`, "u");
const idPattern = new RegExp(`^${uid}$`, "u");
const memoRoute = "/api/v1/memos";
const attachmentRoute = "/api/v1/attachments";
type Json = Record<string, unknown>;
const object = (value: unknown): Json => {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw unavailable();
	return value as Json;
};

function json(bytes: Buffer) {
	try {
		return object(JSON.parse(bytes.toString("utf8")));
	} catch {
		throw unavailable();
	}
}

const types: Record<MemoImageType, { extension: string; format: string }> = {
	"image/jpeg": { extension: "jpg", format: "jpeg" },
	"image/png": { extension: "png", format: "png" },
	"image/webp": { extension: "webp", format: "webp" },
	"image/avif": { extension: "avif", format: "heif" },
	"image/gif": { extension: "gif", format: "gif" },
};

function imageResult(value: unknown, memoName: string) {
	const row = object(value);
	const id = attachmentPattern.exec(String(row.name))?.groups?.id;
	if (
		!id ||
		row.memo !== memoName ||
		row.externalLink ||
		typeof row.filename !== "string"
	)
		return null;
	if (typeof row.type !== "string" || !Object.hasOwn(types, row.type))
		return null;
	const size = Number(row.size);
	if (!Number.isSafeInteger(size) || size < 1 || size > memoImagesLimit)
		return null;
	return { id, filename: row.filename, type: row.type as MemoImageType, size };
}

function ownedMemo(row: Json, creator: string) {
	const id = memoPattern.exec(String(row.name))?.groups?.id;
	if (
		!id ||
		row.creator !== creator ||
		typeof row.content !== "string" ||
		typeof row.createTime !== "string" ||
		!Number.isFinite(Date.parse(row.createTime)) ||
		!["PUBLIC", "PRIVATE", "PROTECTED", "SPACE"].includes(
			String(row.visibility),
		) ||
		(row.attachments !== undefined && !Array.isArray(row.attachments))
	)
		throw unavailable();
	return {
		id,
		content: row.content,
		created: row.createTime,
		visibility: row.visibility as DeskMemo["visibility"],
		images: ((row.attachments ?? []) as unknown[])
			.map((attachment) => imageResult(attachment, String(row.name)))
			.filter((attachment) => attachment !== null),
	};
}

function displayMemo(memo: ReturnType<typeof ownedMemo>): DeskMemo {
	const orderedIds: string[] = [];
	const content = memo.content.replace(
		/\n\n!\[图片\]\(\/file\/attachments\/([0-9a-f]{32})\)(?=\n\n|$)/gu,
		(match, id: string) => {
			if (!memo.images.some((image) => image.id === id)) return match;
			orderedIds.push(id);
			return "";
		},
	);
	const images = [
		...new Set([...orderedIds, ...memo.images.map((image) => image.id)]),
	]
		.flatMap((id) => memo.images.filter((image) => image.id === id))
		.map(({ id, filename }) => ({ id, filename }));
	return { ...memo, content, images };
}

export function historyCursor(value: string) {
	if (value.length > 512 || !/^[a-zA-Z0-9_+=/-]*$/u.test(value))
		throw badInput();
	return value;
}

type WriteInput = {
	id: string;
	content: string;
	images: {
		id: string;
		type: MemoImageType;
		filename: string;
		content: string;
	}[];
};

export async function deskWriteInput(value: Json): Promise<WriteInput> {
	if (
		Object.keys(value).some(
			(key) => !["id", "content", "images"].includes(key),
		) ||
		typeof value.id !== "string" ||
		!/^[0-9a-f]{32}$/u.test(value.id) ||
		typeof value.content !== "string" ||
		Buffer.byteLength(value.content, "utf8") > memoTextLimit ||
		value.content.includes("\0") ||
		!Array.isArray(value.images) ||
		value.images.length > memoImageCount ||
		(!value.content.trim() && !value.images.length)
	)
		throw badInput();

	const id = value.id;
	let total = 0;
	const images: WriteInput["images"] = [];
	for (const [index, image] of value.images.entries()) {
		if (!image || typeof image !== "object" || Array.isArray(image))
			throw badInput();
		const raw = image as Json;
		const type = raw.type as MemoImageType;
		if (
			Object.keys(raw).some((key) => !["type", "content"].includes(key)) ||
			!memoImageTypes.includes(type) ||
			typeof raw.content !== "string" ||
			raw.content.length > Math.ceil(memoImageLimit / 3) * 4
		)
			throw badInput();
		const data = Buffer.from(raw.content, "base64");
		total += data.length;
		if (
			!data.length ||
			data.length > memoImageLimit ||
			total > memoImagesLimit ||
			data.toString("base64") !== raw.content
		)
			throw badInput();
		try {
			const meta = await sharp(data, {
				animated: true,
				limitInputPixels: 40_000_000,
			}).metadata();
			if (
				meta.format !== types[type].format ||
				(type === "image/avif" && meta.compression !== "av1") ||
				!meta.width ||
				!meta.height ||
				meta.width * meta.height > 40_000_000 ||
				(meta.pages ?? 1) > 100
			)
				throw badInput();
		} catch {
			throw badInput();
		}
		images.push({
			id: createHash("sha256")
				.update(`${id}:${index}:${type}:`)
				.update(data)
				.digest("hex")
				.slice(0, 32),
			type,
			filename: `image-${index + 1}.${types[type].extension}`,
			content: raw.content,
		});
	}
	return { id, content: value.content, images };
}

export async function listDeskMemos(
	upstream: DeskUpstream,
	creator: string,
	origin: string,
	cursor: string,
	archived: boolean,
): Promise<MemoHistory> {
	const params = new URLSearchParams({
		pageSize: "12",
		orderBy: "create_time desc,name desc",
		filter: `creator == "${creator}"`,
		...(archived ? { state: "ARCHIVED" } : {}),
		...(cursor ? { pageToken: cursor } : {}),
	});
	const result = await upstream(`${memoRoute}?${params}`);
	if (result.status !== 200) throw unavailable();
	const data = json(result.bytes);
	const items = data.memos ?? [];
	const next = data.nextPageToken ?? "";
	if (
		!Array.isArray(items) ||
		typeof next !== "string" ||
		(next && next === cursor)
	)
		throw unavailable();
	return {
		items: items.map((value) => displayMemo(ownedMemo(object(value), creator))),
		cursor: historyCursor(next),
		origin,
	};
}

async function imageRef(
	upstream: DeskUpstream,
	image: WriteInput["images"][number],
) {
	const lookup = async () => {
		const found = await upstream(`${attachmentRoute}/${image.id}`);
		if (found.status === 404) return null;
		if (found.status !== 200) throw unavailable();
		return json(found.bytes);
	};
	const query = new URLSearchParams({ attachmentId: image.id });
	let attachment = await lookup();
	if (!attachment) {
		try {
			const response = await upstream(`${attachmentRoute}?${query}`, {
				method: "POST",
				body: {
					type: image.type,
					filename: image.filename,
					content: image.content,
				},
			});
			if (response.status === 200) attachment = json(response.bytes);
			else if ([400, 413, 422, 429].includes(response.status))
				throw new MemosDeskError(422, "MEMOS_ATTACHMENT_REJECTED");
			else attachment = await lookup();
		} catch (cause) {
			if (cause instanceof MemosDeskError && cause.status < 500) throw cause;
			attachment = await lookup();
		}
	}
	const name = `attachments/${image.id}`;
	if (
		!attachment ||
		attachment.name !== name ||
		attachment.type !== image.type ||
		attachment.filename !== image.filename ||
		attachment.memo ||
		attachment.externalLink
	)
		throw new MemosDeskError(409, "MEMOS_ATTACHMENT_RETRY");
	return { name };
}

export async function sendDeskMemo(
	upstream: DeskUpstream,
	creator: string,
	input: WriteInput,
) {
	const { id, images } = input;
	const content =
		input.content +
		images
			.map((image) => `\n\n![图片](/file/attachments/${image.id})`)
			.join("");
	const attachmentIds = images.map((image) => image.id);
	const sameMemo = (value: Json) => {
		const memo = ownedMemo(value, creator);
		if (
			memo.id !== id ||
			memo.visibility !== "PUBLIC" ||
			value.state !== "NORMAL" ||
			memo.content !== content ||
			memo.images.length !== attachmentIds.length ||
			!attachmentIds.every((id) => memo.images.some((image) => image.id === id))
		)
			throw unknown();
		return displayMemo(memo);
	};
	const existing = async () => {
		const response = await upstream(`${memoRoute}/${id}`);
		if (response.status !== 200 && response.status !== 404) throw unavailable();
		return response.status === 200 ? sameMemo(json(response.bytes)) : null;
	};
	const alreadySent = await existing();
	if (alreadySent) return alreadySent;

	const profile = await upstream("/api/v1/instance/profile");
	if (profile.status !== 200) throw unavailable();
	const instance = json(profile.bytes);
	if (
		!["0.31.0", "v0.31.0"].includes(String(instance.version)) ||
		instance.demo ||
		instance.needsSetup
	)
		throw unavailable();

	const setting = await upstream("/api/v1/instance/settings/MEMO_RELATED");
	if (setting.status !== 200) throw unavailable();
	const { contentLengthLimit } = object(json(setting.bytes).memoRelatedSetting);
	if (
		!Number.isSafeInteger(contentLengthLimit) ||
		Number(contentLengthLimit) < 0
	)
		throw unavailable();
	if (
		contentLengthLimit &&
		Buffer.byteLength(content) > Number(contentLengthLimit)
	)
		throw new MemosDeskError(422, "MEMOS_TEXT_LIMIT");

	const attachments = [];
	for (const image of images) attachments.push(await imageRef(upstream, image));
	try {
		const result = await upstream(
			`${memoRoute}?${new URLSearchParams({ memoId: id })}`,
			{
				method: "POST",
				body: { content, visibility: "PUBLIC", attachments },
			},
		);
		if (result.status === 200) return sameMemo(json(result.bytes));
		if ([400, 403, 422, 429].includes(result.status))
			throw new MemosDeskError(422, "MEMOS_SEND_REJECTED");
	} catch (cause) {
		if (cause instanceof MemosDeskError && cause.status === 422) throw cause;
	}
	try {
		const verified = await existing();
		if (verified) return verified;
	} catch {
		// A write may have committed before the response failed.
	}
	throw unknown();
}

export async function deskMemoImage(
	upstream: DeskUpstream,
	creator: string,
	memoId: string,
	imageId: string,
) {
	if (!idPattern.test(memoId) || !idPattern.test(imageId)) throw badInput();
	const note = await upstream(`${memoRoute}/${memoId}`);
	const missing = new MemosDeskError(404, "MEMOS_IMAGE_MISSING");
	if (note.status !== 200) throw missing;
	const value = json(note.bytes);
	if (value.name !== `memos/${memoId}` || value.creator !== creator)
		throw missing;
	const image = ownedMemo(value, creator).images.find(
		(image) => image.id === imageId,
	);
	if (!image) throw missing;
	const blob = await upstream(`/file/attachments/${image.id}`, {
		limit: image.size,
	});
	if (
		blob.status !== 200 ||
		blob.type !== image.type ||
		blob.bytes.length !== image.size
	)
		throw missing;
	return blob;
}
