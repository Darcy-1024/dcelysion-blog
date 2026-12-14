export const memoImageTypes = [
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/avif",
	"image/gif",
] as const;
export const memoImageLimit = 8 * 1024 * 1024;
export const memoImagesLimit = 20 * 1024 * 1024;
export const memoImageCount = 9;
export const memoTextLimit = 20000;

export type MemoImageType = (typeof memoImageTypes)[number];
export type MemoImage = { id: string; filename: string };
export type DeskMemo = {
	id: string;
	content: string;
	created: string;
	visibility: "PUBLIC" | "PRIVATE" | "PROTECTED" | "SPACE";
	images: MemoImage[];
};
export type MemoHistory = {
	items: DeskMemo[];
	cursor: string;
	origin: string;
};
