import { defaultSiteLang, siteConfig } from "../config/siteConfig";
import type I18nKey from "./i18nKey";
import { en } from "./languages/en";
import { es } from "./languages/es";
import { ja } from "./languages/ja";
import { ko } from "./languages/ko";
import { ru } from "./languages/ru";
import { zh_CN } from "./languages/zh_CN";
import { zh_TW } from "./languages/zh_TW";

export type Translation = {
	[K in I18nKey]: string;
};

// Defined only for the production browser build.
declare const __BLOG_CLIENT_BUILD__: boolean;
declare const __BLOG_CLIENT_TRANSLATION__: Translation;

const defaultTranslation = en;

const map: { [key: string]: Translation } = {
	en: en,
	en_us: en,
	en_gb: en,
	en_au: en,
	zh_cn: zh_CN,
	zh_tw: zh_TW,
	ja: ja,
	ja_jp: ja,
	ru: ru,
	ru_ru: ru,
	ko: ko,
	ko_kr: ko,
	es: es,
	es_es: es,
};

export function getTranslation(lang: string): Translation {
	const locale = lang.toLowerCase();
	return Object.hasOwn(map, locale) ? map[locale] : defaultTranslation;
}

function translate(current: Translation, key: I18nKey): string {
	return current[key] || zh_CN[key] || defaultTranslation[key];
}

export function buildSiteTranslation(publicSiteLang?: string): Translation {
	const locale = publicSiteLang?.trim().toLowerCase().replace("-", "_");
	// en_AU is a legacy getTranslation alias, not a PUBLIC_SITE_LANG override.
	const lang =
		locale && locale !== "en_au" && Object.hasOwn(map, locale)
			? locale
			: defaultSiteLang;
	const current = getTranslation(lang);
	const keys = Object.keys({ ...en, ...zh_CN, ...current }) as I18nKey[];
	return Object.fromEntries(
		keys.map((key) => [key, translate(current, key)]),
	) as Translation;
}

function createLookup(translation: Translation): (key: I18nKey) => string {
	return (key) => translation[key];
}

export const i18n: (key: I18nKey) => string =
	typeof __BLOG_CLIENT_BUILD__ !== "undefined" && __BLOG_CLIENT_BUILD__
		? createLookup(__BLOG_CLIENT_TRANSLATION__)
		: (key) => translate(getTranslation(siteConfig.lang || "en"), key);
