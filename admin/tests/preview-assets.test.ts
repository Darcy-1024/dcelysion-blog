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
