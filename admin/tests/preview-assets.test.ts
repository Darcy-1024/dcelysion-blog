import assert from "node:assert/strict";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { inlinePreviewAssets } from "../server/preview-assets.js";

test("preview embeds task-local styles and picture fallback without including outside files", async (t) => {
	const temp = await mkdtemp(join(tmpdir(), "dc-admin-preview-assets-"));
	const artifact = join(temp, "artifact");
	await mkdir(artifact);

	const layout = join(artifact, "layout.css");
	const image = join(artifact, "local.png");
	const outsideCSS = join(temp, "outside.css");
	const outsideImage = join(temp, "outside.png");
	t.after(async () => {
		await Promise.all([layout, image, outsideCSS, outsideImage].map(unlink));
		await rmdir(artifact);
		await rmdir(temp);
	});

	const localImage = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWIoAAAAASUVORK5CYII=",
		"base64",
	);
	const privateImage = Buffer.from("synthetic outside image bytes");
	await Promise.all([
		writeFile(
			layout,
			".card { color: rebeccapurple; } /* </StYlE><!-- sentinel --> */",
		),
		writeFile(image, localImage),
		writeFile(outsideCSS, "/* must stay outside the preview */"),
		writeFile(outsideImage, privateImage),
	]);

	const result = await inlinePreviewAssets(
		`<!doctype html><html><head>
<link rel="stylesheet" href="/layout.css?v=1&amp;theme=light">
<link rel="stylesheet" href="https://external.fixture.invalid/layout.css">
<link rel="stylesheet" href="/%2e%2e/outside.css">
</head><body>
<picture><source srcset="/local.png 1x, /local.png 2x">
<img src="/local.png" srcset="/local.png 1x, /local.png 2x" alt="预览图片"></picture>
<img src="//external.fixture.invalid/local.png" alt="外站图片">
<img src="/../outside.png" alt="任务外图片">
</body></html>`,
		artifact,
	);

	assert.ok(
		result.includes(
			'<style data-preview-href="/layout.css?v=1&amp;theme=light">.card { color: rebeccapurple; } /* \\3c /style><!-- sentinel --> */</style>',
		),
	);
	assert.equal(result.match(/<\/style/gi)?.length, 1);
	assert.ok(
		result.includes(
			`<img src="data:image/png;base64,${localImage.toString("base64")}" alt="预览图片">`,
		),
	);
	assert.doesNotMatch(result, /<source|srcset=/u);
	assert.ok(
		result.includes('href="https://external.fixture.invalid/layout.css"'),
	);
	assert.ok(result.includes('src="//external.fixture.invalid/local.png"'));
	assert.ok(result.includes('href="/%2e%2e/outside.css"'));
	assert.ok(result.includes('src="/../outside.png"'));
	assert.ok(!result.includes("must stay outside the preview"));
	assert.ok(!result.includes(privateImage.toString("base64")));
});

test("preview embeds local SVG and CSS images within the artifact budget", async (t) => {
	const temp = await mkdtemp(join(tmpdir(), "dc-admin-preview-images-"));
	const artifact = join(temp, "artifact");
	await mkdir(artifact);
	const files = {
		[join(artifact, "layout.css")]: `
.stamp { background: url(/stamp.svg#seal); }
.paper { background: url( '/paper tile.webp?v=2' ); }
.escaped { background: url("/%2e%2e/outside.svg"); }
.oversized { background: url(/oversized.png); }
.external { background: url(//external.fixture.invalid/stamp.svg); }
@font-face { src: url(/type.woff2); }
.word::before { content: 'url(/stamp.svg)'; }
/* url(/stamp.svg) */`,
		[join(artifact, "stamp.svg")]: '<svg xmlns="http://www.w3.org/2000/svg" id="seal"/>',
		[join(artifact, "paper tile.webp")]: "fixture paper bytes",
		[join(artifact, "oversized.png")]: Buffer.alloc(4 * 1024 * 1024 + 1),
		[join(temp, "outside.svg")]: "private SVG bytes",
	};
	t.after(async () => {
		await Promise.all(Object.keys(files).map(unlink));
		await rmdir(artifact);
		await rmdir(temp);
	});
	await Promise.all(Object.entries(files).map(([file, data]) => writeFile(file, data)));

	const result = await inlinePreviewAssets(
		'<link rel="stylesheet" href="/layout.css"><img src="/stamp.svg"><img src="/../outside.svg">',
		artifact,
	);
	const svg = Buffer.from(files[join(artifact, "stamp.svg")]).toString("base64");
	const paper = Buffer.from(files[join(artifact, "paper tile.webp")]).toString("base64");
	assert.ok(result.includes(`<img src="data:image/svg+xml;base64,${svg}">`));
	assert.ok(result.includes(`url("data:image/svg+xml;base64,${svg}#seal")`));
	assert.ok(result.includes(`url("data:image/webp;base64,${paper}")`));
	for (const unchanged of [
		'url("/%2e%2e/outside.svg")',
		'src="/../outside.svg"',
		"url(/oversized.png)",
		"url(//external.fixture.invalid/stamp.svg)",
		"url(/type.woff2)",
		"content: 'url(/stamp.svg)'",
		"/* url(/stamp.svg) */",
	]) assert.ok(result.includes(unchanged), unchanged);
	assert.ok(!result.includes(Buffer.from("private SVG bytes").toString("base64")));
});
