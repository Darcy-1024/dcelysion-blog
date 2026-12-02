import { h } from "hastscript";
import I18nKey from "../i18n/i18nKey.ts";
import { i18n } from "../i18n/translation.ts";

function button(action, label, icon, alternateIcon) {
	return h(
		"button",
		{
			type: "button",
			"data-action": action,
			ariaLabel: i18n(label),
			hidden: action === "overlay-play",
		},
		[
			h("span", { ariaHidden: "true", "data-icon": action }, icon),
			alternateIcon &&
				h(
					"span",
					{ ariaHidden: "true", "data-icon": alternateIcon[0], hidden: true },
					alternateIcon[1],
				),
		],
	);
}

function controls(isVideo) {
	return h("div.embed-media__controls", { hidden: true }, [
		button("play", I18nKey.musicPlay, "\u25b6", ["pause", "\u23f8"]),
		h("input", {
			type: "range",
			"data-role": "seek",
			ariaLabel: i18n(I18nKey.musicProgress),
			min: "0",
			max: "0",
			step: "any",
			value: "0",
			disabled: true,
		}),
		h("span", { "data-role": "current" }, "--:--"),
		h("span", { "data-role": "duration" }, "--:--"),
		isVideo
			? button("mute", I18nKey.mediaMute, "\u{1f50a}", ["unmute", "\u{1f507}"])
			: null,
		isVideo
			? button("fullscreen", I18nKey.mediaEnterFullscreen, "\u26f6", [
					"exit-fullscreen",
					"\u2715",
				])
			: null,
	]);
}

export function MusicCardComponent({ src, title, artist, cover, lrc }) {
	if (!src?.trim()) return null;

	return h(
		"figure.embed-media",
		{ "data-embed-media": "music", "data-lrc": lrc || undefined },
		[
			cover
				? h("img.embed-media__cover", {
						src: cover,
						alt: "",
						"data-no-gallery": "",
					})
				: null,
			h("figcaption", [
				h("span.embed-media__title", title || i18n(I18nKey.music)),
				artist ? h("span.embed-media__artist", artist) : null,
			]),
			lrc
				? h("p.embed-media__lyric", { ariaLive: "polite", hidden: true })
				: null,
			controls(false),
			h("audio", { preload: "metadata", controls: true, src }),
		],
	);
}

export function VideoCardComponent({ src, title, poster, portrait }) {
	if (!src?.trim()) return null;

	const orientation =
		portrait === "true" || portrait === "false" ? portrait : "auto";
	return h(
		"figure.embed-media",
		{
			className: orientation === "true" ? ["is-portrait"] : [],
			"data-embed-media": "video",
			"data-portrait": orientation,
		},
		[
			h("div.embed-media__stage", [
				poster
					? h("img.embed-media__ambient", {
							src: poster,
							alt: "",
							ariaHidden: "true",
							"data-no-gallery": "",
						})
					: null,
				h("video", {
					preload: "metadata",
					controls: true,
					playsInline: true,
					src,
					poster,
				}),
				button("overlay-play", I18nKey.musicPlay, "\u25b6", null),
			]),
			controls(true),
			title ? h("figcaption", h("span.embed-media__title", title)) : null,
		],
	);
}
