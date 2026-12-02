import { getSortedPosts } from "@utils/content-utils";
import { getPostUrlBySlug } from "@utils/url-utils";
import type { APIRoute } from "astro";
import ts from "typescript";
import { siteConfig } from "@/config";

export const prerender = true;

function cleanBody(body: string, id: string): string {
	let depth = 0;
	let fence = "";
	let prose = "";
	let output = "";

	function flushProse() {
		const tokens =
			/(?<!`)(`+)(?!`)(?:(?!\r?\n[ \t]*\r?\n)[\s\S])*?(?<!`)\1(?!`)|<\/?llm-exclude[ \t]*>|^(?:import|export)(?=[ \t])/gim;
		let cursor = 0;
		for (let match = tokens.exec(prose); match; match = tokens.exec(prose)) {
			const token = match[0];
			if (!depth) output += prose.slice(cursor, match.index);
			cursor = tokens.lastIndex;
			if (token.startsWith("`")) {
				if (!depth) output += token;
			} else if (token.startsWith("<")) {
				depth += token.startsWith("</") ? -1 : 1;
				if (depth < 0) throw new Error(`[${id}] Unexpected </llm-exclude>`);
			} else {
				const source = ts.createSourceFile(
					"article.mdx.tsx",
					prose.slice(match.index),
					ts.ScriptTarget.Latest,
					false,
					ts.ScriptKind.TSX,
				);
				const statement = source.statements[0];
				if (
					statement &&
					(ts.isImportDeclaration(statement) ||
						ts.isExportDeclaration(statement) ||
						ts.isExportAssignment(statement) ||
						(ts.canHaveModifiers(statement) &&
							ts
								.getModifiers(statement)
								?.some(
									(modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
								)))
				) {
					cursor = tokens.lastIndex = match.index + statement.end;
				} else if (!depth) output += token;
			}
		}
		if (!depth) output += prose.slice(cursor);
		prose = "";
	}

	for (const line of body.split(/(?<=\n)/)) {
		const block = line.replace(/^(?: {0,3}>[ \t]?)+/, "");
		const marker = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(block);
		if (fence) {
			if (!depth) output += line;
			if (
				marker &&
				marker[1][0] === fence[0] &&
				marker[1].length >= fence.length &&
				!marker[2].trim()
			)
				fence = "";
		} else if (marker && (marker[1][0] === "~" || !marker[2].includes("`"))) {
			flushProse();
			fence = marker[1];
			if (!depth) output += line;
		} else {
			prose += line;
		}
	}
	flushProse();
	if (depth) throw new Error(`[${id}] Unclosed <llm-exclude>`);
	return output.trim();
}

export const GET: APIRoute = async ({ site }) => {
	const base = site ?? new URL(siteConfig.site_url);
	const posts = (await getSortedPosts()).filter(
		({ data }) => !data.draft && !data.encrypted && !data.llmExclude,
	);
	const sections = posts.map(({ id, data, body }) => {
		const link = new URL(getPostUrlBySlug(id), base).href;
		return `## ${data.title.replace(/\s+/g, " ")}\n\n<${link}>\n\n${cleanBody(body ?? "", id)}`;
	});
	return new Response(
		`\uFEFF# ${siteConfig.title}\n\n${sections.join("\n\n---\n\n")}\n`,
		{
			headers: { "Content-Type": "text/plain; charset=utf-8" },
		},
	);
};
