import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { transformSync } from "esbuild";
import { DraftError } from "../server/drafts.js";
import { publicDistribution } from "../server/media-distribution.js";
import type { Media, MediaVariant } from "../shared/media.js";
import type { PublicMedia } from "../../src/utils/media-contract.js";

const r2Base = "https://admin-media.dcelysion.cn/library";
const tencentBase = "https://media-tx.dcelysion.cn/media/objects/verified";

const sha = (value: string) =>
	createHash("sha256").update(value).digest("hex");

function dynamicRecord(id: string): Media {
	const hdSha = sha(`${id}:hd`);
	const thumbSha = sha(`${id}:thumb`);
	const originalSha = sha(`${id}:original`);
	const hd: MediaVariant = {
		key: `${id}/hd-${hdSha}.avif`,
		sha256: hdSha,
		size: 2048,
		mime: "image/avif",
		ext: "avif",
		width: 1600,
		height: 900,
	};
	const thumb: MediaVariant = {
		key: `${id}/thumb-${thumbSha}.avif`,
		sha256: thumbSha,
		size: 512,
		mime: "image/avif",
		ext: "avif",
		width: 640,
		height: 360,
	};
	const original: MediaVariant = {
		key: `${id}/original-${originalSha}.jpg`,
		sha256: originalSha,
		size: 4096,
		mime: "image/jpeg",
		ext: "jpg",
		width: 1600,
		height: 900,
	};
	return {
		id,
		name: `${id}.jpg`,
		kind: "image",
		purpose: "dynamic",
		version: 1,
		original,
		dynamicVariants: { hd, thumb },
		transcodeState: "ready",
		specVersion: 1,
		local: "ready",
		privateCopy: "ready",
		publicCopy: "ready",
		publicKeys: [hd.key, thumb.key],
		tencentKeys: [hd.key, thumb.key],
		deliveryReceipts: {
			[hd.key]: { sha256: hd.sha256, size: hd.size, mime: hd.mime },
			[thumb.key]: {
				sha256: thumb.sha256,
				size: thumb.size,
				mime: thumb.mime,
			},
		},
		stage: "ready",
		error: null,
		attempt: 1,
		deleted: false,
		createdAt: "2026-09-30T00:00:00.000Z",
	};
}

const isDynamicIncomplete = (error: unknown) =>
	error instanceof DraftError &&
	error.status === 422 &&
	error.code === "MEDIA_DYNAMIC_INCOMPLETE";

async function loadOfflineResolver() {
	const dynamicServerPath = fileURLToPath(
		new URL("../../src/utils/dynamic-server.ts", import.meta.url),
	);
	const dynamicServerUrl = pathToFileURL(dynamicServerPath).href;
	const stubs: Record<string, string> = {
		"astro:assets":
			"export async function getImage(){ throw new Error('offline'); }",
		"astro:content":
			"export async function getCollection(){ throw new Error('offline'); }",
		"@astrojs/markdown-remark":
			"export async function createMarkdownProcessor(){ throw new Error('offline'); }",
		"remark-directive": "export default function remarkDirective(){}",
		"@/config/manifests/media-distribution.json": `export default ${JSON.stringify({
			version: 1,
			snapshot: "offline-dynamic-test",
			entries: [],
		})};`,
		"@/utils/bilibili-card-utils":
			"export function rehypeBilibiliCard(){} export function remarkLeafBilibiliDirective(){}",
		"@/utils/content-relations":
			"export function compactStandaloneAcgLinks(value){ return value; }",
		"@/utils/content-relations-server":
			"export async function getDynamicRelationsMap(){ return new Map(); } export function isLocalDynamicSource(){ return true; }",
		"@/utils/dynamic-share":
			"export function dynamicDetailPath(){ return ''; }",
		"@/utils/dynamic-utils":
			"export function collectDynamicTopics(){ return []; } export function dynamicSearchText(){ return ''; } export function dynamicSlug(){ return ''; } export function sortDynamics(value){ return value; }",
		"@/utils/media-contract":
			"export function parsePublicMediaManifest(value){ return value; }",
		"@/utils/url-utils": "export function url(value){ return value; }",
	};
	const stubUrl = (source: string) =>
		`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (Object.hasOwn(stubs, specifier))
				return { url: stubUrl(stubs[specifier]), shortCircuit: true };
			if (specifier === dynamicServerUrl)
				return { url: dynamicServerUrl, shortCircuit: true };
			return nextResolve(specifier, context);
		},
		load(url, context, nextLoad) {
			if (url.startsWith("data:text/javascript;base64,"))
				return {
					format: "module",
					shortCircuit: true,
					source: Buffer.from(
						url.slice("data:text/javascript;base64,".length),
						"base64",
					).toString("utf8"),
				};
			if (url === dynamicServerUrl) {
				const source = readFileSync(dynamicServerPath, "utf8");
				const transformed = transformSync(source, {
					loader: "ts",
					format: "esm",
					target: "es2022",
				}).code.replace(/import\.meta\.glob(?:<[^>]*>)?\([^)]*\)/gu, "({})");
				assert.ok(!transformed.includes("import.meta.glob"));
				return { format: "module", shortCircuit: true, source: transformed };
			}
			return nextLoad(url, context);
		},
	});
	try {
		return (await import(dynamicServerUrl)) as {
			resolveDynamicRemoteImage: (
				src: string,
				entries: readonly PublicMedia[],
			) =>
				| {
						alt: string;
						src: string;
						preview?: {
							src: string;
							width: number;
							height: number;
							srcSet?: string;
						};
				  }
				| undefined;
		};
	} finally {
		hooks.deregister();
	}
}

test("publicDistribution 为动态图片产出 hd/thumb 两条公开 AVIF 记录", () => {
	const record = dynamicRecord("dyn-public");
	const manifest = publicDistribution(
		[record],
		"snapshot-dynamic",
		r2Base,
		tencentBase,
	);
	assert.equal(manifest.entries.length, 2);
	const hd = record.dynamicVariants!.hd;
	const thumb = record.dynamicVariants!.thumb;
	const original = manifest.entries.find(
		(entry) => entry.variant === "original",
	);
	const preview = manifest.entries.find((entry) => entry.variant === "preview");
	assert.ok(original);
	assert.ok(preview);
	assert.equal(original.key, hd.key);
	assert.equal(original.mime, "image/avif");
	assert.equal(original.purpose, "dynamic");
	assert.equal(original.width, hd.width);
	assert.equal(original.height, hd.height);
	assert.ok(Number.isSafeInteger(original.width) && original.width! > 0);
	assert.ok(Number.isSafeInteger(original.height) && original.height! > 0);
	assert.equal(original.sha256, hd.sha256);
	assert.equal(original.defaultUrl, `${r2Base}/${hd.key}`);
	assert.equal(original.sources.tencent, `${tencentBase}/${hd.key}`);
	assert.equal(preview.key, thumb.key);
	assert.equal(preview.mime, "image/avif");
	assert.equal(preview.purpose, "dynamic");
	assert.equal(preview.width, thumb.width);
	assert.equal(preview.height, thumb.height);
	assert.ok(Number.isSafeInteger(preview.width) && preview.width! > 0);
	assert.ok(Number.isSafeInteger(preview.height) && preview.height! > 0);
	assert.equal(preview.sha256, thumb.sha256);
	assert.equal(preview.defaultUrl, `${r2Base}/${thumb.key}`);
	assert.equal(preview.sources.tencent, `${tencentBase}/${thumb.key}`);
	assert.ok(
		manifest.entries.every((entry) => entry.key !== record.original.key),
	);
	assert.ok(
		manifest.entries.every((entry) => !entry.key.includes("/original-")),
	);
});

test("动态清单缺档或元数据不一致均抛 MEDIA_DYNAMIC_INCOMPLETE", () => {
	const base = dynamicRecord("dyn-broken");
	const broken = (mutate: (record: Media) => void) => {
		const record = structuredClone(base);
		mutate(record);
		return record;
	};
	const cases: Array<[string, Media]> = [
		[
			"missing thumb",
			broken((record) => {
				delete (
					record.dynamicVariants as Partial<{
						hd: MediaVariant;
						thumb: MediaVariant;
					}>
				).thumb;
			}),
		],
		[
			"missing hd",
			broken((record) => {
				delete (
					record.dynamicVariants as Partial<{
						hd: MediaVariant;
						thumb: MediaVariant;
					}>
				).hd;
			}),
		],
		[
			"non avif",
			broken((record) => {
				record.dynamicVariants!.hd.mime = "image/webp";
			}),
		],
		[
			"missing width",
			broken((record) => {
				delete record.dynamicVariants!.hd.width;
			}),
		],
		[
			"missing height",
			broken((record) => {
				delete record.dynamicVariants!.thumb.height;
			}),
		],
		[
			"hd key equals original key",
			broken((record) => {
				record.dynamicVariants!.hd.key = record.original.key;
			}),
		],
		[
			"receipt mismatch",
			broken((record) => {
				const key = record.dynamicVariants!.hd.key;
				record.deliveryReceipts![key] = {
					...record.deliveryReceipts![key],
					sha256: sha("mismatch"),
				};
			}),
		],
	];
	for (const [name, record] of cases) {
		assert.throws(
			() => publicDistribution([record], "snapshot-broken", r2Base, tencentBase),
			isDynamicIncomplete,
			name,
		);
	}
});

test("清单 5000 条容量边界：2500 张通过，2501 张拒绝且不截断", () => {
	const records = Array.from({ length: 2500 }, (_, index) =>
		dynamicRecord(`cap-${String(index).padStart(5, "0")}`),
	);
	const manifest = publicDistribution(
		records,
		"snapshot-capacity",
		r2Base,
		tencentBase,
	);
	assert.equal(manifest.entries.length, 5000);
	assert.equal(records.length, 2500);

	records.push(dynamicRecord("cap-02500"));
	assert.throws(
		() => publicDistribution(records, "snapshot-overflow", r2Base, tencentBase),
		(error: unknown) => {
			if (
				!(error instanceof DraftError) ||
				error.status !== 422 ||
				error.code !== "MEDIA_MANIFEST_LIMIT"
			)
				return false;
			const details = error.details as { count?: number; limit?: number };
			return details.count === 5002 && details.limit === 5000;
		},
	);
	assert.equal(records.length, 2501);
});

test("离线前台解析动态远程图片：高清与缩略图、尺寸、srcSet 与本地图不误判", async () => {
	const record = dynamicRecord("dyn-offline");
	const manifest = publicDistribution(
		[record],
		"snapshot-offline",
		r2Base,
		tencentBase,
	);
	const entries = manifest.entries;
	const hdUrl = entries.find((entry) => entry.variant === "original")!.defaultUrl;
	const thumbUrl = entries.find((entry) => entry.variant === "preview")!.defaultUrl;
	const hd = record.dynamicVariants!.hd;
	const thumb = record.dynamicVariants!.thumb;
	const { resolveDynamicRemoteImage } = await loadOfflineResolver();
	const resolved = resolveDynamicRemoteImage(hdUrl, entries);
	assert.ok(resolved);
	assert.equal(resolved.alt, "");
	assert.equal(resolved.src, hdUrl);
	assert.ok(resolved.src.endsWith(".avif"));
	const preview = resolved.preview;
	assert.ok(preview);
	assert.equal(preview.src, thumbUrl);
	assert.ok(preview.src.endsWith(".avif"));
	assert.equal(preview.width, thumb.width);
	assert.equal(preview.height, thumb.height);
	assert.equal(
		preview.srcSet,
		`${thumbUrl} ${thumb.width}w, ${hdUrl} ${hd.width}w`,
	);
	assert.equal(resolveDynamicRemoteImage(thumbUrl, entries)?.src, hdUrl);
	assert.equal(resolveDynamicRemoteImage("./images/legacy.jpg", entries), undefined);
});
