import assert from "node:assert/strict";
import test from "node:test";
import {
	encryptedCreationMetadata,
	getExplicitCreationType,
	isSafeSealImageUrl,
	postColophonTypes,
	resolveColophonDisplay,
	resolveOutdatedNotice,
	shouldShowSpoilerNotice,
} from "./post-creation-meta";

const typeLabels = {
	original: "原创",
	repost: "转载",
	translation: "翻译",
	collab: "合作",
	notes: "笔记",
};
const typeStamps = {
	original: "原创印",
	repost: "转载印",
	translation: "翻译印",
	collab: "合作印",
	notes: "笔记印",
};
const copy = { typeLabels, typeStamps };

test("未标注创作类型时只展示个人印章或指定标签", () => {
	for (const colophon of [undefined, true, {}, { note: "写作备注" }]) {
		assert.equal(getExplicitCreationType(colophon), undefined);
		assert.deepEqual(resolveColophonDisplay({ ...copy, colophon }), {
			show: true,
			creationType: undefined,
			typeLabel: undefined,
			stampText: "东方未晞",
			stampImage: undefined,
			stampImageDark: undefined,
			secondaryStampImage: undefined,
			secondaryStampImageDark: undefined,
		});
	}
	const result = resolveColophonDisplay({
		...copy,
		colophon: { label: "  特约撰稿  " },
	});
	assert.equal(result.typeLabel, "特约撰稿");
	assert.equal(result.creationType, undefined);
});

test("显式创作类型使用对应标签与印章，支持独立覆写", () => {
	for (const type of postColophonTypes) {
		const colophon = { type };
		assert.equal(getExplicitCreationType(colophon), type);
		const display = resolveColophonDisplay({ ...copy, colophon });
		assert.equal(display.typeLabel, typeLabels[type]);
		assert.equal(display.stampText, typeStamps[type]);
	}
	const siteColophon = {
		defaultStamp: " 博客署名 ",
		defaultStampImage: "/seal.svg",
	};
	const colophon = {
		type: "repost" as const,
		label: "经授权转载",
		stamp: " 自定义印 ",
		stampImage: " https://example.org/seal.svg ",
	};
	const display = resolveColophonDisplay({ ...copy, colophon, siteColophon });
	assert.equal(display.typeLabel, "经授权转载");
	assert.equal(display.stampText, "自定义印");
	assert.equal(display.stampImage, "https://example.org/seal.svg");
	const fallback = resolveColophonDisplay({
		...copy,
		colophon: { stamp: " ", stampImage: "//example.org/seal.svg" },
		siteColophon,
	});
	assert.equal(fallback.stampText, "博客署名");
	assert.equal(fallback.stampImage, "/seal.svg");
});

test("公告分类默认启用双印，支持单篇覆写开启或关闭", () => {
	const siteColophon = {
		defaultStampImage: "/han-light.svg",
		defaultStampImageDark: "/han-dark.svg",
		secondaryStampImage: "/jiudie-light.svg",
		secondaryStampImageDark: "/jiudie-dark.svg",
		pairCategories: ["公告"],
	};
	const announcement = resolveColophonDisplay({
		...copy,
		colophon: undefined,
		category: "公告",
		siteColophon,
	});
	assert.equal(announcement.stampImage, "/han-light.svg");
	assert.equal(announcement.secondaryStampImage, "/jiudie-light.svg");
	assert.equal(announcement.secondaryStampImageDark, "/jiudie-dark.svg");

	const normal = resolveColophonDisplay({
		...copy,
		colophon: undefined,
		category: "随笔",
		siteColophon,
	});
	assert.equal(normal.secondaryStampImage, undefined);

	const forcedPair = resolveColophonDisplay({
		...copy,
		colophon: { stampPair: true },
		category: "随笔",
		siteColophon,
	});
	assert.equal(forcedPair.secondaryStampImage, "/jiudie-light.svg");

	const forcedSingle = resolveColophonDisplay({
		...copy,
		colophon: { stampPair: false },
		category: "公告",
		siteColophon,
	});
	assert.equal(forcedSingle.secondaryStampImage, undefined);

	const customSecondary = resolveColophonDisplay({
		...copy,
		colophon: { secondaryStampImage: " https://example.org/seal2.svg " },
		category: "随笔",
		siteColophon,
	});
	assert.equal(
		customSecondary.secondaryStampImage,
		"https://example.org/seal2.svg",
	);
	assert.equal(customSecondary.secondaryStampImageDark, undefined);
});

test("任一关闭设置都隐藏落款", () => {
	assert.equal(
		resolveColophonDisplay({ ...copy, colophon: false }).show,
		false,
	);
	assert.equal(
		resolveColophonDisplay({ ...copy, colophon: { show: false } }).show,
		false,
	);
	assert.equal(
		resolveColophonDisplay({
			...copy,
			colophon: true,
			siteColophon: { enable: false },
		}).show,
		false,
	);
});

test("印款图片只接受站内路径和安全的 HTTPS URL", () => {
	for (const url of [
		"/seal.svg",
		"/images/印章.png?size=56",
		"https://example.org/a.svg",
	]) {
		assert.equal(isSafeSealImageUrl(url), true, url);
	}
	for (const url of [
		undefined,
		"",
		"image.svg",
		"//example.org/seal.svg",
		"/\\example.org/seal.svg",
		"/\texample.org/seal.svg",
		"javascript:alert(1)",
		"data:image/svg+xml,x",
		"http://example.org/seal.svg",
		"https://",
		"https:///example.org/a",
		"https://name@example.org/a",
		"https://example.org/a\nb",
	]) {
		assert.equal(isSafeSealImageUrl(url), false, String(url));
	}
});

test("过时提醒依次尊重总开关、即时提醒、单篇阈值、显式关闭与全局阈值", () => {
	const base = { enabled: true, globalDays: 30 };
	const closed = { show: false, threshold: 0 };
	assert.deepEqual(
		resolveOutdatedNotice({
			...base,
			enabled: false,
			outdated: true,
			outdatedThreshold: 5,
		}),
		closed,
	);
	assert.deepEqual(
		resolveOutdatedNotice({ ...base, outdated: true, outdatedThreshold: 5 }),
		{ show: true, threshold: 0 },
	);
	assert.deepEqual(
		resolveOutdatedNotice({ ...base, outdated: false, outdatedThreshold: 5 }),
		{ show: true, threshold: 5 },
	);
	assert.deepEqual(resolveOutdatedNotice({ ...base, outdatedThreshold: 0 }), {
		show: true,
		threshold: 0,
	});
	assert.deepEqual(resolveOutdatedNotice({ ...base, outdated: false }), closed);
	assert.deepEqual(resolveOutdatedNotice(base), { show: true, threshold: 30 });
	assert.deepEqual(resolveOutdatedNotice({ ...base, globalDays: 0 }), closed);
});

test("剧透提醒只用于明确标注的公开文章，加密投影剥离创作字段", () => {
	assert.equal(shouldShowSpoilerNotice({ encrypted: false }), false);
	assert.equal(
		shouldShowSpoilerNotice({ encrypted: false, spoiler: false }),
		false,
	);
	assert.equal(
		shouldShowSpoilerNotice({ encrypted: false, spoiler: true }),
		true,
	);
	assert.equal(
		shouldShowSpoilerNotice({ encrypted: true, spoiler: true }),
		false,
	);
	const source = {
		summary: "私有摘要",
		colophon: {
			type: "notes",
			note: "私有备注",
			location: "私有地点",
			label: "私有说明",
		},
		aiUsage: "none",
		contentKind: "record",
		spoiler: true,
		writingStatus: "ongoing",
		related: ["private-link"],
	};
	const publicData = { ...source, ...encryptedCreationMetadata };
	assert.deepEqual(Object.keys(publicData), Object.keys(source));
	assert.equal(JSON.stringify(publicData), "{}");
	assert.equal(source.aiUsage, "none");
});
