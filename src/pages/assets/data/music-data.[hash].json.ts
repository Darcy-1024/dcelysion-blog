import type { APIRoute, GetStaticPaths } from "astro";
import { getMusicDataAsset } from "@/utils/music-data";

export const prerender = true;

export const getStaticPaths: GetStaticPaths = () => {
	const asset = getMusicDataAsset();
	return asset
		? [{ params: { hash: asset.hash }, props: { body: asset.body } }]
		: [];
};

export const GET: APIRoute = ({ props }) =>
	new Response(props.body, {
		headers: { "Content-Type": "application/json; charset=utf-8" },
	});
