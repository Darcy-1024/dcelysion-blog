import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApi } from "../server/api.js";
import { JobService } from "../server/jobs.js";
import { fixture } from "./fixture.js";
import { FixtureBuild } from "./publish-fixture.js";

test("private previews apply explicit themes without changing the candidate or sandbox", async (t) => {
	const f = await fixture();
	const stateRoot = await mkdtemp(join(tmpdir(), "dc-admin-preview-fidelity-"));
	t.after(async () => {
		await f.db.close();
		await Promise.all([f.root, stateRoot].map((root) => rm(root, { recursive: true })));
	});
	const jobs = new JobService(
		{ repository: f.root, stateRoot, targets: [], mediaOrigins: [] },
		f.drafts, new FixtureBuild(), new Map(), "", f.adapter,
	);
	const { draft } = await f.drafts.create(7, {
		requestId: randomUUID(),
		kind: "posts",
		path: "preview-fidelity.md",
		source: "---\ntitle: Preview fixture\npublished: 2026-09-30\n---\n\nFixture text.\n",
	});
	const id = randomUUID();
	await f.db.query(
		`INSERT INTO dc_admin.jobs (id, owner_id, request_hash, draft_id, revision, snapshot, target, kind, status, effects)
		 VALUES ($1, 7, 'fixture', $2, $3, $4, '{}', 'preview', 'succeeded', '{"built":true}')`,
		[id, draft.id, draft.revision, draft],
	);
	const artifact = join(jobs.directory(id), "artifact");
	await mkdir(artifact, { recursive: true });
	const diagrams = '<svg class="mermaid-svg-light" viewBox="0 0 24 24"><a href="/mermaid-source"><text>Light</text></a></svg>' +
		'<svg class="mermaid-svg-dark" viewBox="0 0 24 24"><text>Dark</text></svg>';
	const opening = `<HTML lang="zh-CN" title='class="leave" > data-theme="leave"' CLASS='site dark' DATA-THEME=legacy>`;
	const html = `<!doctype html><!-- <html class="comment"> -->${opening}<head><link rel="stylesheet" href="/layout.css"></head><body>${diagrams}<img src="/stamp.svg" alt="seal"><div class="expressive-code"><pre>code</pre></div></body></html>`;
	const css = '.mermaid-svg-dark,.dark .mermaid-svg-light{display:none}.dark .mermaid-svg-dark{display:block}' +
		'[data-theme="one-dark-pro"] .expressive-code{color:white}[data-theme="one-light"] .expressive-code{color:black}' +
		'body{background-image:url(/stamp.svg)}@font-face{src:url(/face.woff2)}';
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1H0z"/></svg>';
	const files = { "index.html": html, "layout.css": css, "stamp.svg": svg };
	await Promise.all(Object.entries(files).map(([name, value]) => writeFile(join(artifact, name), value)));

	const api = createApi(f.config, f.auth, f.drafts, jobs);
	const server = createServer((req, res) => void api(req, res, new URL(req.url || "/", f.config.origin)));
	await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const prefix = `/api/previews/${id}/`;
	const url = `http://127.0.0.1:${address.port}${prefix}`;
	const anonymous = await fetch(url + "index.html?theme=dark");
	assert.equal(anonymous.status, 401);
	assert.equal((await anonymous.json()).error.code, "UNAUTHORIZED");
	const session = await f.auth.login("preview", "preview", "");
	assert.ok(session);
	const headers = { cookie: `dc_admin_local=${session.token}` };

	const themedOpening = (classes: string, theme: string) =>
		`<HTML class="${classes}" data-theme="${theme}" lang="zh-CN" title='class="leave" > data-theme="leave"'>`;
	const svgUrl = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
	for (const [query, expected] of [
		["?theme=dark", themedOpening("site dark", "one-dark-pro")],
		["?theme=light", themedOpening("site", "one-light")],
		["", opening],
		["?theme=auto", opening],
	]) {
		const response = await fetch(url + "index.html" + query, { headers });
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store, private");
		assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
		assert.equal(response.headers.get("x-content-type-options"), "nosniff");
		assert.equal(response.headers.get("referrer-policy"), "no-referrer");
		const csp = response.headers.get("content-security-policy")?.split(/;\s*/);
		for (const directive of ["default-src 'none'", "sandbox", "script-src 'none'", "connect-src 'none'"])
			assert.ok(csp?.includes(directive), directive);
		const result = await response.text();
		assert.ok(result.includes(`<!-- <html class="comment"> -->${expected}`));
		assert.ok(result.includes(diagrams));
		assert.ok(result.includes(`<img src="${svgUrl}" alt="seal">`));
		assert.ok(result.includes(`<style data-preview-href="${prefix}layout.css">`));
		assert.ok(result.includes('[data-theme="one-dark-pro"] .expressive-code{color:white}'));
		assert.ok(result.includes('[data-theme="one-light"] .expressive-code{color:black}'));
		assert.ok(result.includes(`background-image:url("${svgUrl}")`));
		assert.ok(result.includes(`src:url(${prefix}face.woff2)`));
	}
	const standalone = await fetch(url + "layout.css?theme=dark", { headers });
	assert.equal(standalone.status, 200);
	assert.equal(await standalone.text(), css.replaceAll("url(/", `url(${prefix}`));
	for (const [name, value] of Object.entries(files))
		assert.equal(await readFile(join(artifact, name), "utf8"), value);
});
