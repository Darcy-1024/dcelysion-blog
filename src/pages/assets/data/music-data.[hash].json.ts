import type { APIRoute, GetStaticPaths } from "astro";
import { getMusicDataAsset, getWidgetMusicDataAsset } from "@/utils/music-data";

export const prerender = true;

export const getStaticPaths: GetStaticPaths = () => {
	const asset = getMusicDataAsset();
	if (!asset) return [];
	const widget = getWidgetMusicDataAsset();
	const assets =
		widget && widget.hash !== asset.hash ? [asset, widget] : [asset];
	return assets.map(({ hash, body }) => ({
		params: { hash },
		props: { body },
	}));
};

export const GET: APIRoute = ({ props }) =>
	new Response(props.body, {
		headers: { "Content-Type": "application/json; charset=utf-8" },
	});
