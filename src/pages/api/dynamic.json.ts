import { isRouteEnabled, pageRegistry } from "@/config/pageRegistry";
import { siteConfig } from "@/config/siteConfig";
import { getLocalDynamicEntries } from "@/utils/dynamic-server";

export async function GET(): Promise<Response> {
	const data = isRouteEnabled(pageRegistry.dynamic.path, siteConfig.pages)
		? await getLocalDynamicEntries()
		: [];

	return new Response(JSON.stringify(data), {
		headers: {
			"Content-Type": "application/json; charset=utf-8",
		},
	});
}
