import { marked } from "marked";
import { nowPhotoFile } from "../config/contracts/desk.js";

// 只接受原动态正文里的本地 Markdown 配图，忽略代码示例、外链和越级路径。
export function nowPhotos(body: string): { file: string; alt: string }[] {
	const photos = new Map<string, string>();
	marked.walkTokens(marked.lexer(body), (token) => {
		if (token.type !== "image" || !token.href.startsWith("./images/")) return;
		try {
			const file = decodeURIComponent(token.href.slice("./images/".length));
			if (nowPhotoFile.test(file) && !photos.has(file))
				photos.set(file, token.text);
		} catch {
			// 非法 URL 编码不能用作本地文件名。
		}
	});
	return Array.from(photos, ([file, alt]) => ({ file, alt }));
}
