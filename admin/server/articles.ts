import { glob } from "glob";
import type { ArticlePage, ArticleRow, LiveIndex } from "../shared/articles.js";
import type { Draft } from "../shared/contracts.js";
import { frontmatter, inspect } from "../shared/editor.js";
import { contentIdentity } from "../shared/identity.js";
import { DraftError, hash, type DraftService } from "./drafts.js";

export async function articles(
	drafts: DraftService,
	owner: number,
	q: URLSearchParams,
	live: LiveIndex | null,
): Promise<ArticlePage> {
	const page = Number(q.get("page") || 1),
		size = Number(q.get("size") || 15);
	const status = q.get("status") || "all",
		search = (q.get("q") || "").trim().toLowerCase();
	if (
		!Number.isSafeInteger(page) ||
		page < 1 ||
		!Number.isInteger(size) ||
		size < 1 ||
		size > 50 ||
		!["all", "draft", "published"].includes(status) ||
		search.length > 150
	)
		throw new DraftError(400, "INPUT");
	const recent = q.get("recent") === "1";
	const rows: ArticleRow[] = [],
		categories = new Set<string>(),
		tags = new Set<string>(),
		covered = new Set<string>();
	function add(
		path: string,
		source: string,
		draft?: Draft,
		pushedHash?: string,
	) {
		const { values } = inspect(source, "posts");
		const contentId = draft?.contentId ?? contentIdentity(path, source).id;
		const normalized = live?.posts.get(contentId);
		const title = String(values.title || "未命名文章"),
			category = String(values.category || "");
		const labels = Array.isArray(values.tags)
			? values.tags.filter((v): v is string => typeof v === "string")
			: [];
		const state = normalized
			? "published"
			: draft || values.draft === true
				? "draft"
				: "unverified";
		const revised = !!normalized && normalized !== (pushedHash || hash(source));
		if (category) categories.add(category);
		for (const tag of labels) tags.add(tag);
		if (recent && (!draft || (normalized && !revised))) return;
		if (
			(status !== "all" && state !== status) ||
			(q.get("category") && q.get("category") !== category) ||
			(q.get("tag") && !labels.includes(q.get("tag")!))
		)
			return;
		if (
			search &&
			![title, ...labels, source.slice(frontmatter(source)?.bodyStart || 0)]
				.join("\n")
				.toLowerCase()
				.includes(search)
		)
			return;
		rows.push({
			path,
			contentId,
			draftId: draft?.id,
			copy: !!draft?.snapshot,
			title,
			category,
			tags: labels,
			cover: String(values.image || ""),
			updated: draft?.updatedAt || String(values.published || ""),
			state,
			revised,
		});
	}
	for (const { draft, pushedHash } of await drafts.articleDrafts(owner)) {
		if (!draft.snapshot) covered.add(draft.path);
		add(draft.path, draft.source, draft, pushedHash);
	}
	if (!recent) {
		const names = await glob("**/*.{md,mdx}", {
			cwd: await drafts.folder("posts"),
			nodir: true,
			follow: false,
		});
		for (const name of names) {
			const path = name.replaceAll("\\", "/");
			if (covered.has(path)) continue;
			const source = await drafts.readSource("posts", path);
			if (source !== null) add(path, source);
		}
	}
	const timestamp = (value: string) => {
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
	};
	rows.sort(
		(a, b) =>
			timestamp(b.updated) - timestamp(a.updated) ||
			b.updated.localeCompare(a.updated) ||
			a.path.localeCompare(b.path) ||
			(a.draftId || "").localeCompare(b.draftId || ""),
	);
	return {
		items: rows.slice((page - 1) * size, page * size),
		total: rows.length,
		pages: Math.ceil(rows.length / size),
		page,
		categories: [...categories].sort(),
		tags: [...tags].sort(),
		verified: !!live,
	};
}
