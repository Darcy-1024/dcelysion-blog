import {
	WALLPAPER_BANNER,
	WALLPAPER_FULLSCREEN,
	WALLPAPER_OVERLAY,
} from "@constants/constants";
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import {
	getDefaultBannerCarouselEnabled,
	getDefaultBannerTitleEnabled,
	getDefaultCardBorderEnabled,
	getDefaultCardFollowThemeEnabled,
	getDefaultFullscreenLayout,
	getDefaultGradientEnabled,
	getDefaultHue,
	getDefaultOverlayBlur,
	getDefaultOverlayCardOpacity,
	getDefaultOverlayOpacity,
	getDefaultSakuraEnabled,
	getDefaultWavesEnabled,
	getHue,
	getStoredBannerCarouselEnabled,
	getStoredBannerTitleEnabled,
	getStoredCardBorderEnabled,
	getStoredCardFollowThemeEnabled,
	getStoredFullscreenLayout,
	getStoredGradientEnabled,
	getStoredOverlayBlur,
	getStoredOverlayCardOpacity,
	getStoredOverlayOpacity,
	getStoredSakuraEnabled,
	getStoredWallpaperMode,
	getStoredWavesEnabled,
	setBannerCarouselEnabled,
	setBannerTitleEnabled,
	setCardBorderEnabled,
	setCardFollowThemeEnabled,
	setFullscreenLayout,
	setGradientEnabled,
	setHue,
	setOverlayBlur,
	setOverlayCardOpacity,
	setOverlayOpacity,
	setSakuraEnabled,
	setWallpaperMode,
	setWavesEnabled,
} from "@utils/setting-utils";
import { onMount } from "svelte";
import { backgroundWallpaper, displaySettingsConfig } from "@/config";
import type { FullscreenWallpaperLayout, WALLPAPER_MODE } from "@/types/config";
import {
	applyReadingFontPercent,
	DEFAULT_READING_FONT_PERCENT,
	getStoredReadingFontPercent,
	STEP_READING_FONT_PERCENT,
} from "@/utils/font-size-preference";
import { initializeMedia, mediaRouter } from "@/utils/media-client";
import type { MediaSource } from "@/utils/media-contract";
import {
	resetLayout as clearLayoutPreference,
	defaultLayout,
	getDefaultLayout,
	getLayout,
	layoutChangeEvent,
	POST_LIST_MIN_WIDTH,
	type PostListLayout,
	setLayout,
} from "@/utils/post-list-layout";
import {
	getAutoWallpaperHueEnabled,
	setAutoWallpaperHueEnabled,
} from "@/utils/wallpaper-accent";

type OverlaySliderItem = {
	key: "opacity" | "blur" | "cardOpacity";
	enabled: boolean;
	label: string;
	displayValue: string;
	ariaLabel: string;
	min: number;
	max: number;
	step: number;
	value: number;
	onValueChange: (value: number) => void;
};
type TabKey = "appearance" | "wallpaper" | "effects";

export class DisplaySettings {
	hue: number = $state(getHue());
	defaultHue: number = getDefaultHue();
	autoWallpaperHue: boolean = $state(false);
	showWallpaperAutoHue: boolean =
		displaySettingsConfig.wallpaperAutoHueSwitchable !== false;
	wallpaperMode: WALLPAPER_MODE = $state(backgroundWallpaper.mode);
	defaultWallpaperMode: WALLPAPER_MODE = backgroundWallpaper.mode;
	fullscreenLayout: FullscreenWallpaperLayout = $state(
		getDefaultFullscreenLayout(),
	);
	defaultFullscreenLayout: FullscreenWallpaperLayout =
		getDefaultFullscreenLayout();
	currentLayout: PostListLayout = $state(defaultLayout);
	routePending: boolean = $state(false);
	routeSource: string = $state("r2");
	routeStorage: boolean = $state(true);
	routeUnavailable: boolean = $state(false);
	routeExpanded: boolean = $state(false);
	mounted: boolean = $state(false);
	effectiveDefaultLayout: PostListLayout = $state(defaultLayout);
	isListForcedGrid: boolean = $state(false);
	isMobileViewport: boolean = $state(
		typeof window !== "undefined" ? window.innerWidth < 1024 : false,
	);
	isSwitching: boolean = $state(false);
	wavesEnabled: boolean = $state(true);
	defaultWavesEnabled: boolean = getDefaultWavesEnabled();
	gradientEnabled: boolean = $state(true);
	defaultGradientEnabled: boolean = getDefaultGradientEnabled();
	bannerTitleEnabled: boolean = $state(true);
	defaultBannerTitleEnabled: boolean = getDefaultBannerTitleEnabled();
	bannerCarouselEnabled: boolean = $state(true);
	defaultBannerCarouselEnabled: boolean = getDefaultBannerCarouselEnabled();
	sakuraEnabled: boolean = $state(true);
	defaultSakuraEnabled: boolean = getDefaultSakuraEnabled();
	overlayOpacity: number = $state(getDefaultOverlayOpacity());
	defaultOverlayOpacity: number = getDefaultOverlayOpacity();
	overlayBlur: number = $state(getDefaultOverlayBlur());
	defaultOverlayBlur: number = getDefaultOverlayBlur();
	overlayCardOpacity: number = $state(getDefaultOverlayCardOpacity());
	defaultOverlayCardOpacity: number = getDefaultOverlayCardOpacity();
	cardBorderEnabled: boolean = $state(false);
	defaultCardBorderEnabled: boolean = getDefaultCardBorderEnabled();
	cardFollowThemeEnabled: boolean = $state(false);
	defaultCardFollowThemeEnabled: boolean = getDefaultCardFollowThemeEnabled();
	isFontSizeSwitchable: boolean =
		displaySettingsConfig.fontSizeSwitchable !== false;
	readingFontPercent: number = $state(DEFAULT_READING_FONT_PERCENT);
	fontSizeIsDefault: boolean = $derived(
		this.readingFontPercent === DEFAULT_READING_FONT_PERCENT,
	);
	isWallpaperSwitchable: boolean =
		displaySettingsConfig.wallpaperModeSwitchable;
	isFullscreenLayoutSwitchable: boolean = $derived(
		displaySettingsConfig.fullscreenLayoutSwitchable &&
			this.wallpaperMode === WALLPAPER_FULLSCREEN,
	);
	allowLayoutSwitch: boolean = displaySettingsConfig.layoutSwitchable;
	showThemeColor: boolean = displaySettingsConfig.themeColorSwitchable;
	isWavesSwitchable: boolean = displaySettingsConfig.wavesSwitchable;
	isGradientSwitchable: boolean = displaySettingsConfig.gradientSwitchable;
	isBannerTitleEnabled: boolean =
		backgroundWallpaper.common?.homeText?.enable ?? false;
	isBannerTitleSwitchable: boolean =
		this.isBannerTitleEnabled && displaySettingsConfig.bannerTitleSwitchable;
	isBannerCarouselSwitchable: boolean =
		displaySettingsConfig.bannerCarouselSwitchable;
	isSakuraSwitchable: boolean = displaySettingsConfig.sakuraSwitchable;
	isCardBorderSwitchable: boolean = displaySettingsConfig.cardBorderSwitchable;
	isCardFollowThemeSwitchable: boolean =
		displaySettingsConfig.cardFollowThemeSwitchable;
	hasBannerSettings: boolean =
		this.isWavesSwitchable ||
		this.isGradientSwitchable ||
		this.isBannerTitleSwitchable ||
		this.isBannerCarouselSwitchable;
	overlaySwitchableConfig: typeof displaySettingsConfig.overlaySwitchable =
		displaySettingsConfig.overlaySwitchable;
	isOverlaySettingsSwitchable: boolean =
		typeof this.overlaySwitchableConfig === "boolean"
			? this.overlaySwitchableConfig
			: true;
	isOverlayOpacitySwitchable: boolean =
		typeof this.overlaySwitchableConfig === "boolean"
			? this.overlaySwitchableConfig
			: (this.overlaySwitchableConfig.opacity ?? false);
	isOverlayBlurSwitchable: boolean =
		typeof this.overlaySwitchableConfig === "boolean"
			? this.overlaySwitchableConfig
			: (this.overlaySwitchableConfig.blur ?? false);
	isOverlayCardOpacitySwitchable: boolean =
		typeof this.overlaySwitchableConfig === "boolean"
			? this.overlaySwitchableConfig
			: (this.overlaySwitchableConfig.cardOpacity ?? false);
	hasOverlaySettings: boolean =
		this.isOverlaySettingsSwitchable &&
		(this.isOverlayOpacitySwitchable ||
			this.isOverlayBlurSwitchable ||
			this.isOverlayCardOpacitySwitchable);
	isFullscreenBlurRampEnabled: boolean = $derived.by(() => {
		const enable = backgroundWallpaper.fullscreen?.blurRamp?.enable;
		if (typeof enable === "boolean") return enable;
		if (!enable) return true;
		return this.isMobileViewport ? enable.mobile : enable.desktop;
	});
	overlaySettingsIsDefault: boolean = $derived(
		(!this.isOverlayOpacitySwitchable ||
			this.overlayOpacity === this.defaultOverlayOpacity) &&
			(!this.isOverlayBlurSwitchable ||
				this.overlayBlur === this.defaultOverlayBlur) &&
			(!this.isOverlayCardOpacitySwitchable ||
				this.overlayCardOpacity === this.defaultOverlayCardOpacity),
	);
	bannerSettingsIsDefault: boolean = $derived(
		(!this.isBannerTitleSwitchable ||
			this.bannerTitleEnabled === this.defaultBannerTitleEnabled) &&
			(!this.isWavesSwitchable ||
				this.wavesEnabled === this.defaultWavesEnabled) &&
			(!this.isGradientSwitchable ||
				this.gradientEnabled === this.defaultGradientEnabled) &&
			(!this.isBannerCarouselSwitchable ||
				this.bannerCarouselEnabled === this.defaultBannerCarouselEnabled),
	);
	cardSettingsIsDefault: boolean = $derived(
		(!this.isCardBorderSwitchable ||
			this.cardBorderEnabled === this.defaultCardBorderEnabled) &&
			(!this.isCardFollowThemeSwitchable ||
				this.cardFollowThemeEnabled === this.defaultCardFollowThemeEnabled),
	);
	hasAnyContent: boolean = $derived(
		this.showThemeColor ||
			this.showWallpaperAutoHue ||
			this.isWallpaperSwitchable ||
			this.isFullscreenLayoutSwitchable ||
			this.allowLayoutSwitch ||
			this.isFontSizeSwitchable ||
			this.hasBannerSettings ||
			this.hasOverlaySettings ||
			this.isSakuraSwitchable,
	);
	hasAppearanceTab: boolean = $derived(
		this.showThemeColor ||
			this.showWallpaperAutoHue ||
			this.allowLayoutSwitch ||
			this.isCardBorderSwitchable ||
			this.isCardFollowThemeSwitchable ||
			this.isFontSizeSwitchable,
	);
	hasWallpaperTab: boolean = $derived(
		this.isWallpaperSwitchable ||
			this.isFullscreenLayoutSwitchable ||
			((this.wallpaperMode === WALLPAPER_OVERLAY ||
				this.wallpaperMode === WALLPAPER_FULLSCREEN) &&
				this.hasOverlaySettings) ||
			((this.wallpaperMode === WALLPAPER_BANNER ||
				this.wallpaperMode === WALLPAPER_FULLSCREEN) &&
				this.hasBannerSettings),
	);
	hasEffectsTab: boolean = $derived(this.isSakuraSwitchable);
	visibleTabs: { key: TabKey; icon: string; label: string }[] = $derived.by(
		() => {
			const tabs: { key: TabKey; icon: string; label: string }[] = [];
			if (this.hasAppearanceTab)
				tabs.push({
					key: "appearance",
					icon: "material-symbols:palette",
					label: i18n(I18nKey.settingsTabAppearance),
				});
			if (this.hasWallpaperTab)
				tabs.push({
					key: "wallpaper",
					icon: "material-symbols:wallpaper",
					label: i18n(I18nKey.settingsTabWallpaper),
				});
			if (this.hasEffectsTab)
				tabs.push({
					key: "effects",
					icon: "mdi:flower-poppy",
					label: i18n(I18nKey.settingsTabEffects),
				});
			return tabs;
		},
	);
	showTabBar: boolean = $derived(this.visibleTabs.length > 1);
	activeTab: TabKey = $state<TabKey>("appearance");
	overlaySliderItems: OverlaySliderItem[] = $derived<OverlaySliderItem[]>([
		{
			key: "opacity",
			// 全屏壁纸模式不需要背景透明度，隐藏该滑块（仍显示模糊与卡片透明度）
			enabled:
				this.isOverlayOpacitySwitchable &&
				this.wallpaperMode !== WALLPAPER_FULLSCREEN,
			label: i18n(I18nKey.overlayOpacity),
			displayValue: `${Math.round(this.overlayOpacity * 100)}%`,
			ariaLabel: i18n(I18nKey.overlayOpacity),
			min: 20,
			max: 100,
			step: 1,
			value: Math.round(this.overlayOpacity * 100),
			onValueChange: (value) => {
				this.overlayOpacity = value / 100;
			},
		},
		{
			key: "blur",
			// 全屏壁纸模式关闭模糊渐变时隐藏模糊滑块（overlay 模式不受影响）
			enabled:
				this.isOverlayBlurSwitchable &&
				!(
					this.wallpaperMode === WALLPAPER_FULLSCREEN &&
					!this.isFullscreenBlurRampEnabled
				),
			label: i18n(I18nKey.overlayBlur),
			displayValue: `${this.overlayBlur.toFixed(1)}px`,
			ariaLabel: i18n(I18nKey.overlayBlur),
			min: 0,
			max: 20,
			step: 0.5,
			value: this.overlayBlur,
			onValueChange: (value) => {
				this.overlayBlur = value;
			},
		},
		{
			key: "cardOpacity",
			enabled: this.isOverlayCardOpacitySwitchable,
			label: i18n(I18nKey.overlayCardOpacity),
			displayValue: `${Math.round(this.overlayCardOpacity * 100)}%`,
			ariaLabel: i18n(I18nKey.overlayCardOpacity),
			min: 20,
			max: 100,
			step: 1,
			value: Math.round(this.overlayCardOpacity * 100),
			onValueChange: (value) => {
				this.overlayCardOpacity = value / 100;
			},
		},
	]);
	hasVisibleOverlaySlider: boolean = $derived(
		this.overlaySliderItems.some((item) => item.enabled),
	);

	constructor() {
		$effect(() => {
			if (this.routeUnavailable || !this.routeStorage) {
				this.routeExpanded = true;
			}
		});

		$effect(() => {
			if (
				!this.visibleTabs.find((t) => t.key === this.activeTab) &&
				this.visibleTabs.length > 0
			) {
				this.activeTab = this.visibleTabs[0].key;
			}
		});

		onMount(() => {
			this.mounted = true;
			const router = mediaRouter();
			const syncRoute = () => {
				this.routeUnavailable =
					router.preferred === "tencent" && !router.hasTencentCapacity;
				this.routeSource = this.routeUnavailable ? "r2" : router.preferred;
				this.routeStorage = router.storageAvailable;
			};
			syncRoute();
			router.addEventListener("change", syncRoute);
			void initializeMedia();
			this.checkScreenSize();

			// 从localStorage读取保存的壁纸模式
			this.wallpaperMode = getStoredWallpaperMode();

			// 从localStorage读取保存的全屏壁纸布局
			this.fullscreenLayout = getStoredFullscreenLayout();

			// 从localStorage读取水波纹动画状态
			this.wavesEnabled = getStoredWavesEnabled();

			// 从localStorage读取渐变过渡状态
			this.gradientEnabled = getStoredGradientEnabled();

			// 从localStorage读取横幅标题状态
			this.bannerTitleEnabled = getStoredBannerTitleEnabled();

			// 从localStorage读取横幅轮播状态
			this.bannerCarouselEnabled = getStoredBannerCarouselEnabled();

			// 从localStorage读取樱花特效状态
			this.sakuraEnabled = getStoredSakuraEnabled();

			// 从localStorage读取卡片样式状态
			this.cardBorderEnabled = getStoredCardBorderEnabled();
			this.cardFollowThemeEnabled = getStoredCardFollowThemeEnabled();
			this.readingFontPercent = applyReadingFontPercent(
				getStoredReadingFontPercent(),
				false,
			);
			requestAnimationFrame(this.refreshAllRangeProgress);
			this.autoWallpaperHue = getAutoWallpaperHueEnabled();
			if (this.autoWallpaperHue) {
				const currentHue = Number.parseInt(
					document.documentElement.style.getPropertyValue("--hue").trim(),
					10,
				);
				if (Number.isFinite(currentHue)) {
					this.hue = currentHue;
				}
			}

			// 从localStorage读取全屏透明设置状态
			this.overlayOpacity = getStoredOverlayOpacity();
			this.overlayBlur = getStoredOverlayBlur();
			this.overlayCardOpacity = getStoredOverlayCardOpacity();

			// 监听窗口大小变化
			window.addEventListener("resize", this.checkScreenSize);

			return () => {
				this.mounted = false;
				router.removeEventListener("change", syncRoute);
				window.removeEventListener("resize", this.checkScreenSize);
			};
		});

		onMount(() => {
			const handleCustomEvent = (event: Event) => {
				const customEvent = event as CustomEvent<{ layout: "list" | "grid" }>;
				this.currentLayout = customEvent.detail.layout;
			};

			window.addEventListener(layoutChangeEvent, handleCustomEvent);

			return () => {
				window.removeEventListener(layoutChangeEvent, handleCustomEvent);
			};
		});

		onMount(() => {
			const panel = document.getElementById("display-setting");
			if (!panel) return;

			const handleRangeInput = (event: Event) => {
				const target = event.target;
				if (target instanceof HTMLInputElement && target.type === "range") {
					this.updateRangeProgress(target);
				}
			};

			this.refreshAllRangeProgress();
			panel.addEventListener("input", handleRangeInput);

			return () => {
				panel.removeEventListener("input", handleRangeInput);
			};
		});

		onMount(() => {
			const handleWallpaperModeChange = (event: Event) => {
				const customEvent = event as CustomEvent<{ mode: WALLPAPER_MODE }>;
				this.wallpaperMode = customEvent.detail.mode;
			};
			const handleWallpaperHueChange = (event: Event) => {
				const customEvent = event as CustomEvent<{
					hue: number;
					auto: boolean;
				}>;
				if (typeof customEvent.detail?.hue === "number") {
					this.hue = customEvent.detail.hue;
				}
			};

			window.addEventListener("wallpaperModeChange", handleWallpaperModeChange);
			window.addEventListener("wallpaper-hue-change", handleWallpaperHueChange);

			return () => {
				window.removeEventListener(
					"wallpaperModeChange",
					handleWallpaperModeChange,
				);
				window.removeEventListener(
					"wallpaper-hue-change",
					handleWallpaperHueChange,
				);
			};
		});

		$effect(() => {
			if (this.wallpaperMode === WALLPAPER_OVERLAY) {
				if (this.isOverlayOpacitySwitchable) {
					setOverlayOpacity(this.overlayOpacity);
				}
				if (this.isOverlayBlurSwitchable) {
					setOverlayBlur(this.overlayBlur);
				}
				if (this.isOverlayCardOpacitySwitchable) {
					setOverlayCardOpacity(this.overlayCardOpacity);
				}
			} else if (this.wallpaperMode === WALLPAPER_FULLSCREEN) {
				// 全屏壁纸不透明，只应用模糊与卡片透明度
				if (this.isOverlayBlurSwitchable) {
					setOverlayBlur(this.overlayBlur);
				}
				if (this.isOverlayCardOpacitySwitchable) {
					setOverlayCardOpacity(this.overlayCardOpacity);
				}
			}
		});

		$effect(() => {
			// eslint-disable-next-line @typescript-eslint/no-unused-expressions
			this.activeTab;
			requestAnimationFrame(this.refreshAllRangeProgress);
		});
	}

	rerouteMedia: () => Promise<void> = async () => {
		if (this.routePending) return;
		this.routePending = true;
		this.routeUnavailable = false;
		try {
			await initializeMedia();
			await mediaRouter().start(true);
		} finally {
			this.routePending = false;
		}
	};

	chooseMediaSource: (source: MediaSource) => Promise<void> = async (
		source: MediaSource,
	) => {
		if (this.routePending) return;
		this.routePending = true;
		this.routeUnavailable = false;
		try {
			await initializeMedia();
			const selected = await mediaRouter().selectSource(source);
			if (!this.mounted) return;
			this.routeSource = selected;
			this.routeStorage = mediaRouter().storageAvailable;
			this.routeUnavailable =
				source === "tencent" && this.routeSource !== "tencent";
		} finally {
			this.routePending = false;
		}
	};

	resetHue: () => void = () => {
		if (this.autoWallpaperHue) {
			this.autoWallpaperHue = false;
			setAutoWallpaperHueEnabled(false);
		}
		this.hue = getDefaultHue();
		setHue(this.hue);
		requestAnimationFrame(this.refreshAllRangeProgress);
	};

	resetWallpaperMode: () => void = () => {
		this.wallpaperMode = this.defaultWallpaperMode;
		setWallpaperMode(this.defaultWallpaperMode);
	};

	resetFullscreenLayout: () => void = () => {
		this.fullscreenLayout = this.defaultFullscreenLayout;
		setFullscreenLayout(this.defaultFullscreenLayout);
	};

	switchFullscreenLayout: (layout: FullscreenWallpaperLayout) => void = (
		layout: FullscreenWallpaperLayout,
	) => {
		if (this.fullscreenLayout === layout) return;
		this.fullscreenLayout = layout;
		setFullscreenLayout(layout);
	};

	resetLayout: () => void = () => {
		this.currentLayout = clearLayoutPreference();
	};

	resetWavesEnabled: () => void = () => {
		this.wavesEnabled = this.defaultWavesEnabled;
		setWavesEnabled(this.defaultWavesEnabled);
	};

	resetGradientEnabled: () => void = () => {
		this.gradientEnabled = this.defaultGradientEnabled;
		setGradientEnabled(this.defaultGradientEnabled);
	};

	resetBannerSettings: () => void = () => {
		if (
			this.isBannerTitleSwitchable &&
			this.bannerTitleEnabled !== this.defaultBannerTitleEnabled
		) {
			this.bannerTitleEnabled = this.defaultBannerTitleEnabled;
			setBannerTitleEnabled(this.defaultBannerTitleEnabled);
		}
		if (
			this.isWavesSwitchable &&
			this.wavesEnabled !== this.defaultWavesEnabled
		) {
			this.wavesEnabled = this.defaultWavesEnabled;
			setWavesEnabled(this.defaultWavesEnabled);
		}
		if (
			this.isGradientSwitchable &&
			this.gradientEnabled !== this.defaultGradientEnabled
		) {
			this.gradientEnabled = this.defaultGradientEnabled;
			setGradientEnabled(this.defaultGradientEnabled);
		}
		if (
			this.isBannerCarouselSwitchable &&
			this.bannerCarouselEnabled !== this.defaultBannerCarouselEnabled
		) {
			this.bannerCarouselEnabled = this.defaultBannerCarouselEnabled;
			setBannerCarouselEnabled(this.defaultBannerCarouselEnabled);
		}
	};

	resetOverlaySettings: () => void = () => {
		if (
			this.isOverlayOpacitySwitchable &&
			this.overlayOpacity !== this.defaultOverlayOpacity
		) {
			this.overlayOpacity = this.defaultOverlayOpacity;
			setOverlayOpacity(this.defaultOverlayOpacity);
		}
		if (
			this.isOverlayBlurSwitchable &&
			this.overlayBlur !== this.defaultOverlayBlur
		) {
			this.overlayBlur = this.defaultOverlayBlur;
			setOverlayBlur(this.defaultOverlayBlur);
		}
		if (
			this.isOverlayCardOpacitySwitchable &&
			this.overlayCardOpacity !== this.defaultOverlayCardOpacity
		) {
			this.overlayCardOpacity = this.defaultOverlayCardOpacity;
			setOverlayCardOpacity(this.defaultOverlayCardOpacity);
		}

		requestAnimationFrame(this.refreshAllRangeProgress);
	};

	toggleWavesEnabled: () => void = () => {
		this.wavesEnabled = !this.wavesEnabled;
		setWavesEnabled(this.wavesEnabled);
	};

	toggleGradientEnabled: () => void = () => {
		this.gradientEnabled = !this.gradientEnabled;
		setGradientEnabled(this.gradientEnabled);
	};

	toggleBannerTitleEnabled: () => void = () => {
		this.bannerTitleEnabled = !this.bannerTitleEnabled;
		setBannerTitleEnabled(this.bannerTitleEnabled);
	};

	toggleBannerCarouselEnabled: () => void = () => {
		this.bannerCarouselEnabled = !this.bannerCarouselEnabled;
		setBannerCarouselEnabled(this.bannerCarouselEnabled);
	};

	resetSakura: () => void = () => {
		this.sakuraEnabled = this.defaultSakuraEnabled;
		setSakuraEnabled(this.defaultSakuraEnabled);
	};

	toggleSakuraEnabled: () => void = () => {
		this.sakuraEnabled = !this.sakuraEnabled;
		setSakuraEnabled(this.sakuraEnabled);
	};

	toggleCardBorderEnabled: () => void = () => {
		this.cardBorderEnabled = !this.cardBorderEnabled;
		setCardBorderEnabled(this.cardBorderEnabled);
	};

	toggleCardFollowThemeEnabled: () => void = () => {
		this.cardFollowThemeEnabled = !this.cardFollowThemeEnabled;
		setCardFollowThemeEnabled(this.cardFollowThemeEnabled);
	};

	resetCardSettings: () => void = () => {
		if (
			this.isCardBorderSwitchable &&
			this.cardBorderEnabled !== this.defaultCardBorderEnabled
		) {
			this.cardBorderEnabled = this.defaultCardBorderEnabled;
			setCardBorderEnabled(this.defaultCardBorderEnabled);
		}
		if (
			this.isCardFollowThemeSwitchable &&
			this.cardFollowThemeEnabled !== this.defaultCardFollowThemeEnabled
		) {
			this.cardFollowThemeEnabled = this.defaultCardFollowThemeEnabled;
			setCardFollowThemeEnabled(this.defaultCardFollowThemeEnabled);
		}
	};

	switchWallpaperMode: (newMode: WALLPAPER_MODE) => void = (
		newMode: WALLPAPER_MODE,
	) => {
		this.wallpaperMode = newMode;
		setWallpaperMode(newMode);
		window.scrollTo({ top: 0 });

		if (newMode === WALLPAPER_OVERLAY || newMode === WALLPAPER_FULLSCREEN) {
			requestAnimationFrame(this.refreshAllRangeProgress);
		}
	};

	checkScreenSize: () => void = () => {
		const width = window.innerWidth;
		this.isMobileViewport = width < 1024;
		this.isListForcedGrid = width < POST_LIST_MIN_WIDTH;
		this.effectiveDefaultLayout = getDefaultLayout(width);
		this.currentLayout = getLayout();
	};

	updateRangeProgress: (input: HTMLInputElement) => void = (
		input: HTMLInputElement,
	) => {
		const min = Number(input.min || 0);
		const max = Number(input.max || 100);
		const value = Number(input.value || 0);
		const progress = ((value - min) * 100) / (max - min || 1);
		input.style.setProperty(
			"--range-progress",
			`${Math.min(100, Math.max(0, progress))}%`,
		);
	};

	refreshAllRangeProgress: () => void = () => {
		const panel = document.getElementById("display-setting");
		if (!panel) return;

		const rangeInputs = Array.from(
			panel.querySelectorAll('input[type="range"]'),
		) as HTMLInputElement[];

		rangeInputs.forEach((input) => {
			this.updateRangeProgress(input);
		});
	};

	switchLayout: (layout: PostListLayout) => void = (layout: PostListLayout) => {
		if (
			!this.mounted ||
			this.isSwitching ||
			this.currentLayout === layout ||
			(layout === "list" && window.innerWidth < POST_LIST_MIN_WIDTH)
		)
			return;
		this.isSwitching = true;
		this.currentLayout = setLayout(layout);
		setTimeout(() => {
			this.isSwitching = false;
		}, 500);
	};

	handleAutoWallpaperHueToggle: (next: boolean) => void = (next: boolean) => {
		this.autoWallpaperHue = next;
		const applied = setAutoWallpaperHueEnabled(next);
		if (applied !== null) {
			this.hue = applied;
		}
	};

	handleManualHueInput: () => void = () => {
		if (this.autoWallpaperHue) {
			this.autoWallpaperHue = false;
			setAutoWallpaperHueEnabled(false);
		}
		setHue(this.hue);
	};

	setReadingFontPercent: (percent: number) => void = (percent: number) => {
		this.readingFontPercent = applyReadingFontPercent(percent, true);
		requestAnimationFrame(this.refreshAllRangeProgress);
	};

	decreaseReadingFontPercent: () => void = () => {
		this.setReadingFontPercent(
			this.readingFontPercent - STEP_READING_FONT_PERCENT,
		);
	};

	increaseReadingFontPercent: () => void = () => {
		this.setReadingFontPercent(
			this.readingFontPercent + STEP_READING_FONT_PERCENT,
		);
	};

	resetReadingFontPercent: () => void = () => {
		this.setReadingFontPercent(DEFAULT_READING_FONT_PERCENT);
	};
}
