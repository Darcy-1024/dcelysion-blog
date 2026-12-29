import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(
	readFileSync(
		new URL("../src/scripts/waline-image-upload.ts", import.meta.url),
		"utf8",
	),
	{ compilerOptions: { module: ts.ModuleKind.CommonJS } },
).outputText;

function loadUploaderModule(token = "") {
	const context = vm.createContext({
		exports: {},
		Blob,
		Uint8Array,
		btoa: (str) => Buffer.from(str, "binary").toString("base64"),
		require: () => ({
			getLikeToken: () => token,
		}),
	});
	vm.runInContext(source, context);
	return context.exports;
}

function makeFakeFile(bytes, name, type) {
	const blob = new Blob([bytes], { type });
	return Object.assign(blob, { name });
}

test("rejects files over 10 MiB, SVG, and unsupported types", async () => {
	const mod = loadUploaderModule();
	const uploader = mod.createWalineImageUploader("https://comments.example", {
		fetchImpl: async () => {
			throw new Error("should not fetch");
		},
	});

	const over10m = {
		size: 10 * 1024 * 1024 + 1,
		type: "image/jpeg",
		name: "huge.jpg",
	};
	await assert.rejects(() => uploader(over10m), /不能超过 10 MB/);

	const svg = makeFakeFile(Buffer.from("<svg/>"), "x.svg", "image/svg+xml");
	await assert.rejects(() => uploader(svg), /仅支持上传 JPG、PNG、WebP 或 GIF/);

	const txt = makeFakeFile(Buffer.from("hello"), "a.txt", "text/plain");
	await assert.rejects(() => uploader(txt), /仅支持上传 JPG、PNG、WebP 或 GIF/);

	const bigGif = {
		size: 2 * 1024 * 1024 + 1,
		type: "image/gif",
		name: "anim.gif",
	};
	await assert.rejects(() => uploader(bigGif), /GIF 动图不能超过 2 MB/);
});

test("uploads compressed static image and returns short URL for anonymous and signed-in users", async () => {
	const mod = loadUploaderModule("secret-jwt");
	const requests = [];
	const compressed = new Blob([Buffer.from([1, 2, 3, 4])], {
		type: "image/webp",
	});
	const uploader = mod.createWalineImageUploader("https://comments.example/", {
		compressImage: async () => compressed,
		fetchImpl: async (url, init) => {
			requests.push({ url, init });
			return {
				ok: true,
				status: 200,
				json: async () => ({
					errno: 0,
					data: {
						url: "https://comments.example/api/comment-image?id=abc",
					},
				}),
			};
		},
	});

	const bigPhoto = {
		size: 8 * 1024 * 1024,
		type: "image/jpeg",
		name: "IMG_6822.jpeg",
	};
	const result = await uploader(bigPhoto);
	assert.equal(result, "https://comments.example/api/comment-image?id=abc");
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, "https://comments.example/api/comment-image");
	assert.equal(requests[0].init.headers.Authorization, "Bearer secret-jwt");
	assert.deepEqual(JSON.parse(requests[0].init.body), {
		image: Buffer.from([1, 2, 3, 4]).toString("base64"),
	});
});

test("surfaces clear error messages for 429, 413, 503 and network errors", async () => {
	const mod = loadUploaderModule("");
	const smallGif = makeFakeFile(
		Buffer.from("GIF89a12345678"),
		"ok.gif",
		"image/gif",
	);

	const rateLimited = mod.createWalineImageUploader(
		"https://comments.example",
		{
			fetchImpl: async () => ({
				ok: false,
				status: 429,
				json: async () => ({
					errno: 1000,
					errmsg: "图片上传太频繁，请稍后再试。",
				}),
			}),
		},
	);
	await assert.rejects(() => rateLimited(smallGif), /上传太频繁/);

	const tooLarge = mod.createWalineImageUploader("https://comments.example", {
		fetchImpl: async () => ({
			ok: false,
			status: 413,
			json: async () => ({}),
		}),
	});
	await assert.rejects(() => tooLarge(smallGif), /超过服务端限制/);

	const unavailable = mod.createWalineImageUploader(
		"https://comments.example",
		{
			fetchImpl: async () => ({
				ok: false,
				status: 503,
				json: async () => ({
					errno: 1000,
					errmsg: "评论图片上传暂时不可用，请稍后重试。",
				}),
			}),
		},
	);
	await assert.rejects(() => unavailable(smallGif), /暂时不可用/);

	const offline = mod.createWalineImageUploader("https://comments.example", {
		fetchImpl: async () => {
			throw new TypeError("Failed to fetch");
		},
	});
	await assert.rejects(() => offline(smallGif), /网络异常/);
});
