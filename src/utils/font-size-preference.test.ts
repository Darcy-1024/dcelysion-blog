import assert from "node:assert/strict";
import test from "node:test";
import {
	DEFAULT_READING_FONT_PERCENT,
	MAX_READING_FONT_PERCENT,
	MIN_READING_FONT_PERCENT,
	normalizeReadingFontPercent,
	resolveReadingFontScaleCssValue,
} from "./font-size-preference";

test("normalizeReadingFontPercent clamps and snaps values to valid 5% steps", () => {
	assert.equal(
		normalizeReadingFontPercent(Number.NaN),
		DEFAULT_READING_FONT_PERCENT,
	);
	assert.equal(normalizeReadingFontPercent(40), MIN_READING_FONT_PERCENT);
	assert.equal(normalizeReadingFontPercent(200), MAX_READING_FONT_PERCENT);
	assert.equal(normalizeReadingFontPercent(102), 100);
	assert.equal(normalizeReadingFontPercent(103), 105);
	assert.equal(normalizeReadingFontPercent(115), 115);
});

test("resolveReadingFontScaleCssValue returns null for default and formatted scale otherwise", () => {
	assert.equal(resolveReadingFontScaleCssValue(100), null);
	assert.equal(resolveReadingFontScaleCssValue(90), "0.90");
	assert.equal(resolveReadingFontScaleCssValue(115), "1.15");
	assert.equal(resolveReadingFontScaleCssValue(130), "1.30");
});
