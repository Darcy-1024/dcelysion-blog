import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { publicImage } from "../../src/config/contracts/album-reference.js";
import type { LiveIndex } from "../shared/articles.js";
import { inspect } from "../shared/editor.js";
import { contentIdentity, safeIdentity } from "../shared/identity.js";
import { hash } from "./drafts.js";
import { command, safeFile } from "./executor.js";

// Operator-owned, read-only mount, never a path or an assertion from the client.
// A checkout, push receipt, or installed release by itself cannot prove visibility.
// Pinned probe v1 and verification reports v1/v2. The standalone
// server bundle does not include release tooling.
const origins = {
	cloudflare: "https://blog.elysion.moe",
	edgeone: "https://blog.dcelysion.cn",
};
const legacyHomes = ["https://dcelysion.cn", "https://home.dcelysion.cn"];
const allHomes = [
	...legacyHomes,
	"https://www.dcelysion.cn",
	"https://elysion.moe",
];
const probePath = "/__route/probe-v1.bin";
const digest =
	"9ab5674dfb044ce308d393fc756a895a5808b8651dc9b5c6c506886369559d26";
function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
function pair(value: unknown): value is Record<string, unknown>[] {
	return Array.isArray(value) && value.length === 2 && value.every(record);
}
function sameVersion(v: unknown, sha: string, tree: string) {
	return (
		record(v) &&
		v.schema === 1 &&
		v.sourceRevision === sha &&
		v.releaseId === "blog-" + sha &&
		v.publicTreeSha256 === tree &&
		v.deploymentEligible === true &&
		v.buildProvenance === "github-actions" &&
		record(v.probe) &&
		v.probe.path === probePath &&
		v.probe.bytes === 32768 &&
		v.probe.sha256 === digest
	);
}
export function verifiedCommit(report: unknown, version: unknown) {
	if (
		!record(report) ||
		!record(version) ||
		report.passed !== true ||
		!Array.isArray(report.errors) ||
		report.errors.length ||
		!pair(report.routes)
	)
		return null;
	if (report.reportVersion !== undefined && report.reportVersion !== 2)
		return null;
	const homes = report.reportVersion === 2 ? allHomes : legacyHomes;
	const sha = report.expectedRevision;
	const tree = version.publicTreeSha256;
	if (
		typeof sha !== "string" ||
		!/^[0-9a-f]{40}$/.test(sha) ||
		typeof tree !== "string" ||
		!/^[0-9a-f]{64}$/.test(tree) ||
		!sameVersion(version, sha, tree)
	)
		return null;
	for (const [name, origin] of Object.entries(origins)) {
		const route = report.routes.find(
			(r) => r.source === name && r.origin === origin,
		);
		if (
			!route ||
			!Array.isArray(route.checks) ||
			route.checks.length !== homes.length ||
			!route.checks.every(record)
		)
			return null;
		if (
			report.reportVersion === 2 &&
			(!record(route.home) ||
				route.home.valid !== true ||
				route.home.status !== 200)
		)
			return null;
		for (const home of homes) {
			const check = route.checks.find((c) => c.homepageOrigin === home);
			if (
				!check ||
				!pair(check.results) ||
				!check.results.every((r) => r.valid === true && r.status === 200)
			)
				return null;
			const probe = check.results.find((r) => r.pathname === probePath);
			const observed = check.results.find(
				(r) => r.pathname === "/__route/version.json",
			);
			if (
				probe?.bytes !== 32768 ||
				probe.sha256 !== digest ||
				!sameVersion(observed?.version, sha, tree)
			)
				return null;
		}
	}
	return sha;
}
export function releaseReader(root: string, mount?: string) {
	let cached: LiveIndex | undefined;
	return async (): Promise<LiveIndex | null> => {
		if (!mount) return null;
		try {
			const dist = join(mount, "dist");
			const json = async (folder: string, name: string) =>
				JSON.parse(await readFile(await safeFile(folder, name), "utf8"));
			const sha = verifiedCommit(
				await json(mount, "verification.json"),
				await json(dist, "__route/version.json"),
			);
			if (!sha) return null;
			if (cached?.commit === sha) return cached;
			const posts = new Map<string, string>();
			const names = await command(
				"git",
				["ls-tree", "-r", "-z", sha, "--", "src/content/posts/"],
				root,
			);
			for (const record of names.split("\0")) {
				const match =
					/^100644 blob ([0-9a-f]{40})\tsrc\/content\/posts\/(.+\.mdx?)$/u.exec(
						record,
					);
				if (!match) continue;
				const source = await command(
					"git",
					["cat-file", "blob", match[1]],
					root,
				);
				const { id, reliable } = contentIdentity(match[2], source);
				const meta = inspect(source, "posts");
				if (
					!reliable ||
					!safeIdentity(id) ||
					meta.errors.length ||
					meta.values.draft === true
				)
					continue;
				try {
					await safeFile(dist, "posts/" + id + "/index.html");
				} catch {
					continue;
				}
				posts.set(id, hash(source));
			}
			let photos: LiveIndex["photos"] = [];
			let albumAvailable = false;
			try {
				const data: unknown = await json(dist, "gallery/automatic.json");
				if (
					Array.isArray(data) &&
					data.every(
						(p) =>
							record(p) &&
							typeof p.src === "string" &&
							publicImage(p.src) &&
							/^(?:https:\/\/|\/(?!\/))/.test(p.src) &&
							Array.isArray(p.sources) &&
							p.sources.every((s) => typeof s === "string"),
					)
				) {
					photos = data;
					albumAvailable = true;
				}
			} catch {
				/* Legacy releases do not provide the automatic album. */
			}
			cached = { commit: sha, posts, photos, albumAvailable };
			return cached;
		} catch {
			return null;
		}
	};
}
