import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { slug as githubSlug } from "github-slugger";
import { globSync } from "glob";
import matter from "gray-matter";
import { fromHtml } from "hast-util-from-html";
import { Marked } from "marked";
import { visit } from "unist-util-visit";
import { resolveSiteRoot } from "./site-root";

const markdown = new Marked({
	renderer: { codespan: () => " ", image: () => " " },
});

const normalize = (text: string) =>
	text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, "");

function htmlText(html: string): string {
	const text: string[] = [];
	visit(fromHtml(html, { fragment: true }), "text", (node) => {
		text.push(node.value);
	});
	return text.join(" ");
}

function bodyMarkers(body: string, title: string): string[] {
	const markers = new Set<string>();
	const publicTitle = normalize(title);
	markdown.walkTokens(markdown.lexer(body), (token) => {
		if (
			token.type !== "paragraph" &&
			token.type !== "heading" &&
			!(token.type === "text" && token.tokens)
		)
			return;
		const prose = token.text
			.split("\n")
			.filter((line: string) => !line.trimStart().startsWith("::"))
			.join("\n");
		const chars = Array.from(
			normalize(htmlText(markdown.parseInline(prose, { async: false }))),
		);
		for (let i = 0; i + 20 <= chars.length; i += 48) {
			const marker = chars.slice(i, i + 48).join("");
			if (!publicTitle.includes(marker)) markers.add(marker);
		}
	});
	return [...markers];
}

function checkPrivacy(): void {
	const root = resolveSiteRoot();
	if (!existsSync(root))
		throw new Error("dist is missing. Run pnpm build first.");

	const posts = globSync("**/*.{md,mdx}", {
		cwd: "src/content/posts",
		posix: true,
	}).map((file) => {
		const { data, content } = matter(
			readFileSync(join("src/content/posts", file), "utf8"),
		);
		const slug = (
			data.slug
				? String(data.slug)
				: file
						.replace(/\.mdx?$/i, "")
						.split("/")
						.map((part) => githubSlug(part))
						.join("/")
						.replace(/\/index$/, "")
		).replace(/\.mdx?$/i, "");
		return {
			slug,
			title: String(data.title),
			draft: data.draft === true,
			encrypted: data.encrypted === true || Boolean(data.password?.trim()),
			content,
		};
	});
	const feeds = [
		"rss.xml",
		"atom.xml",
		"llms.txt",
		...globSync("{llms?*.txt,rss/index.html,atom/index.html}", {
			cwd: root,
			posix: true,
		}),
	].map((file) => {
		const raw = readFileSync(join(root, file), "utf8");
		const decoded = htmlText(
			raw.replaceAll("<![CDATA[", "").replaceAll("]]>", ""),
		);
		return { file, raw, text: normalize(htmlText(decoded)) };
	});
	const articlePages = new Map(
		globSync("posts/**/*.html", { cwd: root, posix: true }).map((file) => {
			const raw = readFileSync(join(root, file), "utf8");
			return [file, { file, raw, text: normalize(htmlText(raw)) }];
		}),
	);
	const fragmentFiles = globSync("pagefind/fragment/*.pf_fragment", {
		cwd: root,
		posix: true,
	});
	const manifest: { languages: Record<string, { page_count: number }> } =
		JSON.parse(
			readFileSync(join(root, "pagefind/pagefind-entry.json"), "utf8"),
		);
	const pageCount = Object.values(manifest.languages).reduce(
		(total, language) => total + language.page_count,
		0,
	);
	if (!pageCount || fragmentFiles.length < pageCount) {
		throw new Error("Pagefind search fragments are missing or incomplete.");
	}
	const fragments = fragmentFiles.map((file) => {
		const payload = gunzipSync(readFileSync(join(root, file))).toString("utf8");
		// Pagefind 1.x prefixes its compressed search result JSON with this marker.
		const header = "pagefind_dcd";
		if (!payload.startsWith(header))
			throw new Error(`Invalid Pagefind fragment: ${file}`);
		const { url, content }: { url: string; content: string } = JSON.parse(
			payload.slice(header.length),
		);
		return { file, url: decodeURI(url), text: normalize(content) };
	});

	const failures: string[] = [];
	let positiveControl = false;
	for (const { slug, title, draft, encrypted, content } of posts) {
		const route = `/posts/${slug}/`;
		const file = `posts/${slug}/index.html`;
		if (draft) {
			if (articlePages.has(file))
				failures.push(`Draft page generated: ${file}`);
			const encoded = `/posts/${slug.split("/").map(encodeURIComponent).join("/")}/`;
			for (const feed of feeds) {
				if (
					feed.raw.includes(route) ||
					feed.raw.includes(encoded) ||
					feed.text.includes(normalize(title))
				)
					failures.push(`Draft ${slug} found in ${feed.file}`);
			}
		}
		if (encrypted) {
			const markers = bodyMarkers(content, title);
			if (markers.length === 0)
				failures.push(`No distinct prose to check for ${slug}`);
			for (const artifact of [
				...articlePages.values(),
				...feeds,
				...fragments,
			]) {
				const raw = "raw" in artifact ? normalize(artifact.raw) : "";
				if (
					markers.some(
						(marker) => artifact.text.includes(marker) || raw.includes(marker),
					)
				) {
					failures.push(
						`Encrypted body from ${slug} found in ${artifact.file}`,
					);
				}
			}
		} else if (!draft && !positiveControl) {
			const article = articlePages.get(file);
			const markers = bodyMarkers(content, title);
			positiveControl =
				!!article &&
				fragments.some(
					(fragment) =>
						fragment.url === route &&
						markers.some(
							(marker) =>
								article.text.includes(marker) && fragment.text.includes(marker),
						),
				);
		}
	}
	if (!positiveControl)
		throw new Error("No public post body found in both HTML and Pagefind.");
	if (failures.length) throw new Error(failures.join("\n"));
	console.log(
		`Privacy check passed for ${root} (drafts, encrypted prose, and Pagefind positive control).`,
	);
}

checkPrivacy();
