import { lookup } from "node:dns/promises";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { slug as githubSlug } from "github-slugger";
import matter from "gray-matter";
import { isScalar, LineCounter, parseDocument } from "yaml";
import { commentConfig } from "../src/config/commentConfig";
import { deskSchema, resolveDesk } from "../src/config/contracts/desk";
import { dynamicConfig } from "../src/config/dynamicConfig";
import { friendsConfig } from "../src/config/friendsConfig";
import { desk, galleryFromManifest } from "../src/config/manifest-adapters";
import {
	isRouteEnabled,
	pageRegistry,
	resolvePageFlags,
} from "../src/config/pageRegistry";
import type { FriendLink } from "../src/types/friendsConfig";
import { dynamicDetailPath } from "../src/utils/dynamic-share";
import { nowPhotos } from "../src/utils/now-photos";
import { getSeriesSlug, removeFileExtension } from "../src/utils/url-utils";

const MARKDOWN_EXT = /\.(?:md|mdx|markdown)$/i;
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_CONCURRENCY = 6;
const USER_AGENT =
	"DcElysion-LinkHealthCheck/1.0 (+https://blog.dcelysion.cn/)";

const BLOCKED_V4 = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const) {
	BLOCKED_V4.addSubnet(address, prefix, "ipv4");
}

const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
const BLOCKED_V6 = new BlockList();
for (const [address, prefix] of [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3ffe::", 16],
	["3fff::", 20],
] as const) {
	BLOCKED_V6.addSubnet(address, prefix, "ipv6");
}

const PLACEHOLDER_HOSTS = new Set([
	"localhost",
	"example.com",
	"www.example.com",
	"example.org",
	"example.net",
	"example.invalid",
]);

export type LinkSeverity = "ok" | "warn" | "broken" | "skipped";

export type ExtractedLink = {
	kind: "wiki" | "markdown" | "image" | "html";
	raw: string;
	target: string;
	line: number;
};

export type InternalLinkFinding = {
	source: string;
	line: number;
	kind: ExtractedLink["kind"];
	target: string;
	status: LinkSeverity;
	reason: string;
};

export type ExternalProbeResult = {
	url: string;
	status: LinkSeverity;
	httpStatus?: number;
	finalUrl?: string;
	elapsedMs: number;
	reason: string;
	sources: { source: string; line: number }[];
};

export type FriendCheckField = {
	field: "siteurl" | "feed" | "imgurl";
	url: string;
	status: LinkSeverity;
	httpStatus?: number;
	finalUrl?: string;
	elapsedMs: number;
	reason: string;
};

export type FriendHealthResult = {
	title: string;
	siteurl: string;
	status: LinkSeverity;
	checks: FriendCheckField[];
};

export type HealthReport = {
	generatedAt: string;
	mode: "online" | "offline";
	scanned: {
		publicPosts: number;
		skippedPrivateOrDraftPosts: number;
		publicDynamics: number;
		skippedDraftDynamics: number;
		publicProjects: number;
		nowConfigLinks: number;
		enabledFriends: number;
	};
	summary: {
		internalTotal: number;
		internalBroken: number;
		internalWarn: number;
		externalTotal: number;
		externalOk: number;
		externalWarn: number;
		externalBroken: number;
		externalSkipped: number;
		friendsTotal: number;
		friendsOk: number;
		friendsWarn: number;
		friendsBroken: number;
	};
	internalIssues: InternalLinkFinding[];
	externalResults: ExternalProbeResult[];
	friendResults: FriendHealthResult[];
};

export type ProbeFetcher = (
	url: string,
	init: {
		method: "HEAD" | "GET";
		headers: Record<string, string>;
		signal: AbortSignal;
		redirect: "manual";
	},
) => Promise<{
	status: number;
	url?: string;
	headers?: Pick<Headers, "get">;
	body?: { cancel?: () => Promise<unknown> } | null;
}>;

type MarkdownDocument = {
	filePath: string;
	relPath: string;
	body: string;
	bodyStartLine: number;
};

type PostEntry = MarkdownDocument & {
	contentPath: string;
	postId: string;
	draft: boolean;
	encrypted: boolean;
	series: string;
};

type DynamicEntry = MarkdownDocument & {
	id: string;
	slug: string;
	draft: boolean;
};

type ProjectEntry = MarkdownDocument & { slug: string };

function isBlockedIp(address: string): boolean {
	const cleaned = address.replace(/^::ffff:/i, "");
	const family = isIP(cleaned);
	if (family === 4) return BLOCKED_V4.check(cleaned, "ipv4");
	if (family === 6) {
		return (
			!GLOBAL_V6.check(cleaned, "ipv6") || BLOCKED_V6.check(cleaned, "ipv6")
		);
	}
	return true;
}

export async function isSafePublicUrl(
	rawUrl: string,
	resolveHost: (host: string) => Promise<string[]> = async (host) => {
		const records = await lookup(host, { all: true, verbatim: true });
		return records.map((r) => r.address);
	},
): Promise<{ safe: boolean; reason?: string; parsed?: URL }> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { safe: false, reason: "INVALID_URL" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { safe: false, reason: "UNSUPPORTED_PROTOCOL" };
	}
	if (parsed.username || parsed.password) {
		return { safe: false, reason: "URL_CREDENTIALS" };
	}
	// URL.hostname includes brackets for IPv6 literals, unlike net.isIP.
	const host = parsed.hostname.toLowerCase().replace(/^\[|\]$|\.$/g, "");
	if (
		PLACEHOLDER_HOSTS.has(host) ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host.endsWith(".invalid")
	) {
		return { safe: false, reason: "PLACEHOLDER_OR_LOCAL_HOST" };
	}
	if (isIP(host)) {
		return isBlockedIp(host)
			? { safe: false, reason: "PRIVATE_IP_BLOCKED" }
			: { safe: true, parsed };
	}
	try {
		const addresses = await resolveHost(host);
		if (!addresses.length) return { safe: false, reason: "DNS_LOOKUP_FAILED" };
		if (addresses.some(isBlockedIp)) {
			return { safe: false, reason: "PRIVATE_IP_BLOCKED" };
		}
		return { safe: true, parsed };
	} catch {
		return { safe: false, reason: "DNS_LOOKUP_FAILED" };
	}
}

/**
 * Strip fenced code blocks and inline code spans while preserving line numbers
 * so extracted link line numbers remain accurate.
 */
export function stripCodePreservingLines(markdown: string): string {
	const lines = markdown.split(/\r?\n/);
	let fenceChar: "`" | "~" | null = null;
	let fenceLen = 0;

	const out = lines.map((line) => {
		const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1];
			const char = marker[0] as "`" | "~";
			if (!fenceChar) {
				fenceChar = char;
				fenceLen = marker.length;
				return "";
			}
			if (char === fenceChar && marker.length >= fenceLen) {
				fenceChar = null;
				fenceLen = 0;
				return "";
			}
		}
		if (fenceChar) return "";
		// Blank out inline code spans (`...`) on this line.
		return line.replace(/`+[^`]*`+/g, (m) => " ".repeat(m.length));
	});

	return out.join("\n");
}

function cleanLinkTarget(raw: string): string {
	let target = raw.trim();
	if (target.startsWith("<") && target.endsWith(">")) {
		target = target.slice(1, -1).trim();
	}
	// Strip optional markdown title: (url "title") or (url 'title')
	const spaceTitle = /^(\S+)\s+["'(]/.exec(target);
	if (spaceTitle) target = spaceTitle[1];
	return target.trim();
}

export function extractLinksFromMarkdown(
	markdown: string,
	startLine = 1,
): ExtractedLink[] {
	const cleaned = stripCodePreservingLines(markdown);
	const lines = cleaned.split("\n");
	const results: ExtractedLink[] = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const lineNo = startLine + i;

		// 1. Wiki links [[target]] or [[target|alias]] (skip ![[embed]])
		for (const match of line.matchAll(/(?<!!)\[\[([^[\]\n]+)\]\]/g)) {
			const value = match[1].trim();
			if (!value) continue;
			const pipeIdx = value.indexOf("|");
			const destination = (
				pipeIdx === -1 ? value : value.slice(0, pipeIdx)
			).trim();
			if (!destination) continue;
			results.push({
				kind: "wiki",
				raw: match[0],
				target: destination,
				line: lineNo,
			});
		}

		// 2. Markdown links & images: ![alt](target) and [text](target)
		for (const match of line.matchAll(/(!?)\[[^\]]*\]\(([^)\n]+)\)/g)) {
			const target = cleanLinkTarget(match[2]);
			if (!target) continue;
			results.push({
				kind: match[1] === "!" ? "image" : "markdown",
				raw: match[0],
				target,
				line: lineNo,
			});
		}

		// 3. HTML <a href="..."> and <img src="...">
		for (const match of line.matchAll(
			/<(?:a\b[^>]*\bhref|img\b[^>]*\bsrc)\s*=\s*["']([^"']+)["']/gi,
		)) {
			const target = match[1].trim();
			if (!target) continue;
			results.push({
				kind: "html",
				raw: match[0],
				target,
				line: lineNo,
			});
		}
	}

	return results;
}

function normalizeWikiContentPath(value: string): string {
	const contentPath = value
		.trim()
		.replaceAll("\\", "/")
		.replace(/^\.?\//, "")
		.replace(/\/+$/, "")
		.replace(MARKDOWN_EXT, "");
	const segments = contentPath.split("/").filter(Boolean);
	if (
		segments.length === 0 ||
		segments.some((segment) => segment === "." || segment === "..")
	) {
		return "";
	}
	const withoutPrefix = segments[0] === "posts" ? segments.slice(1) : segments;
	return withoutPrefix.length > 0 ? withoutPrefix.join("/") : "";
}

export function resolveWikiLinkTarget(
	destination: string,
	posts: Pick<PostEntry, "contentPath" | "postId" | "draft" | "filePath">[],
): { status: LinkSeverity; reason: string } {
	const hashIdx = destination.indexOf("#");
	const pageName =
		hashIdx === -1 ? destination : destination.slice(0, hashIdx).trim();
	const heading = hashIdx === -1 ? "" : destination.slice(hashIdx + 1).trim();

	// Same-page heading anchor [[#heading]]
	if (!pageName && heading) {
		return { status: "ok", reason: "SAME_PAGE_ANCHOR" };
	}

	const normalized = normalizeWikiContentPath(pageName);
	if (!normalized) {
		return { status: "broken", reason: "INVALID_WIKI_TARGET" };
	}

	// Step 1: frontmatter slug (postId)
	const bySlug = posts.find((p) => p.postId === normalized);
	if (bySlug) {
		return bySlug.draft
			? { status: "broken", reason: "WIKI_TARGET_IS_DRAFT" }
			: { status: "ok", reason: "WIKI_SLUG_MATCH" };
	}

	// Step 2: exact content path (including /index)
	const byPath = posts.find(
		(p) =>
			p.contentPath === normalized || p.contentPath === `${normalized}/index`,
	);
	if (byPath) {
		return byPath.draft
			? { status: "broken", reason: "WIKI_TARGET_IS_DRAFT" }
			: { status: "ok", reason: "WIKI_PATH_MATCH" };
	}

	// Step 3: unique bare filename
	if (!normalized.includes("/")) {
		const matches = posts.filter(
			(p) => path.basename(p.contentPath) === normalized,
		);
		if (matches.length === 1) {
			return matches[0].draft
				? { status: "broken", reason: "WIKI_TARGET_IS_DRAFT" }
				: { status: "ok", reason: "WIKI_BASENAME_MATCH" };
		}
		if (matches.length > 1) {
			return { status: "broken", reason: "WIKI_TARGET_AMBIGUOUS" };
		}
	}

	return { status: "broken", reason: "WIKI_TARGET_NOT_FOUND" };
}

function walkMarkdownFiles(dir: string, excludeUnderscores = true): string[] {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	const stack = [dir];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) continue;
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			if (
				entry.name.startsWith(".") ||
				(excludeUnderscores && entry.name.startsWith("_"))
			)
				continue;
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				stack.push(full);
			} else if (entry.isFile() && MARKDOWN_EXT.test(entry.name)) {
				out.push(full);
			}
		}
	}
	return out.sort();
}

function countFrontmatterLines(raw: string): number {
	const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(raw);
	if (!match) return 1;
	return match[0].split(/\r?\n/).length;
}

function hasEncryptedBody(data: Record<string, unknown>): boolean {
	return (
		data.encrypted === true ||
		(typeof data.password === "string" && data.password.trim().length > 0)
	);
}

function contentCollectionId(file: string, slug: unknown): string {
	return slug
		? String(slug)
		: removeFileExtension(file)
				.split("/")
				.map((segment) => githubSlug(segment))
				.join("/")
				.replace(/\/index$/, "");
}

function loadProjects(rootDir: string): ProjectEntry[] {
	const directory = path.join(rootDir, "src/content/projects");
	const projects: ProjectEntry[] = [];
	for (const filePath of walkMarkdownFiles(directory, false)) {
		if (!/\.mdx?$/.test(filePath)) continue;
		const raw = readFileSync(filePath, "utf8");
		const { data, content } = matter(raw);
		if (data.draft === true || hasEncryptedBody(data)) continue;
		const file = path.relative(directory, filePath).replaceAll("\\", "/");
		projects.push({
			filePath,
			relPath: path.relative(rootDir, filePath).replaceAll("\\", "/"),
			body: content,
			bodyStartLine: countFrontmatterLines(raw),
			slug: removeFileExtension(contentCollectionId(file, data.slug)),
		});
	}
	return projects;
}

function loadContent(rootDir: string): {
	allPosts: PostEntry[];
	publicPosts: PostEntry[];
	skippedPosts: number;
	allDynamics: DynamicEntry[];
	publicDynamics: DynamicEntry[];
	skippedDynamics: number;
} {
	const postsDir = path.join(rootDir, "src/content/posts");
	const dynamicDir = path.join(rootDir, "src/content/dynamic");

	const allPosts: PostEntry[] = [];
	for (const filePath of walkMarkdownFiles(postsDir)) {
		const raw = readFileSync(filePath, "utf8");
		const parsed = matter(raw);
		const data = (parsed.data ?? {}) as Record<string, unknown>;
		const contentPath = path
			.relative(postsDir, filePath)
			.replaceAll("\\", "/")
			.replace(MARKDOWN_EXT, "");
		const declaredSlug = typeof data.slug === "string" ? data.slug.trim() : "";
		const postId = declaredSlug || contentPath;
		const draft = data.draft === true;
		const encrypted = hasEncryptedBody(data);
		allPosts.push({
			filePath,
			relPath: path.relative(rootDir, filePath).replaceAll("\\", "/"),
			contentPath,
			postId,
			draft,
			encrypted,
			series: typeof data.series === "string" ? data.series.trim() : "",
			// Fail-closed: never retain body of draft or encrypted posts in memory.
			body: draft || encrypted ? "" : parsed.content,
			bodyStartLine: countFrontmatterLines(raw),
		});
	}

	const publicPosts = allPosts.filter((p) => !p.draft && !p.encrypted);
	const skippedPosts = allPosts.length - publicPosts.length;

	const allDynamics: DynamicEntry[] = [];
	for (const filePath of walkMarkdownFiles(dynamicDir)) {
		const raw = readFileSync(filePath, "utf8");
		const parsed = matter(raw);
		const data = (parsed.data ?? {}) as Record<string, unknown>;
		const relFromDir = path
			.relative(dynamicDir, filePath)
			.replaceAll("\\", "/");
		const id = contentCollectionId(relFromDir, data.slug);
		const draft = data.draft === true;
		allDynamics.push({
			filePath,
			relPath: path.relative(rootDir, filePath).replaceAll("\\", "/"),
			id,
			slug: id.replace(/\.(md|mdx)$/i, ""),
			draft,
			body: draft ? "" : parsed.content,
			bodyStartLine: countFrontmatterLines(raw),
		});
	}

	const publicDynamics = allDynamics.filter((d) => !d.draft);
	const skippedDynamics = allDynamics.length - publicDynamics.length;

	return {
		allPosts,
		publicPosts,
		skippedPosts,
		allDynamics,
		publicDynamics,
		skippedDynamics,
	};
}

function buildKnownRoutes(
	rootDir: string,
	publicPosts: PostEntry[],
	publicDynamics: DynamicEntry[],
	publicProjects: ProjectEntry[],
	seriesNames: string[],
	flags: ReturnType<typeof resolvePageFlags>,
	comments: Parameters<typeof isRouteEnabled>[2],
) {
	const postRoutes = new Set<string>();
	for (const post of publicPosts) {
		const cleaned = post.postId.replace(/\/index$/i, "");
		postRoutes.add(`/posts/${cleaned}/`);
		postRoutes.add(
			`/posts/${cleaned
				.split("/")
				.map((s) => encodeURIComponent(s))
				.join("/")}/`,
		);
	}
	const dynamicRoutes = new Set(
		publicDynamics.map(({ slug }) => `/dynamic/${slug}/`),
	);
	const galleryManifest = path.join(
		rootDir,
		"src/config/manifests/gallery.json",
	);
	const albums =
		flags.gallery && existsSync(galleryManifest)
			? galleryFromManifest(JSON.parse(readFileSync(galleryManifest, "utf8")))
					.albums
			: [];
	const sectionRoutes = new Set([
		...publicProjects.map(
			({ slug }) => `${pageRegistry.projects.path}${slug.normalize()}/`,
		),
		...seriesNames.map(
			(name) =>
				`${pageRegistry.series.path}${getSeriesSlug(name).normalize()}/`,
		),
		...albums.map(({ id }) => `${pageRegistry.gallery.path}${id}/`),
		// publicGallery always emits the generated album, including when it has no photos.
		`${pageRegistry.gallery.path}automatic/`,
	]);

	const staticRoutes = new Set([
		"/",
		"/about/",
		"/now/",
		"/archive/",
		"/categories/",
		"/tags/",
		"/search/",
		"/rss/",
		"/rss.xml",
		"/atom/",
		"/atom.xml",
		"/sitemap-index.xml",
		"/robots.txt",
		"/llms.txt",
		"/llms-full.txt",
		"/site.webmanifest",
		`${pageRegistry.gallery.path}automatic.json`,
		...Object.values(pageRegistry).map((route) => route.path),
		`${pageRegistry.dynamic.path}comments/`,
	]);

	return {
		checkRootRelative(rawPath: string): {
			status: LinkSeverity;
			reason: string;
		} {
			const clean = rawPath.split(/[?#]/)[0];
			if (!clean || clean === "/")
				return { status: "ok", reason: "ROOT_ROUTE" };

			// 1. Check static asset in public/
			const decoded = (() => {
				try {
					return decodeURIComponent(clean);
				} catch {
					return clean;
				}
			})();
			const publicCandidate = path.resolve(
				path.join(rootDir, "public"),
				decoded.replace(/^\/+/, ""),
			);
			const publicRoot = path.resolve(rootDir, "public");
			if (
				publicCandidate.startsWith(publicRoot + path.sep) &&
				existsSync(publicCandidate) &&
				statSync(publicCandidate).isFile()
			) {
				return { status: "ok", reason: "PUBLIC_ASSET" };
			}

			const withSlash = clean.endsWith("/") ? clean : `${clean}/`;
			const decodedWithSlash = decoded.endsWith("/") ? decoded : `${decoded}/`;

			// 2. Check pageRegistry guard first
			if (!isRouteEnabled(decodedWithSlash, flags, comments)) {
				return { status: "broken", reason: "ROUTE_DISABLED_IN_REGISTRY" };
			}

			// 3. Static routes
			if (
				staticRoutes.has(clean) ||
				staticRoutes.has(withSlash) ||
				staticRoutes.has(decodedWithSlash)
			) {
				return { status: "ok", reason: "STATIC_ROUTE" };
			}

			// 4. Dynamic content routes
			if (postRoutes.has(withSlash) || postRoutes.has(decodedWithSlash)) {
				return { status: "ok", reason: "POST_ROUTE" };
			}
			if (dynamicRoutes.has(withSlash) || dynamicRoutes.has(decodedWithSlash)) {
				return { status: "ok", reason: "DYNAMIC_ROUTE" };
			}
			if (
				sectionRoutes.has(decodedWithSlash) ||
				/^\/\d+\/$/.test(decodedWithSlash)
			) {
				return { status: "ok", reason: "DYNAMIC_SECTION_ROUTE" };
			}

			return { status: "broken", reason: "INTERNAL_ROUTE_NOT_FOUND" };
		},
	};
}

function loadNowSettings(rootDir: string) {
	const settingsPath = "src/config/manifests/settings.json";
	const defaultPath = "src/data/now.ts";
	const manifestPath = path.join(rootDir, settingsPath);
	const raw = existsSync(manifestPath)
		? readFileSync(manifestPath, "utf8")
		: undefined;
	const override =
		raw === undefined
			? undefined
			: deskSchema.optional().parse(JSON.parse(raw).desk);
	const settings = raw === undefined ? desk : resolveDesk(override);
	if (override?.now && raw !== undefined) {
		const lineCounter = new LineCounter();
		const document = parseDocument(raw, { lineCounter });
		return {
			settings,
			source: settingsPath,
			lineOf: (_target: string, key: (string | number)[]) => {
				const node = document.getIn(["desk", "now", ...key], true);
				return isScalar(node) && node.range
					? lineCounter.linePos(node.range[0]).line
					: 1;
			},
		};
	}
	const defaultSource = path.join(rootDir, defaultPath);
	const lines = existsSync(defaultSource)
		? readFileSync(defaultSource, "utf8").split(/\r?\n/)
		: [];
	return {
		settings,
		source: lines.length ? defaultPath : undefined,
		lineOf: (target: string) =>
			Math.max(
				1,
				lines.findIndex((line) => line.includes(JSON.stringify(target))) + 1,
			),
	};
}

export function inspectInternalLinks(rootDir: string): {
	scanned: {
		publicPosts: number;
		skippedPrivateOrDraftPosts: number;
		publicDynamics: number;
		skippedDraftDynamics: number;
		publicProjects: number;
		nowConfigLinks: number;
	};
	internalTotal: number;
	internalIssues: InternalLinkFinding[];
	externalRefs: Map<string, { source: string; line: number }[]>;
} {
	const {
		allPosts,
		publicPosts,
		skippedPosts,
		publicDynamics,
		skippedDynamics,
	} = loadContent(rootDir);
	const nowSettings = loadNowSettings(rootDir);
	const flags = resolvePageFlags(process.env, nowSettings.settings.pages);
	const comments = {
		showComment: dynamicConfig.showComment,
		type: nowSettings.settings.comments ? commentConfig.type : "none",
	};
	const projects = flags.projects ? loadProjects(rootDir) : [];
	const seriesNames = allPosts
		.filter((post) => !post.draft && post.series)
		.map((post) => post.series);
	const routes = buildKnownRoutes(
		rootDir,
		publicPosts,
		publicDynamics,
		projects,
		seriesNames,
		flags,
		comments,
	);
	const contentRoot = path.resolve(rootDir, "src/content");
	const internalIssues: InternalLinkFinding[] = [];
	const externalRefs = new Map<string, { source: string; line: number }[]>();
	let internalTotal = 0;

	const recordExternal = (url: string, source: string, line: number) => {
		const list = externalRefs.get(url) ?? [];
		list.push({ source, line });
		externalRefs.set(url, list);
	};

	const scanLinks = (
		filePath: string,
		relPath: string,
		links: ExtractedLink[],
	) => {
		for (const link of links) {
			const target = link.target;

			if (link.kind === "wiki") {
				internalTotal++;
				const res = resolveWikiLinkTarget(target, allPosts);
				if (res.status !== "ok") {
					internalIssues.push({
						source: relPath,
						line: link.line,
						kind: link.kind,
						target,
						status: res.status,
						reason: res.reason,
					});
				}
				continue;
			}

			// Ignore anchors, mailto, tel, javascript, data URLs
			if (
				target.startsWith("#") ||
				/^(?:mailto:|tel:|javascript:|data:)/i.test(target)
			) {
				continue;
			}

			// External HTTP(S) URLs
			if (/^https?:\/\//i.test(target)) {
				recordExternal(target, relPath, link.line);
				continue;
			}
			if (target.startsWith("//")) {
				recordExternal(`https:${target}`, relPath, link.line);
				continue;
			}

			// Root-relative path (/...)
			internalTotal++;
			if (target.startsWith("/")) {
				const res = routes.checkRootRelative(target);
				if (res.status !== "ok") {
					internalIssues.push({
						source: relPath,
						line: link.line,
						kind: link.kind,
						target,
						status: res.status,
						reason: res.reason,
					});
				}
				continue;
			}

			// Relative file path (./images/foo.avif, ../foo.md, etc.)
			const cleanRel = target.split(/[?#]/)[0];
			let decodedRel = cleanRel;
			try {
				decodedRel = decodeURIComponent(cleanRel);
			} catch {
				// Keep original if malformed percent-encoding
			}
			const resolved = path.resolve(path.dirname(filePath), decodedRel);
			if (!resolved.startsWith(contentRoot + path.sep)) {
				internalIssues.push({
					source: relPath,
					line: link.line,
					kind: link.kind,
					target,
					status: "broken",
					reason: "RELATIVE_PATH_OUTSIDE_CONTENT",
				});
				continue;
			}
			if (!existsSync(resolved)) {
				internalIssues.push({
					source: relPath,
					line: link.line,
					kind: link.kind,
					target,
					status: "broken",
					reason: "RELATIVE_FILE_NOT_FOUND",
				});
			}
		}
	};

	for (const doc of [...publicPosts, ...publicDynamics, ...projects]) {
		scanLinks(
			doc.filePath,
			doc.relPath,
			extractLinksFromMarkdown(doc.body, doc.bodyStartLine),
		);
	}

	let nowConfigLinks = 0;
	const {
		settings: { now },
		source,
		lineOf,
	} = nowSettings;
	if (source) {
		const links: ExtractedLink[] = [];
		for (const [index, { link }] of now.notes.entries()) {
			if (
				!link ||
				(link.path.startsWith("/") &&
					!isRouteEnabled(
						new URL(link.path, "https://invalid.local").pathname,
						flags,
					))
			)
				continue;
			const line = lineOf(link.path, ["notes", index, "link", "path"]);
			links.push({ kind: "html", raw: link.path, target: link.path, line });
		}
		if (flags.dynamic && now.photo) {
			const { entry, file } = now.photo;
			const target = dynamicDetailPath(entry);
			const line = lineOf(entry, ["photo", "entry"]);
			links.push({ kind: "html", raw: target, target, line });
			const dynamic = publicDynamics.find((item) => item.id === entry);
			const photoPath = path.join(rootDir, "src/content/dynamic/images", file);
			if (
				dynamic &&
				(!nowPhotos(dynamic.body).some((photo) => photo.file === file) ||
					!existsSync(photoPath) ||
					!statSync(photoPath).isFile())
			) {
				internalIssues.push({
					source,
					kind: "image",
					line: lineOf(file, ["photo", "file"]),
					target: file,
					status: "broken",
					reason: "NOW_PHOTO_NOT_FOUND_IN_DYNAMIC",
				});
				internalTotal++;
			}
		}
		nowConfigLinks = links.length;
		scanLinks(path.join(rootDir, source), source, links);
	}

	return {
		scanned: {
			publicPosts: publicPosts.length,
			skippedPrivateOrDraftPosts: skippedPosts,
			publicDynamics: publicDynamics.length,
			skippedDraftDynamics: skippedDynamics,
			publicProjects: projects.length,
			nowConfigLinks,
		},
		internalTotal,
		internalIssues,
		externalRefs,
	};
}

export async function probeSingleUrl(
	url: string,
	options: {
		timeoutMs: number;
		fetcher?: ProbeFetcher;
		skipSafetyCheck?: boolean;
	},
): Promise<{
	status: LinkSeverity;
	httpStatus?: number;
	finalUrl?: string;
	elapsedMs: number;
	reason: string;
}> {
	const started = performance.now();
	const doFetch: ProbeFetcher =
		options.fetcher ?? ((target, init) => fetch(target, init));

	const headers = {
		"user-agent": USER_AGENT,
		accept: "*/*",
	};

	const runMethod = async (method: "HEAD" | "GET") => {
		const controller = new AbortController();
		const timeout = new Promise<never>((_, reject) => {
			controller.signal.addEventListener(
				"abort",
				() => reject(controller.signal.reason),
				{ once: true },
			);
		});
		const timer = setTimeout(() => controller.abort(), options.timeoutMs);
		try {
			let target = url;
			for (let hop = 0; hop <= 20; hop++) {
				// Automatic redirects would skip validation for subsequent origins.
				if (!(options.fetcher && options.skipSafetyCheck)) {
					const check = await Promise.race([isSafePublicUrl(target), timeout]);
					if (!check.safe) {
						return { blocked: check.reason ?? "UNSAFE_URL" };
					}
				}
				const res = await Promise.race([
					doFetch(target, {
						method,
						headers:
							method === "GET"
								? { ...headers, range: "bytes=0-1023" }
								: headers,
						signal: controller.signal,
						redirect: "manual",
					}),
					timeout,
				]);
				await Promise.race([res.body?.cancel?.().catch(() => {}), timeout]);
				const location = res.headers?.get("location");
				if (![301, 302, 303, 307, 308].includes(res.status) || !location) {
					return { status: res.status, url: res.url || target };
				}
				target = new URL(location, target).href;
			}
			throw new Error("REDIRECT_LIMIT");
		} finally {
			clearTimeout(timer);
		}
	};

	try {
		let res = await runMethod("HEAD");
		// Many servers reject HEAD (403/405/501/400) even when GET works fine.
		if (res.status && [400, 403, 405, 501].includes(res.status)) {
			res = await runMethod("GET");
		}
		if (res.blocked !== undefined) {
			return {
				status: res.blocked === "DNS_LOOKUP_FAILED" ? "broken" : "skipped",
				elapsedMs: Math.round(performance.now() - started),
				reason: res.blocked,
			};
		}
		const elapsedMs = Math.round(performance.now() - started);
		const finalUrl = res.url && res.url !== url ? res.url : undefined;
		if (res.status >= 200 && res.status < 400) {
			return {
				status: "ok",
				httpStatus: res.status,
				finalUrl,
				elapsedMs,
				reason: `HTTP_${res.status}`,
			};
		}
		if (res.status === 403 || res.status === 429) {
			return {
				status: "warn",
				httpStatus: res.status,
				finalUrl,
				elapsedMs,
				reason:
					res.status === 429 ? "RATE_LIMITED" : "FORBIDDEN_OR_BOT_PROTECTED",
			};
		}
		return {
			status: "broken",
			httpStatus: res.status,
			finalUrl,
			elapsedMs,
			reason: `HTTP_${res.status}`,
		};
	} catch (cause) {
		const elapsedMs = Math.round(performance.now() - started);
		const name = cause instanceof Error ? cause.name : "";
		const msg = cause instanceof Error ? cause.message : String(cause);
		const reason =
			name === "AbortError" || name === "TimeoutError"
				? "TIMEOUT"
				: `NETWORK_ERROR: ${msg.slice(0, 120)}`;
		return { status: "broken", elapsedMs, reason };
	}
}

export async function mapWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const limit = Math.max(1, Math.min(concurrency, items.length || 1));
	const results = new Array<R>(items.length);
	let nextIndex = 0;

	await Promise.all(
		Array.from({ length: limit }, async () => {
			while (nextIndex < items.length) {
				const current = nextIndex++;
				results[current] = await worker(items[current], current);
			}
		}),
	);

	return results;
}

export async function runHealthCheck(options: {
	rootDir: string;
	offline?: boolean;
	skipExternal?: boolean;
	skipFriends?: boolean;
	timeoutMs?: number;
	concurrency?: number;
	friends?: FriendLink[];
	fetcher?: ProbeFetcher;
	skipSafetyCheck?: boolean;
}): Promise<HealthReport> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
	const offline = Boolean(options.offline);
	const skipExternal = offline || Boolean(options.skipExternal);
	const skipFriends = offline || Boolean(options.skipFriends);

	const internal = inspectInternalLinks(options.rootDir);
	// Strictly read-only filter; never mutates order or weights.
	const enabledFriends = (options.friends ?? friendsConfig).filter(
		(f) => f.enabled,
	);

	const probeCache = new Map<
		string,
		Promise<Awaited<ReturnType<typeof probeSingleUrl>>>
	>();
	const probeDedup = (url: string) => {
		let pending = probeCache.get(url);
		if (!pending) {
			pending = probeSingleUrl(url, {
				timeoutMs,
				fetcher: options.fetcher,
				skipSafetyCheck: options.skipSafetyCheck,
			});
			probeCache.set(url, pending);
		}
		return pending;
	};

	const externalUrls = [...internal.externalRefs.keys()].sort();
	const externalResults: ExternalProbeResult[] = skipExternal
		? []
		: await mapWithConcurrency(externalUrls, concurrency, async (url) => {
				const probed = await probeDedup(url);
				return {
					url,
					...probed,
					sources: internal.externalRefs.get(url) ?? [],
				};
			});

	const friendResults: FriendHealthResult[] = skipFriends
		? []
		: await mapWithConcurrency(enabledFriends, concurrency, async (friend) => {
				const targets: { field: FriendCheckField["field"]; url: string }[] = [
					{ field: "siteurl", url: friend.siteurl },
				];
				if (friend.feed) targets.push({ field: "feed", url: friend.feed });
				if (friend.imgurl)
					targets.push({ field: "imgurl", url: friend.imgurl });

				const checks: FriendCheckField[] = [];
				for (const item of targets) {
					const probed = await probeDedup(item.url);
					checks.push({ field: item.field, url: item.url, ...probed });
				}
				const siteCheck = checks[0];
				const status: LinkSeverity =
					siteCheck.status === "broken"
						? "broken"
						: checks.some((c) => c.status !== "ok")
							? "warn"
							: "ok";
				return {
					title: friend.title,
					siteurl: friend.siteurl,
					status,
					checks,
				};
			});

	return {
		generatedAt: new Date().toISOString(),
		mode: offline ? "offline" : "online",
		scanned: {
			...internal.scanned,
			enabledFriends: enabledFriends.length,
		},
		summary: {
			internalTotal: internal.internalTotal,
			internalBroken: internal.internalIssues.filter(
				(i) => i.status === "broken",
			).length,
			internalWarn: internal.internalIssues.filter((i) => i.status === "warn")
				.length,
			externalTotal: externalResults.length,
			externalOk: externalResults.filter((r) => r.status === "ok").length,
			externalWarn: externalResults.filter((r) => r.status === "warn").length,
			externalBroken: externalResults.filter((r) => r.status === "broken")
				.length,
			externalSkipped: externalResults.filter((r) => r.status === "skipped")
				.length,
			friendsTotal: friendResults.length,
			friendsOk: friendResults.filter((r) => r.status === "ok").length,
			friendsWarn: friendResults.filter((r) => r.status === "warn").length,
			friendsBroken: friendResults.filter((r) => r.status === "broken").length,
		},
		internalIssues: internal.internalIssues,
		externalResults,
		friendResults,
	};
}

export function formatMarkdownReport(report: HealthReport): string {
	const lines: string[] = [
		"# DcElysion 链接与友链只读健康巡检报告",
		"",
		`- 生成时间：${report.generatedAt}`,
		`- 模式：${report.mode}`,
		`- 扫描范围：公开文章 ${report.scanned.publicPosts} 篇（跳过草稿/加密 ${report.scanned.skippedPrivateOrDraftPosts} 篇）、公开动态 ${report.scanned.publicDynamics} 条（跳过草稿 ${report.scanned.skippedDraftDynamics} 条）、公开项目 ${report.scanned.publicProjects} 个、此刻配置链接 ${report.scanned.nowConfigLinks} 条、启用友链 ${report.scanned.enabledFriends} 个`,
		"",
		"## 摘要",
		"",
		`- 站内链接与 Wiki Link：共 ${report.summary.internalTotal} 处，异常 ${report.summary.internalBroken} 处，警告 ${report.summary.internalWarn} 处`,
		`- 外部链接：共 ${report.summary.externalTotal} 条（正常 ${report.summary.externalOk} / 警告 ${report.summary.externalWarn} / 异常 ${report.summary.externalBroken} / 跳过 ${report.summary.externalSkipped}）`,
		`- 友链存活：共 ${report.summary.friendsTotal} 个（正常 ${report.summary.friendsOk} / 警告 ${report.summary.friendsWarn} / 异常 ${report.summary.friendsBroken}）`,
	];

	if (report.internalIssues.length > 0) {
		lines.push("", "## 站内链接异常", "");
		for (const item of report.internalIssues) {
			lines.push(
				`- [${item.status.toUpperCase()}] \`${item.source}:${item.line}\` (${item.kind}) -> \`${item.target}\` — ${item.reason}`,
			);
		}
	}

	const badExternal = report.externalResults.filter(
		(r) => r.status === "broken" || r.status === "warn",
	);
	if (badExternal.length > 0) {
		lines.push("", "## 外部链接异常 / 警告", "");
		for (const item of badExternal) {
			const refs = item.sources
				.slice(0, 3)
				.map((s) => `${s.source}:${s.line}`)
				.join(", ");
			lines.push(
				`- [${item.status.toUpperCase()}] ${item.url} — ${item.reason} (${item.elapsedMs}ms) · 引用：${refs}`,
			);
		}
	}

	if (report.friendResults.length > 0) {
		lines.push("", "## 友链巡检明细", "");
		for (const friend of report.friendResults) {
			const details = friend.checks
				.map((c) => `${c.field}=${c.status}(${c.reason})`)
				.join(" · ");
			lines.push(
				`- [${friend.status.toUpperCase()}] **${friend.title}** (${friend.siteurl}) — ${details}`,
			);
		}
	}

	return `${lines.join("\n")}\n`;
}

async function main() {
	const { values } = parseArgs({
		options: {
			offline: { type: "boolean", default: false },
			"skip-external": { type: "boolean", default: false },
			"skip-friends": { type: "boolean", default: false },
			strict: { type: "boolean", default: false },
			timeout: { type: "string", default: String(DEFAULT_TIMEOUT_MS) },
			concurrency: { type: "string", default: String(DEFAULT_CONCURRENCY) },
			format: { type: "string", default: "markdown" },
			report: { type: "string" },
			help: { type: "boolean", short: "h", default: false },
		},
	});

	if (values.help) {
		process.stdout.write(
			`${[
				"用法：pnpm check:links [选项]",
				"  --offline             仅检查站内链接与 Wiki Link，不发网络请求",
				"  --skip-external       跳过正文与此刻配置中的外链探测",
				"  --skip-friends        跳过友链存活探测",
				"  --timeout <ms>        单请求超时（默认 8000）",
				"  --concurrency <n>     并发上限（默认 6）",
				"  --format <markdown|json> 输出格式（默认 markdown）",
				"  --report <path>       将报告写入指定文件（只读检查不会改写任何内容或配置）",
				"  --strict              存在 broken 项时返回非零退出码",
			].join("\n")}\n`,
		);
		return;
	}

	const timeoutMs = Number(values.timeout);
	const concurrency = Number(values.concurrency);
	if (
		!Number.isFinite(timeoutMs) ||
		timeoutMs < 500 ||
		timeoutMs > 60_000 ||
		!Number.isInteger(concurrency) ||
		concurrency < 1 ||
		concurrency > 20
	) {
		throw new Error("无效的 timeout (500..60000) 或 concurrency (1..20) 参数");
	}

	const report = await runHealthCheck({
		rootDir: process.cwd(),
		offline: values.offline,
		skipExternal: values["skip-external"],
		skipFriends: values["skip-friends"],
		timeoutMs,
		concurrency,
	});

	const output =
		values.format === "json"
			? `${JSON.stringify(report, null, 2)}\n`
			: formatMarkdownReport(report);

	if (values.report) {
		const targetPath = path.resolve(values.report);
		await mkdir(path.dirname(targetPath), { recursive: true });
		await writeFile(targetPath, output, "utf8");
		process.stdout.write(`巡检报告已输出至 ${values.report}\n`);
	} else {
		process.stdout.write(output);
	}

	const brokenCount =
		report.summary.internalBroken +
		report.summary.externalBroken +
		report.summary.friendsBroken;
	if (values.strict && brokenCount > 0) {
		process.exitCode = 1;
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
	void main();
}
