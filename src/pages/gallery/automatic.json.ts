import { siteConfig } from "@/config";
import { isRouteEnabled } from "@/config/pageRegistry";
import { automaticPhotos } from "@/utils/automatic-gallery";
export const prerender = true;
export async function GET(): Promise<Response> {
	return Response.json(
		isRouteEnabled("/gallery/", siteConfig.pages)
			? await automaticPhotos()
			: [],
	);
}
