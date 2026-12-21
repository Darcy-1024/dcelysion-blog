import type { CollectionEntry } from "astro:content";
import { Marked, type Token } from "marked";
import type { DynamicEntry } from "@/types/dynamic";
import { replaceWalineEmojiWithAlt } from "@/utils/waline-emoji";

export const sortDynamics = (
	entries: CollectionEntry<"dynamic">[],
): CollectionEntry<"dynamic">[] =>
	entries.sort((a, b) => {
		// 置顶优先，然后按发布时间降序
		if (a.data.pinned && !b.data.pinned) return -1;
		if (!a.data.pinned && b.data.pinned) return 1;
		return b.data.published.getTime() - a.data.published.getTime();
	});

export const dynamicSlug = (id: string): string =>
	id.replace(/\.(md|mdx)$/i, "");

export const dynamicAnchor = (id: string): string =>
	`dynamic-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

const bilibiliDirectivePattern = /::bilibili\{([^}]*)\}/g;

const topicPattern = /^[\p{L}\p{N}_-]+$/u;
const cssColorPattern =
	/^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const topicBoundary = /[\s\p{Ps}\p{Pi},.!?;:，。！？；：、…]/u;
const excludedHtmlTags = new Set([
	"a",
	"code",
	"pre",
	"script",
	"style",
	"svg",
]);

const topicLexer = new Marked({
	extensions: [
		{
			name: "dynamicDirective",
			level: "inline",
			start: (src) => src.search(/:{1,3}[\w-]+[[{]/),
			tokenizer(src) {
				const match =
					/^:{1,3}[\w-]+(\[(?:\\.|[^\]\\])*\])?(\{(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^{}"'])*\})?/.exec(
						src,
					);
				if (match && (match[1] || match[2])) {
					return { type: "dynamicDirective", raw: match[0] };
				}
			},
		},
	],
});

export function normalizeDynamicTopic(raw: string): string {
	const topic = raw.trim().replace(/^#+/, "").trim();
	return topicPattern.test(topic) &&
		/\p{L}/u.test(topic) &&
		!cssColorPattern.test(topic)
		? topic
		: "";
}

export function mergeDynamicTopics(
	bodyTopics: readonly string[],
	frontmatterTopics: readonly string[] = [],
): string[] {
	const topics = new Map<string, string>();
	for (const raw of [...bodyTopics, ...frontmatterTopics]) {
		const topic = normalizeDynamicTopic(raw);
		const key = topic.toLocaleLowerCase();
		if (topic && !topics.has(key)) topics.set(key, topic);
	}
	return [...topics.values()];
}

export function extractDynamicTopicsFromMarkdown(markdown: string): string[] {
	const candidates: string[] = [];
	const htmlTags: string[] = [];

	function visit(tokens: Token[], beforeTokens = ""): void {
		let preceding = beforeTokens;
		for (const token of tokens) {
			switch (token.type) {
				case "html": {
					if (token.block) break;
					const tag = /^<(\/?)([a-z]+)(?=[\s/>])/i.exec(token.raw);
					const name = tag?.[2].toLowerCase();
					if (name && excludedHtmlTags.has(name)) {
						if (tag?.[1]) {
							const index = htmlTags.lastIndexOf(name);
							if (index >= 0) htmlTags.length = index;
						} else if (name !== "svg" || !token.raw.endsWith("/>")) {
							htmlTags.push(name);
						}
					}
					preceding = " ";
					continue;
				}
				case "blockquote":
				case "paragraph":
					if (token.tokens) visit(token.tokens);
					break;
				case "list":
					for (const item of token.items) visit(item.tokens);
					break;
				case "table":
					for (const cell of [...token.header, ...token.rows.flat()]) {
						visit(cell.tokens);
					}
					break;
				case "em":
				case "strong":
				case "del":
					if (token.tokens) visit(token.tokens, preceding);
					break;
				case "text":
					if (token.tokens) {
						visit(token.tokens, preceding);
					} else if (htmlTags.length === 0) {
						for (const match of token.raw.matchAll(/#([\p{L}\p{N}_-]+)/gu)) {
							const before = match.index
								? token.raw[match.index - 1]
								: preceding;
							if (!before || topicBoundary.test(before))
								candidates.push(match[1]);
						}
					}
					break;
			}
			preceding = token.raw.slice(-1);
		}
	}

	visit(topicLexer.lexer(markdown));
	return mergeDynamicTopics(candidates);
}

export function collectDynamicTopics(
	markdown: string,
	frontmatterTopics?: readonly string[],
): string[] {
	return mergeDynamicTopics(
		extractDynamicTopicsFromMarkdown(markdown),
		frontmatterTopics,
	);
}

interface DynamicSearchQuery {
	topic: string;
	search: string;
}

export function parseDynamicSearchQuery(rawQuery: string): DynamicSearchQuery {
	const query = rawQuery.trim().toLocaleLowerCase();
	const match = /^#([\p{L}\p{N}_-]+)(?:\s+(.*))?$/su.exec(query);
	const topic = match ? normalizeDynamicTopic(match[1]) : "";
	return { topic, search: topic && match ? (match[2] ?? "") : query };
}

type DynamicTopicEntry = Pick<
	DynamicEntry,
	"published" | "searchText" | "topics"
>;

export function filterDynamicEntries<T extends DynamicTopicEntry>(
	entries: readonly T[],
	{
		year = "all",
		topic = "",
		search = "",
	}: { year?: string; topic?: string; search?: string },
): T[] {
	const selectedTopic = normalizeDynamicTopic(topic).toLocaleLowerCase();
	const query = parseDynamicSearchQuery(search);
	return entries.filter((entry) => {
		if (
			year !== "all" &&
			String(new Date(entry.published).getUTCFullYear()) !== year
		) {
			return false;
		}
		if (!entry.searchText.includes(query.search)) return false;
		const topics = (entry.topics ?? []).map((name) => name.toLocaleLowerCase());
		return (
			(!topic || (selectedTopic !== "" && topics.includes(selectedTopic))) &&
			(!query.topic || topics.includes(query.topic))
		);
	});
}

interface DynamicTopicStat {
	topic: string;
	count: number;
}

export function collectDynamicTopicStats(
	entries: readonly Pick<DynamicEntry, "topics">[],
): DynamicTopicStat[] {
	const stats = new Map<string, DynamicTopicStat>();
	for (const entry of entries) {
		for (const topic of mergeDynamicTopics(entry.topics ?? [])) {
			const key = topic.toLocaleLowerCase();
			const stat = stats.get(key);
			if (stat) stat.count++;
			else stats.set(key, { topic, count: 1 });
		}
	}
	return [...stats.values()].sort((a, b) => b.count - a.count);
}

const extractDirectiveSearchTerms = (body: string): string => {
	const terms: string[] = [];
	for (const match of body.matchAll(bilibiliDirectivePattern)) {
		const attrs = match[1] || "";
		for (const attr of attrs.matchAll(
			/\b(?:title|author|bvid|desc)=["']([^"']+)["']/g,
		)) {
			if (attr[1]) terms.push(attr[1]);
		}
	}
	return terms.join(" ");
};

type DynamicTextSource = Pick<CollectionEntry<"dynamic">, "body" | "data">;

export const dynamicPlainText = (entry: DynamicTextSource): string =>
	replaceWalineEmojiWithAlt(entry.body || "")
		.replace(bilibiliDirectivePattern, " ")
		.replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/<[^>]+>/g, " ")
		.replace(/(?<![\p{L}\p{N}])#/gu, " ")
		.replace(/[>*_`~[\]()-]/g, " ")
		.replace(/\s+/g, " ")
		.trim();

export const dynamicSearchText = (
	entry: DynamicTextSource,
	topics: string[] = collectDynamicTopics(entry.body || "", entry.data.topics),
): string =>
	[
		dynamicPlainText(entry),
		extractDirectiveSearchTerms(entry.body || ""),
		entry.data.location,
		...topics,
	]
		.filter(Boolean)
		.join(" ")
		.toLocaleLowerCase();

export const getDynamicImageSizes = (
	imageCount: number,
	index: number,
): string => {
	if (imageCount === 1) {
		return "(max-width: 48rem) calc(100vw - 5.75rem), 36rem";
	}
	if (imageCount === 3 && index === 0) {
		return "(max-width: 48rem) calc((100vw - 6rem) * 0.6667), 28rem";
	}
	if (imageCount === 5) {
		return index === 0
			? "(max-width: 48rem) calc((100vw - 6rem) / 2), 21rem"
			: "(max-width: 48rem) calc((100vw - 6.75rem) / 4), 10.5rem";
	}
	if (imageCount === 2 || imageCount === 4) {
		return "(max-width: 48rem) calc((100vw - 6rem) / 2), 14rem";
	}
	return "(max-width: 48rem) calc((100vw - 6.5rem) / 3), 14rem";
};
