export const READING_FONT_SCALE_KEY = "readingFontScale";

export const DEFAULT_READING_FONT_PERCENT = 100;
export const MIN_READING_FONT_PERCENT = 85;
export const MAX_READING_FONT_PERCENT = 130;
export const STEP_READING_FONT_PERCENT = 5;

let fontSizeSyncRevision = 0;

/** 将字号百分比归一化到允许区间并按步长对齐 */
export function normalizeReadingFontPercent(raw: number): number {
	if (!Number.isFinite(raw)) return DEFAULT_READING_FONT_PERCENT;
	const clamped = Math.min(
		MAX_READING_FONT_PERCENT,
		Math.max(MIN_READING_FONT_PERCENT, raw),
	);
	const stepped =
		Math.round(
			(clamped - MIN_READING_FONT_PERCENT) / STEP_READING_FONT_PERCENT,
		) *
			STEP_READING_FONT_PERCENT +
		MIN_READING_FONT_PERCENT;
	return Math.min(
		MAX_READING_FONT_PERCENT,
		Math.max(MIN_READING_FONT_PERCENT, stepped),
	);
}

/** 将百分比转换为 CSS 缩放系数字符串（100% 返回 null，沿用默认 1） */
export function resolveReadingFontScaleCssValue(
	percent: number,
): string | null {
	const normalized = normalizeReadingFontPercent(percent);
	if (normalized === DEFAULT_READING_FONT_PERCENT) return null;
	return (normalized / 100).toFixed(2);
}

/** 从 localStorage 读取保存的阅读字号百分比 */
export function getStoredReadingFontPercent(): number {
	if (typeof window === "undefined" || !window.localStorage) {
		return DEFAULT_READING_FONT_PERCENT;
	}

	try {
		const raw = window.localStorage.getItem(READING_FONT_SCALE_KEY);
		if (raw === null) return DEFAULT_READING_FONT_PERCENT;
		const parsed = Number.parseFloat(raw);
		if (!Number.isFinite(parsed)) return DEFAULT_READING_FONT_PERCENT;
		// 兼容可能写入的小数比例（如 1.1）或整数百分比（如 110）
		const asPercent = parsed > 0 && parsed <= 3 ? parsed * 100 : parsed;
		return normalizeReadingFontPercent(asPercent);
	} catch {
		return DEFAULT_READING_FONT_PERCENT;
	}
}

function notifyTiqianTypography(): void {
	if (typeof document === "undefined") return;
	const revision = String(++fontSizeSyncRevision);
	for (const prose of document.querySelectorAll<HTMLElement>("tiqian-prose")) {
		prose.style.setProperty("--tq-font-rev", revision);
	}
}

/** 应用阅读字号缩放并按需持久化到 localStorage */
export function applyReadingFontPercent(
	percent: number,
	persist = true,
): number {
	const normalized = normalizeReadingFontPercent(percent);
	const cssValue = resolveReadingFontScaleCssValue(normalized);

	if (typeof document !== "undefined") {
		const root = document.documentElement;
		if (cssValue) {
			root.style.setProperty("--reading-font-scale", cssValue);
			root.setAttribute("data-reading-font-scale", String(normalized));
		} else {
			root.style.removeProperty("--reading-font-scale");
			root.removeAttribute("data-reading-font-scale");
		}
		notifyTiqianTypography();
	}

	if (persist && typeof window !== "undefined" && window.localStorage) {
		try {
			if (normalized === DEFAULT_READING_FONT_PERCENT) {
				window.localStorage.removeItem(READING_FONT_SCALE_KEY);
			} else {
				window.localStorage.setItem(READING_FONT_SCALE_KEY, String(normalized));
			}
		} catch {
			// 存储受限时保留内存态生效
		}
	}

	return normalized;
}
