/**
 * astro-icon SVG symbol 持久缓存
 *
 * 解决 astro-icon 单页去重机制与 Swup 局部导航的冲突：
 * - 正向：某页唯一 `<symbol>` 落在 `#swup-container` 内，切页替换后被销毁，
 *   导致导航栏等持久区的 `<use href="#ai:...">` 悬空、图标变空白；
 * - 反向：目标页 `#swup-container` 内的 `<use>` 引用了目标页外层区域的 `<symbol>`，
 *   Swup 不替换外层导致新页内容区图标缺失；
 * - 同时避免 `<symbol>` 留在隐藏抽屉（如 `#nav-menu-panel`）内带来的跨浏览器引用风险。
 */

const ASTRO_ICON_SPRITE_ID = "astro-icon-sprite-cache";
const SVG_NS = "http://www.w3.org/2000/svg";

function getOrCreateAstroIconSprite(): SVGSVGElement | null {
	if (typeof document === "undefined" || !document.body) return null;
	const existing = document.getElementById(ASTRO_ICON_SPRITE_ID);
	if (existing instanceof SVGSVGElement) return existing;

	const sprite = document.createElementNS(SVG_NS, "svg");
	sprite.id = ASTRO_ICON_SPRITE_ID;
	sprite.setAttribute("aria-hidden", "true");
	sprite.setAttribute("focusable", "false");
	sprite.style.cssText =
		"position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;";
	document.body.appendChild(sprite);
	return sprite;
}

/**
 * 将页面（或 Swup 即将换入的目标文档）中的 astro-icon `<symbol id="ai:...">`
 * 统一收拢到位于 Swup 容器之外的持久隐藏 `<svg>` 中并按 id 去重。
 */
export function preserveAstroIconSymbols(sourceDoc: Document = document): void {
	const sprite = getOrCreateAstroIconSprite();
	if (!sprite) return;

	const existingIds = new Set<string>();
	for (const sym of sprite.querySelectorAll("symbol[id]")) {
		if (sym.id) existingIds.add(sym.id);
	}

	const isCurrentDoc = sourceDoc === document;
	const symbols =
		sourceDoc.querySelectorAll<SVGSymbolElement>('symbol[id^="ai:"]');

	for (const sym of symbols) {
		const id = sym.id;
		if (!id || sym.parentNode === sprite) continue;

		if (existingIds.has(id)) {
			// 持久缓存中已存在同名 symbol：移除副本避免文档中出现重复 id
			sym.remove();
			continue;
		}

		existingIds.add(id);
		if (isCurrentDoc) {
			// 直接移动节点：原 <svg> 保留 <use href="#ai:...">，全页 id 保持严格唯一
			sprite.appendChild(sym);
		} else {
			// 来自 Swup visit.to.document：导入持久缓存并从待换入文档移除，避免换入后重复 id
			sprite.appendChild(document.importNode(sym, true));
			sym.remove();
		}
	}
}
