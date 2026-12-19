import type {
	CarouselSlide,
	FancyboxInstance,
	FancyboxOptions,
} from "@fancyapps/ui";
import { assignMedia, backupMedia, mediaRouter } from "@/utils/media-client";
import { mediaCarousel } from "@/utils/media-lightbox";

const VIEW_ORIGINAL_SIZE_TITLE = "查看原始尺寸";
const FIT_TO_VIEW_TITLE = "适应窗口";

const fancyboxEvents: FancyboxOptions["on"] = {
	"Carousel.panzoom:render": (instance, _carousel, slide) => {
		updateToggle1to1Title(instance, slide);
	},
};

function updateToggle1to1Title(
	instance: FancyboxInstance,
	slide: CarouselSlide,
): void {
	if (!instance.isCurrentSlide(slide) || !slide.panzoomRef) return;
	const button = instance
		.getContainer()
		?.querySelector<HTMLButtonElement>('[data-panzoom-action="toggleFull"]');
	if (!button) return;
	button.title = slide.panzoomRef.isFullsize()
		? FIT_TO_VIEW_TITLE
		: VIEW_ORIGINAL_SIZE_TITLE;
}

let fancyboxLoader:
	| Promise<{
			Fancybox: typeof import("@fancyapps/ui").Fancybox;
			l10n: FancyboxOptions["l10n"];
	  }>
	| undefined;

function loadFancybox() {
	fancyboxLoader ??= Promise.all([
		import("@fancyapps/ui"),
		import("@fancyapps/ui/dist/fancybox/l10n/zh_CN.js"),
		import("@fancyapps/ui/dist/fancybox/fancybox.css?url"),
		import("@/styles/fancybox-custom.css?url"),
	])
		.then(([fancyboxMod, l10nMod, fancyboxCss, customCss]) => {
			for (const href of [fancyboxCss.default, customCss.default]) {
				if (
					typeof href === "string" &&
					!document.head.querySelector(`link[href="${href}"]`)
				) {
					const link = document.createElement("link");
					link.rel = "stylesheet";
					link.href = href;
					document.head.appendChild(link);
				}
			}
			return {
				Fancybox: fancyboxMod.Fancybox,
				l10n: {
					...l10nMod.zh_CN,
					TOGGLE_FULL: VIEW_ORIGINAL_SIZE_TITLE,
				},
			};
		})
		.catch((error) => {
			fancyboxLoader = undefined;
			throw error;
		});
	return fancyboxLoader;
}

function getLightboxOptions(
	startIndex: number,
	l10n: FancyboxOptions["l10n"],
): Partial<FancyboxOptions> {
	return {
		startIndex,
		Carousel: mediaCarousel(),
		l10n,
		on: fancyboxEvents,
	};
}

type GalleryImage = {
	alt: string;
	element: HTMLImageElement;
	src: string;
	previewSrc: string;
	previewSrcset?: string;
};

export function registerDynamicGallery(): void {
	if (customElements.get("dynamic-gallery")) return;

	class DynamicGallery extends HTMLElement {
		private activeIndex = 0;
		private images: GalleryImage[] = [];
		private thumbnailsBuilt = false;

		connectedCallback() {
			if (this.dataset.ready) return;
			const source = this.dataset.sourceId
				? document.getElementById(this.dataset.sourceId)
				: null;
			if (!source) return;
			const elements = [
				...source.querySelectorAll<HTMLImageElement>(
					"img:not([data-no-gallery])",
				),
			];
			if (elements.length === 0) return;
			this.images = elements.map((element) => ({
				alt: element.alt,
				element,
				src:
					element.dataset.originalSrc ||
					element.dataset.mediaSrc ||
					element.currentSrc ||
					element.src,
				previewSrc:
					element.dataset.mediaSrc || element.getAttribute("src") || "",
				previewSrcset:
					element.dataset.mediaSrcset ||
					element.getAttribute("srcset") ||
					undefined,
			}));
			this.buildGrid();
			this.bindControls();
			this.dataset.ready = "true";
			this.hidden = false;
			document.dispatchEvent(new CustomEvent("dynamic-gallery:ready"));
		}

		private buildGrid() {
			const grid = this.querySelector<HTMLElement>("[data-gallery-grid]");
			if (!grid) return;
			const layoutCount = Math.min(this.images.length, 9);
			const visibleCount = this.closest('[data-detail="true"]')
				? this.images.length
				: layoutCount;
			grid.dataset.count = String(layoutCount);
			grid.dataset.layout = this.images.length === 1 ? "single" : "grid";
			this.images.slice(0, visibleCount).forEach(({ element, alt }, index) => {
				const button = document.createElement("button");
				button.type = "button";
				button.className = "page-gallery-grid-item";
				button.setAttribute(
					"aria-label",
					(this.dataset.viewImage || "View image {index}").replace(
						"{index}",
						String(index + 1),
					),
				);
				// 只有一张图时，点击直接打开大图查看
				if (this.images.length === 1) {
					button.addEventListener("click", () => {
						void this.openLightbox(0);
					});
				} else {
					button.addEventListener("click", () => this.open(index));
				}
				const container =
					element.closest<HTMLElement>("center") ??
					element.closest<HTMLElement>("figure") ??
					element;
				element.alt = alt;
				button.append(element);
				if (index === visibleCount - 1 && this.images.length > visibleCount) {
					const more = document.createElement("span");
					more.className = "page-gallery-more";
					more.textContent = `+${this.images.length - visibleCount}`;
					button.append(more);
				}
				grid.append(button);
				if (container !== element) container.remove();
			});
			for (const { element } of this.images.slice(visibleCount)) {
				(
					element.closest<HTMLElement>("center") ??
					element.closest<HTMLElement>("figure") ??
					element
				).remove();
			}
		}

		private ensureThumbnails() {
			if (this.thumbnailsBuilt) return;
			this.thumbnailsBuilt = true;
			const thumbnails = this.querySelector<HTMLElement>(
				"[data-gallery-thumbnails]",
			);
			if (!thumbnails) return;
			this.images.forEach((image, index) => {
				const { element, alt, previewSrc, previewSrcset } = image;
				const button = document.createElement("button");
				button.type = "button";
				button.className = "page-gallery-thumbnail";
				button.dataset.index = String(index);
				button.setAttribute(
					"aria-label",
					(this.dataset.selectImage || "Select image {index}").replace(
						"{index}",
						String(index + 1),
					),
				);
				button.addEventListener("click", () => this.select(index));
				const thumbnail = document.createElement("img");
				for (const attribute of element.attributes)
					if (
						![
							"src",
							"srcset",
							"id",
							"data-media-src",
							"data-media-srcset",
							"data-media-active",
							"data-fallback-bound",
						].includes(attribute.name)
					)
						thumbnail.setAttribute(attribute.name, attribute.value);
				thumbnail.alt = alt;
				thumbnail.removeAttribute("id");
				thumbnail.removeAttribute("data-media-active");
				thumbnail.removeAttribute("data-original-src");
				thumbnail.sizes = "(max-width: 420px) 3.25rem, 3.75rem";
				thumbnail.addEventListener(
					"error",
					() => {
						if (
							mediaRouter().entry(
								thumbnail.dataset.mediaSrc ||
									thumbnail.getAttribute("src") ||
									"",
							)
						) {
							backupMedia(thumbnail);
							return;
						}
						thumbnail.removeAttribute("srcset");
						thumbnail.removeAttribute("sizes");
						thumbnail.dataset.previewFallback = "true";
						if (thumbnail.src !== new URL(previewSrc, document.baseURI).href) {
							assignMedia(thumbnail, previewSrc);
						}
					},
					{ once: true },
				);
				assignMedia(thumbnail, previewSrc, previewSrcset);
				button.append(thumbnail);
				thumbnails.append(button);
			});
		}

		private bindControls() {
			this.querySelector("[data-gallery-collapse]")?.addEventListener(
				"click",
				() => this.collapse(),
			);
			this.querySelector("[data-gallery-prev]")?.addEventListener("click", () =>
				this.select(this.activeIndex - 1),
			);
			this.querySelector("[data-gallery-next]")?.addEventListener("click", () =>
				this.select(this.activeIndex + 1),
			);
			this.querySelector("[data-gallery-lightbox]")?.addEventListener(
				"click",
				(event) => {
					event.preventDefault();
					void this.openLightbox(this.activeIndex);
				},
			);
		}

		private open(index: number) {
			const grid = this.querySelector<HTMLElement>("[data-gallery-grid]");
			const viewer = this.querySelector<HTMLElement>("[data-gallery-viewer]");
			if (!grid || !viewer) return;
			this.ensureThumbnails();
			grid.hidden = true;
			viewer.hidden = false;
			this.select(index);
		}

		private collapse() {
			const grid = this.querySelector<HTMLElement>("[data-gallery-grid]");
			const viewer = this.querySelector<HTMLElement>("[data-gallery-viewer]");
			if (!grid || !viewer) return;
			grid.hidden = false;
			viewer.hidden = true;
		}

		private async openLightbox(index: number) {
			const { Fancybox, l10n } = await loadFancybox();
			Fancybox.show(
				this.images.map((image) => ({
					src: image.src,
					thumbSrc: image.previewSrc,
					type: "image",
				})),
				getLightboxOptions(index, l10n),
			);
		}

		private select(index: number) {
			this.activeIndex = (index + this.images.length) % this.images.length;
			const counter = this.querySelector<HTMLElement>("[data-gallery-counter]");
			if (counter)
				counter.textContent = `${this.activeIndex + 1} / ${this.images.length}`;
			const image = this.images[this.activeIndex];
			const main = this.querySelector<HTMLImageElement>("[data-gallery-main]");
			if (!main) return;
			main.sizes = "(max-width: 768px) 92vw, 640px";
			assignMedia(main, image.previewSrc, image.previewSrcset);
			main.alt = image.alt;
			main.dataset.galleryIndex = String(this.activeIndex);
			this.querySelector<HTMLElement>("[data-gallery-lightbox]")?.setAttribute(
				"data-src",
				image.src,
			);
			this.querySelectorAll<HTMLElement>(
				"[data-gallery-thumbnails] [data-index]",
			).forEach((thumbnail) => {
				thumbnail.dataset.active = String(
					Number(thumbnail.dataset.index) === this.activeIndex,
				);
			});
			this.querySelector<HTMLElement>(
				`[data-gallery-thumbnails] [data-index="${this.activeIndex}"]`,
			)?.scrollIntoView({
				behavior: "smooth",
				block: "nearest",
				inline: "center",
			});
		}
	}

	customElements.define("dynamic-gallery", DynamicGallery);
}
