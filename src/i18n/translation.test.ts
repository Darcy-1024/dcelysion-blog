import assert from "node:assert/strict";
import { test } from "node:test";
import I18nKey from "./i18nKey";
import { en } from "./languages/en";
import { ja } from "./languages/ja";
import { zh_CN } from "./languages/zh_CN";
import { buildSiteTranslation, getTranslation } from "./translation";

test("getTranslation resolves canonical locales, aliases, and fallback", () => {
	assert.equal(getTranslation("zh_CN"), zh_CN);
	assert.equal(getTranslation("ja_JP"), ja);
	assert.equal(getTranslation("en_US"), en);
	assert.equal(getTranslation("en_AU"), en);
	assert.equal(getTranslation("unknown-locale"), en);
});

test("buildSiteTranslation applies PUBLIC_SITE_LANG override and preserves zh_CN/en fallback", () => {
	const zhDict = buildSiteTranslation("zh-CN");
	assert.equal(zhDict[I18nKey.home], zh_CN[I18nKey.home]);

	const enDict = buildSiteTranslation("en-US");
	assert.equal(enDict[I18nKey.home], en[I18nKey.home]);

	const jaDict = buildSiteTranslation("ja-JP");
	assert.equal(
		jaDict[I18nKey.home],
		ja[I18nKey.home] || zh_CN[I18nKey.home] || en[I18nKey.home],
	);

	// en_AU is intentionally ignored as a PUBLIC_SITE_LANG override
	const defaultDict = buildSiteTranslation(undefined);
	assert.deepEqual(buildSiteTranslation("en-AU"), defaultDict);
});
