/*
 * 图表 pan-zoom / 全屏预览 / 一键下载交互脚本（共享）
 *
 * 为 .diagram-container 提供：
 *   - 拖拽平移（鼠标，触摸设备禁用拖拽避免干扰滚动）
 *   - 右上角快捷操作栏（放大、缩小、重置、放大预览、一键下载图片）
 *   - 双击放大/重置
 *   - 全屏预览 overlay（带独立缩放、一键下载、Escape 关闭、自适应暗色背景）
 *   - 响应 astro:page-load / astro:before-swap（Swup）页面切换并清理事件监听
 */
(() => {
	if (window._diagramPanZoomInit) return;
	window._diagramPanZoomInit = true;

	const MIN_SCALE = 0.5;
	const MAX_SCALE = 5;
	const SCALE_STEP = 1.2;
	const overlays = new Set();
	let downloadCounter = 0;

	const ICONS = {
		zoomIn:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
		zoomOut:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
		reset:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
		fullscreen:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
		fitAll:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg>',
		download:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
		close:
			'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
	};

	function createCtrlBtn(iconKey, label, action) {
		const el = document.createElement("button");
		el.type = "button";
		el.className = "diagram-ctrl-btn";
		el.dataset.action = iconKey;
		el.innerHTML = ICONS[iconKey] || "";
		el.title = label;
		el.setAttribute("aria-label", label);
		el.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			action();
		});
		return el;
	}

	/** 根据当前主题选择可见的 SVG/img 目标 */
	function selectTarget(container) {
		var isDark = document.documentElement.classList.contains("dark");
		var lightEl = container.querySelector(".mermaid-svg-light svg");
		var darkEl = container.querySelector(".mermaid-svg-dark svg");
		if (lightEl && darkEl) return isDark ? darkEl : lightEl;
		return container.querySelector("svg, img, .diagram-panzoom-target");
	}

	function triggerBlobDownload(blob, filename) {
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = filename;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	function resolveSvgDimensions(svg) {
		const vb = svg.viewBox?.baseVal;
		if (vb && vb.width > 0 && vb.height > 0) {
			return { width: Math.ceil(vb.width), height: Math.ceil(vb.height) };
		}
		const rect = svg.getBoundingClientRect();
		return {
			width: Math.max(Math.ceil(rect.width), 320),
			height: Math.max(Math.ceil(rect.height), 200),
		};
	}

	function buildStandaloneSvg(svg, container) {
		const clone = svg.cloneNode(true);
		clone.style.transform = "";
		clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
		clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");

		const { width, height } = resolveSvgDimensions(svg);
		clone.setAttribute("width", String(width));
		clone.setAttribute("height", String(height));

		// 解析当前深浅色主题变量并注入独立 SVG，确保脱离页面后色彩一致
		const rootStyle = getComputedStyle(document.documentElement);
		const containerStyle = getComputedStyle(container);
		const cardBg =
			containerStyle.backgroundColor ||
			rootStyle.getPropertyValue("--card-bg").trim() ||
			"#ffffff";
		const primary = rootStyle.getPropertyValue("--primary").trim() || "#6366f1";
		const btnBg =
			rootStyle.getPropertyValue("--btn-regular-bg").trim() || "#f3f4f6";
		const textCol =
			rootStyle.getPropertyValue("--on-surface").trim() ||
			(document.documentElement.classList.contains("dark")
				? "#e5e7eb"
				: "#1f2937");
		const lineCol =
			rootStyle.getPropertyValue("--line-color").trim() || "#d1d5db";

		const styleEl = document.createElementNS(
			"http://www.w3.org/2000/svg",
			"style",
		);
		styleEl.textContent = `
			:root { --primary: ${primary}; --card-bg: ${cardBg}; --btn-regular-bg: ${btnBg}; --tw-prose-body: ${textCol}; --content-meta: ${textCol}; --line-color: ${lineCol}; }
			svg { background-color: ${cardBg}; }
		`;
		clone.insertBefore(styleEl, clone.firstChild);

		const serializer = new XMLSerializer();
		const svgMarkup = serializer.serializeToString(clone);
		return { svgMarkup, width, height, cardBg };
	}

	async function downloadDiagram(container) {
		const target = selectTarget(container);
		if (!target) return;

		downloadCounter += 1;
		const themeSuffix = document.documentElement.classList.contains("dark")
			? "dark"
			: "light";
		const baseName = `diagram-${themeSuffix}-${downloadCounter}`;

		if (target.tagName.toLowerCase() === "svg") {
			const { svgMarkup, width, height, cardBg } = buildStandaloneSvg(
				target,
				container,
			);
			const svgBlob = new Blob([svgMarkup], {
				type: "image/svg+xml;charset=utf-8",
			});

			// 优先通过 2x HiDPI Canvas 导出 PNG；若浏览器因 foreignObject 限制导出，则自动回退下载独立 SVG
			try {
				const scale = Math.min(window.devicePixelRatio || 2, 2);
				const padding = 24;
				const canvas = document.createElement("canvas");
				canvas.width = Math.round((width + padding * 2) * scale);
				canvas.height = Math.round((height + padding * 2) * scale);
				const ctx = canvas.getContext("2d");
				if (!ctx) {
					triggerBlobDownload(svgBlob, `${baseName}.svg`);
					return;
				}

				const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
				const img = new Image();
				await new Promise((resolve, reject) => {
					img.onload = resolve;
					img.onerror = reject;
					img.src = dataUrl;
				});

				ctx.scale(scale, scale);
				ctx.fillStyle = cardBg;
				ctx.fillRect(0, 0, width + padding * 2, height + padding * 2);
				ctx.drawImage(img, padding, padding, width, height);

				const pngBlob = await new Promise((resolve) =>
					canvas.toBlob(resolve, "image/png"),
				);
				if (pngBlob) {
					triggerBlobDownload(pngBlob, `${baseName}.png`);
					return;
				}
			} catch {
				// Canvas tainted 或不支持时静默回退为独立 SVG
			}

			triggerBlobDownload(svgBlob, `${baseName}.svg`);
			return;
		}

		if (target.tagName.toLowerCase() === "img" && target.src) {
			try {
				const resp = await fetch(target.src);
				const blob = await resp.blob();
				const ext = blob.type.includes("svg") ? "svg" : "png";
				triggerBlobDownload(blob, `${baseName}.${ext}`);
			} catch {
				const link = document.createElement("a");
				link.href = target.src;
				link.download = `${baseName}.png`;
				link.target = "_blank";
				link.rel = "noopener noreferrer";
				document.body.appendChild(link);
				link.click();
				link.remove();
			}
		}
	}

	function initInteraction(container) {
		if (container.dataset.pzInit === "true") return;
		container.dataset.pzInit = "true";

		// 收集所有可操作的目标元素（Mermaid 有 light+dark 两个 SVG）
		var targets = Array.from(
			container.querySelectorAll(
				".mermaid-svg-light svg, .mermaid-svg-dark svg",
			),
		);
		if (targets.length === 0) {
			const single = container.querySelector(
				"svg, img, .diagram-panzoom-target",
			);
			if (single) targets = [single];
		}
		if (targets.length === 0) return;

		// 动态获取当前可见目标（主题切换后自动跟随）
		const getActiveTarget = () => selectTarget(container) || targets[0];

		const state = { scale: 1, tx: 0, ty: 0 };
		const apply = () => {
			targets.forEach((t) => {
				t.style.transformOrigin = "center center";
				t.style.transform = `translate(${state.tx}px,${state.ty}px) scale(${state.scale})`;
			});
		};
		const clamp = (s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
		const reset = () => {
			state.scale = 1;
			state.tx = 0;
			state.ty = 0;
			apply();
		};
		const zoomBy = (f, ox, oy) => {
			const prev = state.scale;
			const next = clamp(prev * f);
			if (next === prev) return;
			if (typeof ox === "number" && typeof oy === "number") {
				const r = getActiveTarget().getBoundingClientRect();
				const dx = ox - (r.left + r.width / 2);
				const dy = oy - (r.top + r.height / 2);
				const ratio = next / prev;
				state.tx -= dx * (ratio - 1);
				state.ty -= dy * (ratio - 1);
			}
			state.scale = next;
			apply();
		};

		// 右上角快捷操作栏（缩放 + 放大预览 + 一键下载）
		const controls = document.createElement("div");
		controls.className = "diagram-controls";
		[
			["zoomIn", "放大", () => zoomBy(SCALE_STEP)],
			["zoomOut", "缩小", () => zoomBy(1 / SCALE_STEP)],
			["reset", "重置视图", reset],
			["fullscreen", "放大预览", () => openFullscreen(container)],
			["download", "下载图片", () => downloadDiagram(container)],
		].forEach((b) => {
			controls.appendChild(createCtrlBtn(b[0], b[1], b[2]));
		});
		container.appendChild(controls);

		// 拖拽平移
		let dragging = false;
		let sx = 0;
		let sy = 0;
		let stx = 0;
		let sty = 0;
		container.addEventListener("pointerdown", (e) => {
			if (e.pointerType === "touch") return;
			if (e.button !== 0) return;
			if (e.target.closest(".diagram-controls")) return;
			dragging = true;
			sx = e.clientX;
			sy = e.clientY;
			stx = state.tx;
			sty = state.ty;
			container.setPointerCapture?.(e.pointerId);
			container.style.cursor = "grabbing";
		});
		container.addEventListener("pointermove", (e) => {
			if (!dragging) return;
			state.tx = stx + (e.clientX - sx);
			state.ty = sty + (e.clientY - sy);
			apply();
		});
		const endDrag = (e) => {
			if (!dragging) return;
			dragging = false;
			container.releasePointerCapture?.(e.pointerId);
			container.style.cursor = "";
		};
		container.addEventListener("pointerup", endDrag);
		container.addEventListener("pointercancel", endDrag);

		// 双击
		container.addEventListener("dblclick", (e) => {
			if (e.target.closest(".diagram-controls")) return;
			if (state.scale !== 1) reset();
			else zoomBy(SCALE_STEP * SCALE_STEP, e.clientX, e.clientY);
		});

		apply();
	}

	function openFullscreen(container) {
		var currentTarget = selectTarget(container);
		if (!currentTarget) return;

		const overlay = document.createElement("div");
		overlay.className = "diagram-fullscreen-overlay";
		overlay.setAttribute("role", "dialog");
		overlay.setAttribute("aria-modal", "true");
		overlay.setAttribute("aria-label", "图表放大预览");

		const content = document.createElement("div");
		content.className = "diagram-fs-content";

		const clone = currentTarget.cloneNode(true);
		clone.style.transform = "";
		clone.style.transformOrigin = "";
		if (currentTarget.tagName.toLowerCase() === "svg") {
			const viewBox = currentTarget.viewBox?.baseVal;
			const width = viewBox?.width || currentTarget.clientWidth;
			const height = viewBox?.height || currentTarget.clientHeight;
			clone.style.width = `${width}px`;
			clone.style.height = `${height}px`;
		}
		content.appendChild(clone);

		const fsControls = document.createElement("div");
		fsControls.className = "diagram-fs-controls";

		const st = { scale: 1, tx: 0, ty: 0 };
		let width = 0;
		let height = 0;
		let fitScale = 1;
		let resetScale = 1;
		let isTall = false;
		let preset = "reset";
		const boundOffset = (offset, size, viewport) => {
			const visible = Math.min(48, size, viewport);
			return Math.min(viewport - visible, Math.max(visible - size, offset));
		};
		const apply = () => {
			st.tx = boundOffset(st.tx, width * st.scale, content.clientWidth);
			st.ty = boundOffset(st.ty, height * st.scale, content.clientHeight);
			clone.style.transform = `translate(${st.tx}px,${st.ty}px) scale(${st.scale})`;
		};
		const showPreset = (mode) => {
			preset = mode;
			st.scale = mode === "fitAll" ? fitScale : resetScale;
			st.tx = (content.clientWidth - width * st.scale) / 2;
			st.ty = Math.max(0, (content.clientHeight - height * st.scale) / 2);
			apply();
		};
		const updateGeometry = () => {
			width = clone.clientWidth;
			height = clone.clientHeight;
			if (!width || !height) return;
			const fitWidth = content.clientWidth / width;
			fitScale = Math.min(1, fitWidth, content.clientHeight / height);
			isTall = height / width > 2.2;
			resetScale = isTall
				? Math.max(fitScale, Math.min(fitWidth, Math.max(1, 480 / width)))
				: fitScale;
			fitAllButton.hidden = resetScale === fitScale;
			if (preset) showPreset(preset);
			else apply();
		};
		const diagramPoint = (x, y) => ({
			x: (x - st.tx) / st.scale,
			y: (y - st.ty) / st.scale,
		});
		const zoomAt = (scale, x, y, point) => {
			preset = null;
			st.scale = Math.min(
				isTall ? resetScale * MAX_SCALE : fitScale * MAX_SCALE,
				Math.max(fitScale * MIN_SCALE, scale),
			);
			st.tx = x - point.x * st.scale;
			st.ty = y - point.y * st.scale;
			apply();
		};
		const zoom = (
			factor,
			x = content.clientWidth / 2,
			y = content.clientHeight / 2,
		) => zoomAt(st.scale * factor, x, y, diagramPoint(x, y));

		const observer = new ResizeObserver(updateGeometry);

		let entry = null;
		const close = () => {
			observer.disconnect();
			document.removeEventListener("keydown", onKey);
			overlay.remove();
			if (entry) overlays.delete(entry);
		};
		const onKey = (e) => {
			if (e.key === "Escape") close();
		};
		entry = { overlay, close };

		const fitAllButton = createCtrlBtn("fitAll", "查看全图", () =>
			showPreset("fitAll"),
		);
		fsControls.append(
			createCtrlBtn("zoomIn", "放大", () => zoom(SCALE_STEP)),
			createCtrlBtn("zoomOut", "缩小", () => zoom(1 / SCALE_STEP)),
			createCtrlBtn("reset", "重置视图", () => showPreset("reset")),
			fitAllButton,
			createCtrlBtn("download", "下载图片", () => downloadDiagram(container)),
			createCtrlBtn("close", "关闭预览", close),
		);

		// 全屏滚轮缩放
		content.addEventListener(
			"wheel",
			(e) => {
				e.preventDefault();
				const rect = content.getBoundingClientRect();
				zoom(
					e.deltaY < 0 ? SCALE_STEP : 1 / SCALE_STEP,
					e.clientX - rect.left,
					e.clientY - rect.top,
				);
			},
			{ passive: false },
		);

		// 鼠标和触控笔走 Pointer Events，触摸拖动和捏合共用同一份手势状态。
		let drag = null;
		let touchGesture = null;
		content.addEventListener("pointerdown", (e) => {
			if (e.pointerType === "touch" || e.button !== 0 || touchGesture) return;
			drag = {
				id: e.pointerId,
				x: e.clientX - st.tx,
				y: e.clientY - st.ty,
			};
			content.setPointerCapture(e.pointerId);
		});
		content.addEventListener("pointermove", (e) => {
			if (drag?.id !== e.pointerId) return;
			preset = null;
			st.tx = e.clientX - drag.x;
			st.ty = e.clientY - drag.y;
			apply();
		});
		content.addEventListener("lostpointercapture", (e) => {
			if (drag?.id === e.pointerId) drag = null;
		});

		const touchPosition = (touches) => {
			const first = touches[0];
			const second = touches[1] ?? first;
			const rect = content.getBoundingClientRect();
			return {
				x: (first.clientX + second.clientX) / 2 - rect.left,
				y: (first.clientY + second.clientY) / 2 - rect.top,
				distance: Math.hypot(
					first.clientX - second.clientX,
					first.clientY - second.clientY,
				),
			};
		};
		const startTouchGesture = (touches) => {
			if (touches.length === 0) {
				touchGesture = null;
				return;
			}
			// 手指数变化时，以当前变换为基准，结束上一段拖动或捏合。
			const { x, y, distance } = touchPosition(touches);
			touchGesture = { point: diagramPoint(x, y), distance, scale: st.scale };
		};

		content.addEventListener(
			"touchstart",
			(e) => {
				e.preventDefault();
				if (drag) {
					content.releasePointerCapture(drag.id);
					drag = null;
				}
				startTouchGesture(e.touches);
			},
			{ passive: false },
		);
		content.addEventListener(
			"touchmove",
			(e) => {
				if (!touchGesture || e.touches.length === 0) return;
				e.preventDefault();
				const { x, y, distance } = touchPosition(e.touches);
				const { point, distance: pinchDist, scale } = touchGesture;
				if (e.touches.length < 2) {
					zoomAt(scale, x, y, point);
				} else if (pinchDist > 0 && distance > 0) {
					zoomAt(scale * (distance / pinchDist), x, y, point);
				} else if (distance > 0) {
					startTouchGesture(e.touches);
				}
			},
			{ passive: false },
		);
		content.addEventListener("touchend", (e) => startTouchGesture(e.touches));
		content.addEventListener("touchcancel", () => {
			touchGesture = null;
		});

		// 背景点击关闭
		overlay.addEventListener("click", (e) => {
			if (e.target === overlay) close();
		});

		overlay.appendChild(content);
		overlay.appendChild(fsControls);
		document.body.appendChild(overlay);
		updateGeometry();
		observer.observe(content);
		observer.observe(clone);
		overlays.add(entry);
		document.addEventListener("keydown", onKey);
	}

	function closeAll() {
		Array.from(overlays).forEach((item) => {
			item.close();
		});
		overlays.clear();
	}

	function initAll() {
		document.querySelectorAll(".diagram-container").forEach((c) => {
			initInteraction(c);
		});
	}

	// 暴露 re-init 入口，供 PlantUML 重试等场景调用
	window._diagramPanZoomReinit = (container) => {
		const oldControls = container.querySelector(".diagram-controls");
		if (oldControls) oldControls.remove();
		container.dataset.pzInit = "false";
		initInteraction(container);
	};

	document.addEventListener("astro:before-swap", closeAll);
	document.addEventListener("astro:page-load", () => {
		closeAll();
		initAll();
	});
	// 加密文章解密后，内容注入 DOM，需要重新初始化 pan-zoom
	document.addEventListener("password:decrypted", () => {
		setTimeout(initAll, 100);
	});
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", initAll, { once: true });
	} else {
		initAll();
	}
})();
