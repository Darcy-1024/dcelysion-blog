import type { Element, ElementContent, Root } from "hast";
import { splitWalineEmojiText } from "../utils/waline-emoji.ts";

const SKIP_TAGS = new Set([
	"code",
	"pre",
	"script",
	"style",
	"textarea",
	"svg",
	"math",
]);

function transformChildren(children: ElementContent[]): ElementContent[] {
	const next: ElementContent[] = [];
	for (const child of children) {
		if (child.type === "text") {
			if (!child.value.includes(":")) {
				next.push(child);
				continue;
			}
			const parts = splitWalineEmojiText(child.value);
			if (parts.length === 1 && parts[0].type === "text") {
				next.push(child);
				continue;
			}
			for (const part of parts) {
				if (part.type === "text") {
					next.push({ type: "text", value: part.text });
				} else {
					const img: Element = {
						type: "element",
						tagName: "img",
						properties: {
							className: ["dynamic-emoji"],
							"data-no-gallery": "",
							src: part.emoji.url,
							alt: part.emoji.label,
							title: part.emoji.label,
							loading: "lazy",
							decoding: "async",
							referrerPolicy: "no-referrer",
						},
						children: [],
					};
					next.push(img);
				}
			}
		} else if (child.type === "element") {
			if (!SKIP_TAGS.has(child.tagName)) {
				child.children = transformChildren(child.children);
			}
			next.push(child);
		} else {
			next.push(child);
		}
	}
	return next;
}

export default function rehypeDynamicEmoji(): (
	tree: Root,
	file: { path?: string },
) => void {
	return (tree: Root, file: { path?: string }) => {
		if (!file.path?.replaceAll("\\", "/").includes("/src/content/dynamic/")) {
			return;
		}
		tree.children = transformChildren(tree.children as ElementContent[]);
	};
}
