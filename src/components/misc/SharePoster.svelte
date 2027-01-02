<script lang="ts">
import { onMount } from "svelte";
import { cubicOut } from "svelte/easing";
import { fade, scale } from "svelte/transition";
import Icon from "@/components/common/Icon.svelte";
import { siteConfig } from "@/config";
import { seals } from "@/config/seals";
import iconsData from "@/constants/icons-data.json";
import { prefersReducedMotion } from "@/utils/glide-spring";
import { assignMedia, managedMedia } from "@/utils/media-client";
import { url as withBase } from "@/utils/url-utils";
import I18nKey from "../../i18n/i18nKey";
import { i18n } from "../../i18n/translation";

export let title = "";
export let autoOpen = false;
export let hideTrigger = false;
export let dynamicMode = false;
export let dateUTC = false;
export let onclose: (() => void) | undefined = undefined;
export let author: string;
export let description = "";
export let pubDate: string;
export let coverImage: string | null = null;
export let coverImageSelector: string | null = null;
export let url: string;
export let siteTitle: string;
export let avatar: string | null = null;
export let avatarSelector: string | null = null;

let showModal = false;
let posterImage: string | null = null;
let generating = false;
let feedback = "";
let canShare = false;
let disposed = false;
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let themeColor = "#558e88"; // Default blue
const headerTextColor = "#1f2937"; // 站点名称与 Logo 颜色

onMount(() => {
	canShare = typeof navigator.share === "function";
	if (autoOpen) void generatePoster();
	const handleEscape = (event: KeyboardEvent) => {
		if (event.key === "Escape" && showModal) closeModal();
	};
	window.addEventListener("keydown", handleEscape);
	// Get theme color from CSS variable
	const temp = document.createElement("div");
	temp.style.color = "var(--primary)";
	temp.style.display = "none";
	document.body.appendChild(temp);
	const computedColor = getComputedStyle(temp).color;
	document.body.removeChild(temp);

	if (computedColor) {
		themeColor = computedColor;
	}
	return () => {
		disposed = true;
		clearTimeout(copyTimer);
		window.removeEventListener("keydown", handleEscape);
	};
});

function loadImage(src: string): Promise<HTMLImageElement | null> {
	return new Promise((resolve) => {
		const timeout = setTimeout(() => resolve(null), 15000);
		const finish = (image: HTMLImageElement | null) => {
			clearTimeout(timeout);
			resolve(image);
		};
		const img = new Image();
		img.crossOrigin = "anonymous";
		img.onload = () => finish(img);
		img.onerror = () => {
			if (managedMedia(img)) {
				finish(null);
				return;
			}
			if (!src.startsWith("/") && !src.includes("images.weserv.nl")) {
				const proxyUrl = `https://images.weserv.nl/?url=${encodeURIComponent(src)}&output=png`;
				const proxyImg = new Image();
				proxyImg.crossOrigin = "anonymous";
				proxyImg.onload = () => finish(proxyImg);
				proxyImg.onerror = () => {
					finish(null);
				};
				proxyImg.src = proxyUrl;
			} else {
				finish(null);
			}
		};
		assignMedia(img, src);
	});
}

function resolveImageSource(
	src: string | null,
	selector: string | null,
): string | null {
	if (!selector) return src;
	const image = document.querySelector<HTMLImageElement>(selector);
	return image?.currentSrc || image?.src || src;
}

// 站点 Logo：图标优先复用导航栏已渲染的 SVG（astro-icon 覆盖完整图标库），图片复用导航栏已优化的地址
function serializeNavbarIcon(color: string, size: number): string | null {
	const svg = document.querySelector<SVGSVGElement>("#navbar svg.navbar-logo");
	if (!svg) return null;

	const clone = svg.cloneNode(true) as SVGSVGElement;
	clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
	// 导航栏图标宽高是 1em，脱离文档后需要显式尺寸才能被 canvas 光栅化
	clone.setAttribute("width", String(size));
	clone.setAttribute("height", String(size));
	clone.removeAttribute("class");
	// 让图标内部的 currentColor 解析成海报里的颜色
	clone.setAttribute("style", `color:${color}`);

	const markup = new XMLSerializer().serializeToString(clone);
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

function buildIconDataUrl(icon: string, color: string): string | null {
	const [prefix, name] = icon.split(":");
	if (!prefix || !name) return null;

	const collection = (
		iconsData as Record<
			string,
			{
				icons?: Record<string, { body: string }>;
				width?: number;
				height?: number;
			}
		>
	)[prefix];
	const body = collection?.icons?.[name]?.body;
	if (!body) return null;

	const iconWidth = collection.width ?? 24;
	const iconHeight = collection.height ?? 24;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${iconWidth}" height="${iconHeight}" viewBox="0 0 ${iconWidth} ${iconHeight}">${body.replaceAll("currentColor", color)}</svg>`;

	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function resolveSiteLogoSource(color: string, size: number): string | null {
	const logo = siteConfig.navbar.logo;
	if (!logo?.value) return null;

	if (logo.type === "icon") {
		// icons-data.json 只含 Svelte 组件用到的图标子集，因此优先取导航栏的 SVG
		return (
			serializeNavbarIcon(color, size) ?? buildIconDataUrl(logo.value, color)
		);
	}

	// src 目录下的图片经 Astro 优化后只有导航栏能拿到最终地址
	// 海报背景是白色，因此固定取亮色版本的 Logo
	const navbarLogo =
		document.querySelector<HTMLImageElement>(
			'#navbar img.navbar-logo[data-logo-theme="light"]',
		) ?? document.querySelector<HTMLImageElement>("#navbar img.navbar-logo");
	const navbarLogoSrc = navbarLogo?.currentSrc || navbarLogo?.src;
	if (navbarLogoSrc) return navbarLogoSrc;

	if (logo.type === "url") return logo.value;
	// public 目录下的图片可直接拼接 base 路径，src 目录下的则无法在客户端还原
	return logo.value.startsWith("/") || logo.value.startsWith("http")
		? withBase(logo.value)
		: null;
}

function getLines(
	ctx: CanvasRenderingContext2D,
	text: string,
	maxWidth: number,
): string[] {
	const chars = Array.from(text);
	const lines: string[] = [];
	let currentLine = "";

	for (let i = 0; i < chars.length; i++) {
		const char = chars[i];
		if (char === "\n") {
			lines.push(currentLine);
			currentLine = "";
			continue;
		}
		const width = ctx.measureText(currentLine + char).width;
		if (width < maxWidth) {
			currentLine += char;
		} else {
			lines.push(currentLine);
			currentLine = char;
		}
	}
	if (currentLine) {
		lines.push(currentLine);
	}
	return lines;
}

function fitText(
	ctx: CanvasRenderingContext2D,
	text: string,
	maxWidth: number,
): string {
	if (ctx.measureText(text).width <= maxWidth) return text;

	const ellipsis = "...";
	const fittedChars = Array.from(text);
	while (
		fittedChars.length > 0 &&
		ctx.measureText(`${fittedChars.join("")}${ellipsis}`).width > maxWidth
	) {
		fittedChars.pop();
	}

	return fittedChars.length > 0
		? `${fittedChars.join("")}${ellipsis}`
		: ellipsis;
}

function drawRoundedRect(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number,
) {
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.lineTo(x + width - radius, y);
	ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
	ctx.lineTo(x + width, y + height - radius);
	ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
	ctx.lineTo(x + radius, y + height);
	ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
	ctx.lineTo(x, y + radius);
	ctx.quadraticCurveTo(x, y, x + radius, y);
	ctx.closePath();
}

async function generatePoster() {
	showModal = true;
	if (posterImage || generating) return;
	feedback = "";

	generating = true;
	try {
		// 按需加载 qrcode（仅生成分享海报时才需要），避免拖慢每篇博文的首屏 JS
		const { default: QRCode } = await import("qrcode");
		const scale = 2;
		const width = 425 * scale;
		const padding = 24 * scale;
		const logoBox = 22 * scale; // 站点 Logo 尺寸
		await document.fonts.ready;
		const posterFontFamily = getComputedStyle(document.body).fontFamily;
		const posterFont = (size: number, weight = 400) =>
			`${weight} ${size * scale}px ${posterFontFamily}`;
		// Canvas-only text does not trigger DOM font loading. Load its actual glyphs
		// before measuring or exporting, including characters in on-demand shards.
		await Promise.all([
			document.fonts.load(
				posterFont(24, 700),
				`${dynamicMode ? "" : title}${siteTitle}${author}`,
			),
			document.fonts.load(
				posterFont(14),
				`${description.slice(0, 2000)}${i18n(I18nKey.author)}${i18n(dynamicMode ? I18nKey.dynamicScanToRead : I18nKey.scanToRead)}0123456789.-`,
			),
		]);

		// 1. Prepare resources
		const qrCodeUrl = await QRCode.toDataURL(url, {
			margin: 1,
			width: 100 * scale,
			color: { dark: "#000000", light: "#ffffff" },
		});
		const resolvedCoverImage = resolveImageSource(
			coverImage,
			coverImageSelector,
		);
		const resolvedAvatar = resolveImageSource(avatar, avatarSelector);
		const resolvedSiteLogo = resolveSiteLogoSource(headerTextColor, logoBox);
		const shouldDrawPersonalSeal =
			!dynamicMode && siteConfig.post.colophon?.enable !== false;
		const sealUrl = withBase(seals.primary.poster);
		const [qrImg, coverImg, avatarImg, logoImg, sealImg] = await Promise.all([
			loadImage(qrCodeUrl),
			resolvedCoverImage
				? loadImage(resolvedCoverImage)
				: Promise.resolve(null),
			resolvedAvatar ? loadImage(resolvedAvatar) : Promise.resolve(null),
			resolvedSiteLogo ? loadImage(resolvedSiteLogo) : Promise.resolve(null),
			shouldDrawPersonalSeal ? loadImage(sealUrl) : Promise.resolve(null),
		]);

		// 2. Setup Canvas for measuring
		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas context not available");

		canvas.width = width;
		// Initial height estimation, will be adjusted
		canvas.height = 1000 * scale;

		// 3. Layout Calculation
		const contentWidth = width - padding * 2;
		let currentY = 0;

		// 动态图片可能是印谱、截图或文字，单独留出页眉，保留全图。
		const headerHeight = (coverImg ? 44 : 64) * scale;
		const contain =
			coverImg && (dynamicMode || coverImg.height >= coverImg.width);
		const imageHeight = contain
			? Math.min(
					420 * scale,
					Math.round((width * coverImg.height) / coverImg.width),
				)
			: 200 * scale;
		const coverHeight = contain
			? headerHeight + imageHeight
			: coverImg
				? imageHeight
				: headerHeight;
		currentY += coverHeight;
		currentY += padding; // Gap after cover

		// Title
		ctx.font = posterFont(24, 700);
		const titleLines = dynamicMode ? [] : getLines(ctx, title, contentWidth);
		const titleLineHeight = 30 * scale;
		const titleHeight = titleLines.length * titleLineHeight;
		currentY += titleHeight;
		currentY += (dynamicMode ? 0 : 16) * scale; // Gap

		// Description
		let descHeight = 0;
		if (description) {
			ctx.font = posterFont(14);
			const descLines = getLines(
				ctx,
				description.slice(0, 2000),
				contentWidth - 16 * scale,
			); // minus border width and gap
			// Limit to 6 lines
			const maxDescLines = 6;
			const displayDescLines = descLines.slice(0, maxDescLines);
			const descLineHeight = 25 * scale; // 1.8 line-height approx
			descHeight = displayDescLines.length * descLineHeight;
			currentY += descHeight;
			// currentY += 24 * scale; // Gap to footer (Removed to reduce whitespace)
		} else {
			currentY += 8 * scale; // Smaller gap if no desc
		}

		// Footer (Author + QR)
		// Divider spacing before and after the line
		currentY += 16 * scale;
		const footerHeight = 80 * scale; // Avatar/QR plus QR caption
		currentY += footerHeight;
		currentY += 12 * scale; // Bottom padding

		// 4. Resize Canvas to fit content
		canvas.height = currentY;

		// 5. Draw Content
		// Fill Background
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);

		// Draw Decorative Circles
		ctx.save();
		ctx.globalAlpha = 0.1;
		ctx.fillStyle = themeColor;

		// Top Right Circle
		// CSS: top: -50px, right: -50px, width: 150px, height: 150px
		// Radius = 75px
		// Center X = width + 50 - 75 = width - 25
		// Center Y = -50 + 75 = 25
		ctx.beginPath();
		ctx.arc(width - 25 * scale, 25 * scale, 75 * scale, 0, Math.PI * 2);
		ctx.fill();

		// Bottom Left Circle
		// Adjusted to cover the avatar
		ctx.beginPath();
		ctx.arc(10 * scale, canvas.height - 10 * scale, 50 * scale, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();

		// Parse Date
		let dateObj: { day: string; month: string; year: string } | null = null;
		try {
			const d = new Date(pubDate);
			if (!Number.isNaN(d.getTime())) {
				dateObj = {
					day: (dateUTC ? d.getUTCDate() : d.getDate())
						.toString()
						.padStart(2, "0"),
					month: ((dateUTC ? d.getUTCMonth() : d.getMonth()) + 1)
						.toString()
						.padStart(2, "0"),
					year: (dateUTC ? d.getUTCFullYear() : d.getFullYear()).toString(),
				};
			}
		} catch (e) {}

		// Draw Cover
		if (contain && coverImg) {
			const imageWidth = Math.min(
				width,
				Math.round((imageHeight * coverImg.width) / coverImg.height),
			);
			ctx.fillStyle = "#f7f6f5";
			ctx.fillRect(0, headerHeight, width, imageHeight);
			ctx.drawImage(
				coverImg,
				(width - imageWidth) / 2,
				headerHeight,
				imageWidth,
				imageHeight,
			);
		} else if (coverImg) {
			// Object-fit: cover implementation
			const imgRatio = coverImg.width / coverImg.height;
			const targetRatio = width / coverHeight;
			let sx: number;
			let sy: number;
			let sWidth: number;
			let sHeight: number;

			if (imgRatio > targetRatio) {
				sHeight = coverImg.height;
				sWidth = sHeight * targetRatio;
				sx = (coverImg.width - sWidth) / 2;
				sy = 0;
			} else {
				sWidth = coverImg.width;
				sHeight = sWidth / targetRatio;
				sx = 0;
				sy = (coverImg.height - sHeight) / 2;
			}
			ctx.drawImage(
				coverImg,
				sx,
				sy,
				sWidth,
				sHeight,
				0,
				0,
				width,
				coverHeight,
			);
		} else {
			ctx.save();
			ctx.fillStyle = themeColor;
			ctx.globalAlpha = 0.2;
			ctx.fillRect(0, 0, width, coverHeight);
			ctx.restore();
		}

		// Draw Header
		const headerCenterY = headerHeight / 2;
		const dateText = dateObj
			? `${dateObj.year}.${dateObj.month}.${dateObj.day}`
			: "";

		ctx.fillStyle = "rgba(255, 255, 255, 0.76)";
		ctx.fillRect(0, 0, width, headerHeight);

		ctx.textAlign = "right";
		ctx.textBaseline = "middle";
		ctx.fillStyle = "rgba(31, 41, 55, 0.68)";
		ctx.font = posterFont(11);
		const dateWidth = dateText ? ctx.measureText(dateText).width : 0;
		if (dateText) {
			ctx.fillText(dateText, width - padding, headerCenterY);
		}

		ctx.textAlign = "left";
		ctx.fillStyle = headerTextColor;
		ctx.font = posterFont(16, 700);

		// 站点 Logo，效果对齐导航栏：Logo 在前，标题紧随其后
		const logoGap = 8 * scale;
		let logoW = 0;
		let logoH = 0;
		if (logoImg) {
			const ratio =
				logoImg.width && logoImg.height ? logoImg.width / logoImg.height : 1;
			logoW = ratio >= 1 ? logoBox : logoBox * ratio;
			logoH = ratio >= 1 ? logoBox / ratio : logoBox;
		}
		const siteTitleX = logoImg ? padding + logoW + logoGap : padding;

		const siteTitleText = fitText(
			ctx,
			siteTitle,
			contentWidth -
				(siteTitleX - padding) -
				(dateWidth > 0 ? dateWidth + 16 * scale : 0),
		);

		if (logoImg) {
			// 以标题文字的实际字形高度作为居中基准，避免字体行高导致的视觉错位
			const metrics = ctx.measureText(siteTitleText);
			const ascent = metrics.actualBoundingBoxAscent;
			const descent = metrics.actualBoundingBoxDescent;
			const titleCenterY =
				Number.isFinite(ascent) && Number.isFinite(descent)
					? headerCenterY + (descent - ascent) / 2
					: headerCenterY;
			ctx.drawImage(logoImg, padding, titleCenterY - logoH / 2, logoW, logoH);
		}

		ctx.fillText(siteTitleText, siteTitleX, headerCenterY);

		// Reset Y for drawing
		let drawY = coverHeight + padding;

		// Draw Title
		ctx.textBaseline = "top";
		ctx.textAlign = "left";
		ctx.font = posterFont(24, 700);
		ctx.fillStyle = "#111827";
		titleLines.forEach((line) => {
			ctx.fillText(line, padding, drawY);
			drawY += titleLineHeight;
		});
		drawY += dynamicMode ? 0 : 16 * scale - (titleLineHeight - 24 * scale); // Adjust for line-height diff

		// Draw Description
		if (description) {
			// Draw vertical line
			ctx.fillStyle = "#e5e7eb";
			const descLineH = descHeight; // Approximate
			// Extend the line slightly above and below the text
			drawRoundedRect(
				ctx,
				padding,
				drawY - 8 * scale,
				4 * scale,
				descLineH + 8 * scale,
				2 * scale,
			);
			ctx.fill();

			ctx.font = posterFont(14);
			ctx.fillStyle = "#4b5563";
			const descLines = getLines(
				ctx,
				description.slice(0, 2000),
				contentWidth - 16 * scale,
			);
			const maxDescLines = 6;

			descLines.slice(0, maxDescLines).forEach((line, index) => {
				const displayLine =
					index === maxDescLines - 1 && descLines.length > maxDescLines
						? fitText(ctx, `${line}…`, contentWidth - 16 * scale)
						: line;
				ctx.fillText(displayLine, padding + 16 * scale, drawY);
				drawY += 25 * scale; // line height
			});
			// drawY += 24 * scale; // Removed to reduce whitespace
		} else {
			drawY += 8 * scale;
		}

		// Draw Footer Divider
		drawY += 8 * scale; // Spacing before line
		ctx.beginPath();
		ctx.strokeStyle = "#f3f4f6";
		ctx.lineWidth = 1 * scale;
		ctx.moveTo(padding, drawY);
		ctx.lineTo(width - padding, drawY);
		ctx.stroke();
		drawY += 8 * scale; // Spacing after line

		// Draw Footer Content
		const footerY = drawY;
		const qrSize = 64 * scale;
		const qrX = width - padding - qrSize;
		const authorY = footerY + 8 * scale;

		// Left: Author
		if (avatarImg) {
			ctx.save();
			const avatarSize = 64 * scale;
			const avatarX = padding;

			// Circle clip
			ctx.beginPath();
			ctx.arc(
				avatarX + avatarSize / 2,
				authorY + avatarSize / 2,
				avatarSize / 2,
				0,
				Math.PI * 2,
			);
			ctx.closePath();
			ctx.clip();

			ctx.drawImage(avatarImg, avatarX, authorY, avatarSize, avatarSize);
			ctx.restore();

			// Border for avatar
			ctx.beginPath();
			ctx.arc(
				avatarX + (64 * scale) / 2,
				authorY + (64 * scale) / 2,
				(64 * scale) / 2,
				0,
				Math.PI * 2,
			);
			ctx.strokeStyle = "#ffffff";
			ctx.lineWidth = 2 * scale;
			ctx.stroke();
		}

		const sealSize = 33 * scale;
		const sealGap = 10 * scale;
		const authorTextX =
			padding + (resolvedAvatar ? 64 * scale + 16 * scale : 0);
		const sealSpace = sealImg ? sealGap + sealSize : 0;
		const authorMaxWidth = Math.max(
			0,
			qrX - 24 * scale - authorTextX - sealSpace,
		);
		const textCenterY = authorY + 32 * scale;

		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		ctx.fillStyle = "#9ca3af";
		ctx.font = posterFont(12);
		ctx.fillText(i18n(I18nKey.author), authorTextX, textCenterY - 20 * scale);

		ctx.fillStyle = "#1f2937";
		ctx.font = posterFont(20, 700);
		const fittedAuthor = fitText(ctx, author, authorMaxWidth);
		ctx.fillText(fittedAuthor, authorTextX, textCenterY + 4 * scale);

		// Seal stamp right after author signature ("名后钤印")
		if (sealImg) {
			const authorWidth = ctx.measureText(fittedAuthor).width;
			const sealX = authorTextX + authorWidth + sealGap;
			if (sealX + sealSize <= qrX - 16 * scale) {
				const sealCenterX = sealX + sealSize / 2;
				const sealCenterY = textCenterY + 11 * scale;
				ctx.save();
				ctx.translate(sealCenterX, sealCenterY);
				ctx.rotate((-1.5 * Math.PI) / 180);
				ctx.globalAlpha = 0.93;
				ctx.drawImage(
					sealImg,
					-sealSize / 2,
					-sealSize / 2,
					sealSize,
					sealSize,
				);
				ctx.restore();
			}
		}

		// Right: QR Code
		// QR Background/Shadow effect (simplified as border)
		ctx.fillStyle = "#ffffff";
		// Shadow simulation
		ctx.shadowColor = "rgba(0, 0, 0, 0.05)";
		ctx.shadowBlur = 4 * scale;
		ctx.shadowOffsetY = 2 * scale;
		drawRoundedRect(ctx, qrX, footerY, qrSize, qrSize, 4 * scale);
		ctx.fill();
		ctx.shadowColor = "transparent"; // Reset shadow

		// Draw QR
		const qrInnerSize = 56 * scale;
		const qrPadding = (qrSize - qrInnerSize) / 2;
		if (qrImg) {
			ctx.drawImage(
				qrImg,
				qrX + qrPadding,
				footerY + qrPadding,
				qrInnerSize,
				qrInnerSize,
			);
		}

		// QR caption
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.fillStyle = "#9ca3af";
		ctx.font = posterFont(10);
		ctx.fillText(
			fitText(
				ctx,
				i18n(dynamicMode ? I18nKey.dynamicScanToRead : I18nKey.scanToRead),
				qrSize,
			),
			qrX + qrSize / 2,
			footerY + qrSize + 6 * scale,
		);

		// Finalize
		if (disposed) return;
		posterImage = canvas.toDataURL("image/png");
		generating = false;
	} catch (error) {
		console.error("Failed to generate poster:", error);
		feedback = i18n(I18nKey.sharePosterFailed);
		generating = false;
	}
}

function downloadPoster() {
	if (posterImage) {
		const a = document.createElement("a");
		a.href = posterImage;
		a.download = `poster-${(title || "dynamic").replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 80)}.png`;
		a.click();
	}
}

function closeModal() {
	showModal = false;
	onclose?.();
}

let copied = false;
async function copyLink() {
	try {
		await navigator.clipboard.writeText(url);
		copied = true;
		feedback = "";
		clearTimeout(copyTimer);
		copyTimer = setTimeout(() => {
			copied = false;
		}, 2000);
	} catch {
		feedback = i18n(I18nKey.shareCopyFailed);
	}
}
async function systemShare() {
	if (!canShare) return;
	try {
		await navigator.share({
			title: title || siteTitle,
			text: description.slice(0, 280),
			url,
		});
	} catch (error) {
		if (!(error instanceof Error && error.name === "AbortError"))
			feedback = i18n(I18nKey.shareSystemFailed);
	}
}

function portal(node: HTMLElement) {
	const previous =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	document.body.appendChild(node);
	const trapFocus = (event: KeyboardEvent) => {
		if (event.key !== "Tab") return;
		const controls = Array.from(
			node.querySelectorAll<HTMLElement>(
				'button:not(:disabled), input, [tabindex="0"]',
			),
		);
		const first = controls[0];
		const last = controls.at(-1);
		if (!first || !last) return;
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	};
	node.addEventListener("keydown", trapFocus);
	queueMicrotask(() => {
		if (node.isConnected) node.querySelector<HTMLElement>("button")?.focus();
	});
	return {
		destroy() {
			node.removeEventListener("keydown", trapFocus);
			if (previous?.isConnected) previous.focus();
			if (node.parentNode) {
				node.parentNode.removeChild(node);
			}
		},
	};
}
</script>

<!-- Trigger Button -->
{#if !hideTrigger}
<button 
  class="btn-regular rounded-lg h-12 px-6 gap-2 hover:scale-[1.03] active:scale-[0.96] motion-reduce:hover:scale-100 motion-reduce:active:scale-100 whitespace-nowrap"
  on:click={generatePoster}
  aria-label={i18n(dynamicMode ? I18nKey.shareDynamic : I18nKey.shareArticle)}
>
  <Icon icon="material-symbols:share" />
  <span>{i18n(I18nKey.shareArticle)}</span>
</button>



{/if}
<!-- Modal -->
{#if showModal}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div use:portal transition:fade={{ duration: prefersReducedMotion() ? 0 : 150 }} class="fixed inset-0 z-9999 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4" on:click={closeModal}>
    <div role="dialog" aria-modal="true" aria-label={i18n(dynamicMode ? I18nKey.shareDynamic : I18nKey.shareArticle)} tabindex="-1" in:scale={{ duration: prefersReducedMotion() ? 0 : 200, start: 0.95, opacity: 0, easing: cubicOut }} out:scale={{ duration: prefersReducedMotion() ? 0 : 130, start: 0.96, opacity: 0, easing: cubicOut }} class="bg-white dark:bg-gray-800 rounded-2xl max-w-[440px] w-full poster-dialog shadow-2xl" on:click={(e) => e.stopPropagation()}>
      
      <div class="poster-heading">
        <strong>{i18n(dynamicMode ? I18nKey.shareDynamic : I18nKey.shareArticle)}</strong>
        <button class="btn-regular rounded-lg px-4 min-h-11" on:click={closeModal}>{i18n(I18nKey.shareClose)}</button>
      </div>
      <div class="poster-preview bg-gray-50 dark:bg-gray-900" role="region" aria-label={i18n(I18nKey.savePoster)} tabindex="0">
        {#if posterImage}
          <img src={posterImage} alt={i18n(I18nKey.savePoster)} class="max-w-full h-auto shadow-lg rounded-lg" />
        {:else if generating}
           <div class="flex flex-col items-center gap-3">
             <div class="w-8 h-8 border-2 border-gray-200 rounded-full animate-spin" style="border-top-color: {themeColor}"></div>
             <span class="text-sm text-gray-500">{i18n(I18nKey.generatingPoster)}</span>
           </div>
        {/if}
      </div>
      
      <div class="poster-options px-4 pt-3 flex flex-col gap-2">
        <input class="w-full rounded-lg p-2 text-sm bg-gray-100 dark:bg-gray-700" readonly value={url} aria-label={i18n(I18nKey.copyLink)} on:focus={(event) => event.currentTarget.select()} />
        {#if canShare}<button class="btn-regular rounded-lg p-2" on:click={systemShare}>{i18n(I18nKey.shareSystem)}</button>{/if}
        {#if feedback}<p role="status" class="text-sm text-gray-600 dark:text-gray-300">{feedback}</p>{/if}
        {#if !generating && !posterImage}<button class="btn-regular rounded-lg p-2" on:click={generatePoster}>{i18n(I18nKey.shareRetry)}</button>{/if}
      </div>
      <div class="poster-actions p-4 grid grid-cols-2 gap-3">
        <button 
          class="py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-xl font-medium hover:bg-gray-200 dark:hover:bg-gray-600 active:scale-[0.97] transition-[background-color,color,transform] duration-150 ease-(--ease-snappy) motion-reduce:transition-none motion-reduce:active:scale-100 flex items-center justify-center gap-2"
          on:click={copyLink}
        >
          {#if copied}
            <Icon icon="material-symbols:check" />
            <span>{i18n(I18nKey.copied)}</span>
          {:else}
            <Icon icon="material-symbols:link" />
            <span>{i18n(I18nKey.copyLink)}</span>
          {/if}
        </button>
        <button 
          class="py-3 text-white rounded-xl font-medium active:scale-[0.97] transition-[filter,transform,opacity] duration-150 ease-(--ease-snappy) motion-reduce:transition-none motion-reduce:active:scale-100 flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed hover:brightness-90"
          style="background-color: {themeColor};"
          on:click={downloadPoster}
          disabled={!posterImage}
        >
          <Icon icon="material-symbols:download" />
          {i18n(I18nKey.savePoster)}
        </button>
      </div>
    </div>
  </div>
{/if}
