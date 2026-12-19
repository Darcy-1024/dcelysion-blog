import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
	tarListingArguments,
	validateArchiveEntries,
	verifyPayload,
} from "./download-blog-release.mjs";
import { packagePublicBlog } from "./package-public-blog.mjs";

test("archive boundary rejects traversal, links, duplicate and private members", () => {
	const names = [
		"cloudflare/",
		"cloudflare/assets/",
		"cloudflare/assets/index.html",
		"cloudflare/assets/posts/博客100天纪念/index.html",
		"edgeone/assets/__route/probe-v1.bin",
		"manifest.json",
	];
	assert.equal(
		validateArchiveEntries(
			names.join("\n"),
			["d", "d", "-", "-", "-", "-"].join("\n"),
		).size,
		6,
	);
	for (const name of [
		"/cloudflare/assets/index.html",
		"cloudflare/assets/../../secret",
		"C:/temp/file",
		"cloudflare/assets\\secret",
		"cloudflare/assets/.env",
		"edgeone/assets/assets/music/song.mp3",
		"cloudflare/assets/admin/index.html",
		"other/index.html",
	])
		assert.throws(() => validateArchiveEntries(name, "-"));
	for (const kind of ["l", "h", "b", "c", "p"])
		assert.throws(
			() => validateArchiveEntries("cloudflare/assets/index.html", kind),
			/ARCHIVE_LINK_OR_SPECIAL_FILE/,
		);
	assert.throws(
		() => validateArchiveEntries("manifest.json\nmanifest.json", "-\n-"),
		/INVALID_ARCHIVE_PATH/,
	);
});

test("Linux tar listings preserve literal UTF-8 archive paths", () => {
	assert.deepEqual(tarListingArguments("-tzf", "release.tar.gz", "linux"), [
		"--quoting-style=literal",
		"-tzf",
		"release.tar.gz",
	]);
	assert.deepEqual(tarListingArguments("-tzf", "release.tar.gz", "win32"), [
		"-tzf",
		"release.tar.gz",
	]);
});

test("release verification checks both payloads, source identity and unlisted files", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "dc-blog-download-test-"));
	const input = path.join(root, "input");
	await mkdir(input);
	for (const file of ["index.html", "404.html", "robots.txt"])
		await writeFile(path.join(input, file), `fixture ${file}`);
	const revision = "a".repeat(40);
	const output = path.join(root, "release");
	await packagePublicBlog({
		input,
		output,
		releaseId: `blog-${revision}`,
		sourceRevision: revision,
		buildProvenance: "github-actions",
	});
	const execute = promisify(execFile);
	const archive = path.join(root, "blog-public.tar.gz");
	await execute("tar", [
		"-czf",
		archive,
		"-C",
		output,
		"cloudflare",
		"edgeone",
		"manifest.json",
	]);
	const listing = await execute("tar", ["-tzf", archive]);
	const verbose = await execute("tar", ["-tvzf", archive]);
	validateArchiveEntries(listing.stdout, verbose.stdout);
	assert.equal(
		(await verifyPayload(output, revision)).sourceRevision,
		revision,
	);
	await assert.rejects(
		verifyPayload(output, "b".repeat(40)),
		/RELEASE_MANIFEST_INVALID/,
	);
	const target = path.join(output, "edgeone/assets/index.html");
	const original = await readFile(target);
	await writeFile(target, "tampered");
	await assert.rejects(
		verifyPayload(output, revision),
		/RELEASE_PAYLOAD_MISMATCH/,
	);
	await writeFile(target, original);
	await writeFile(
		path.join(output, "edgeone/assets/unlisted.txt"),
		"unexpected",
	);
	await assert.rejects(
		verifyPayload(output, revision),
		/RELEASE_UNLISTED_FILE/,
	);
});

test("shared-asset archives verify one public tree and reject extra payload files", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "dc-blog-shared-test-"));
	const input = path.join(root, "input");
	await mkdir(input);
	for (const file of ["index.html", "404.html", "robots.txt"])
		await writeFile(path.join(input, file), `fixture ${file}`);
	const revision = "a".repeat(40);
	const output = path.join(root, "release");
	await packagePublicBlog({
		input,
		output,
		releaseId: `blog-${revision}`,
		sourceRevision: revision,
		buildProvenance: "github-actions",
	});
	const execute = promisify(execFile);
	const archive = path.join(root, "blog-public.tar.gz");
	await execute("tar", [
		"-czf",
		archive,
		"-C",
		output,
		"cloudflare",
		"edgeone/edgeone.json",
		"manifest.json",
	]);
	const listing = await execute("tar", ["-tzf", archive]);
	const verbose = await execute("tar", ["-tvzf", archive]);
	const entries = validateArchiveEntries(listing.stdout, verbose.stdout);
	assert(!entries.has("edgeone/assets"));
	const extracted = path.join(root, "extracted");
	await mkdir(extracted);
	await execute("tar", ["-xzf", archive, "-C", extracted]);
	assert.equal(
		(await verifyPayload(extracted, revision, { sharedAssets: true }))
			.sourceRevision,
		revision,
	);
	await writeFile(
		path.join(extracted, "cloudflare/assets/index.html"),
		"tampered",
	);
	await assert.rejects(
		verifyPayload(extracted, revision, { sharedAssets: true }),
		/RELEASE_PAYLOAD_MISMATCH/,
	);
	await writeFile(
		path.join(extracted, "cloudflare/assets/index.html"),
		"fixture index.html",
	);
	await mkdir(path.join(extracted, "edgeone/assets"));
	await writeFile(
		path.join(extracted, "edgeone/assets/unlisted.txt"),
		"unexpected",
	);
	await assert.rejects(
		verifyPayload(extracted, revision, { sharedAssets: true }),
		/RELEASE_UNLISTED_FILE/,
	);
});
