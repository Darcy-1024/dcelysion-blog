import { cp, readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { safeFile } from "../server/executor.js";
import type { LocalReleases } from "../server/releases.js";
import type { Draft } from "../shared/contracts.js";
import { configurationPaths } from "../shared/configuration.js";
import { listenLocal } from "./local-listener.js";
import { buildPhaseThreeBlog } from "./phase3-blog-fixture.js";
import { FixtureBuild } from "./publish-fixture.js";

export class PhaseThreeBuild extends FixtureBuild {
	private last: { source: string; root: string } | undefined;

	constructor(private readonly reuseRoot?: string) {
		super();
	}

	// This opt-in QA shortcut reuses trusted output from an earlier fixture build only.
	private async verifiedFixtureRoot(source: string) {
		if (!this.reuseRoot) return;
		try {
			const root = await realpath(this.reuseRoot);
			const temporary = await realpath(tmpdir());
			if (!/^dc-blog-phase3-qa-[a-z0-9]+$/iu.test(relative(temporary, root)))
				return;
			const prior = await readFile(
				join(root, configurationPaths.settings),
				"utf8",
			);
			if (prior !== source) return;
			await readFile(join(root, "dist", "index.html"));
			await readFile(join(root, "dist", "pagefind", "pagefind.js"));
			console.log("Reused matching phase-three Astro fixture: " + root);
			return root;
		} catch {
			return;
		}
	}

	override async build(
		directory: string,
		id: string,
		draft: Draft,
		preview: boolean,
	) {
		if (draft.kind !== "settings" || this.fail)
			return super.build(directory, id, draft, preview);
		this.count++;
		const source = await readFile(
			join(directory, "input", configurationPaths.settings),
			"utf8",
		);
		if (this.last?.source !== source)
			this.last = {
				source,
				root:
					(await this.verifiedFixtureRoot(source)) ??
					(await buildPhaseThreeBlog(source)),
			};
		const target = join(directory, "artifact");
		await cp(join(this.last.root, "dist"), target, { recursive: true });
		return target;
	}
}

const type = new Map([
	[".html", "text/html; charset=utf-8"],
	[".xml", "application/xml; charset=utf-8"],
	[".txt", "text/plain; charset=utf-8"],
	[".js", "text/javascript"],
	[".css", "text/css"],
	[".json", "application/json"],
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".webp", "image/webp"],
	[".avif", "image/avif"],
	[".svg", "image/svg+xml"],
	[".woff2", "font/woff2"],
	[".pf_fragment", "application/octet-stream"],
]);

export async function phaseThreePublicServer(releases: LocalReleases) {
	const server = createServer(async (req, res) => {
		res.setHeader("cache-control", "no-store");
		res.setHeader("x-robots-tag", "noindex, nofollow");
		res.setHeader("referrer-policy", "no-referrer");
		res.setHeader("x-content-type-options", "nosniff");
		// A local visit cannot contact legacy widgets, remote media or production measurement endpoints.
		res.setHeader(
			"content-security-policy",
			[
				"default-src 'self'",
				"script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
				"style-src 'self' 'unsafe-inline'",
				"img-src 'self' data: blob:",
				"connect-src 'self'",
				"form-action 'none'",
				"base-uri 'none'",
			].join("; "),
		);
		try {
			const release = await releases.current();
			if (!release) throw new Error("No fixture release");
			const path = decodeURIComponent(
				new URL(req.url || "/", "http://127.0.0.1").pathname,
			);
			const name = path.slice(1) + (path.endsWith("/") ? "index.html" : "");
			const file = await safeFile(
				join(releases.root, "releases", release),
				name,
			);
			res.setHeader(
				"content-type",
				type.get(extname(name)) ?? "application/octet-stream",
			);
			res.end(await readFile(file));
		} catch {
			if (!res.headersSent) res.writeHead(404);
			res.end();
		}
	});
	const addr = await listenLocal(server);
	return {
		origin: "http://127.0.0.1:" + addr.port,
		close: () => server.close(),
	};
}
