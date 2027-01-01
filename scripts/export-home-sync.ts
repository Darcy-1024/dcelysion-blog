import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { backgroundWallpaper } from "../src/config/backgroundWallpaper";
import music from "../src/config/manifests/music.json" with { type: "json" };
import { profileConfig } from "../src/config/profileConfig";
import { siteConfig } from "../src/config/siteConfig";

import {
	makeProbe,
	origins,
	probeBytes,
	probePath,
	sha256,
	versionPath,
} from "./blog-route-contract.mjs";

const { values } = parseArgs({ options: { output: { type: "string" } } });
const { desktop, mobile } = backgroundWallpaper.src as {
	desktop: string[];
	mobile: string[];
};

const manifest = {
	version: 1,
	blogRoute: {
		origins,
		probeBytes,
		probePath,
		versionPath,
		probeSha256: sha256(makeProbe()),
	},
	site: {
		site_url: siteConfig.site_url,
		accentHue: siteConfig.themeColor.hue,
		favicon: siteConfig.favicon.map(({ src, sizes }) => ({ src, sizes })),
	},
	profile: {
		bio: profileConfig.bio,
		avatar: profileConfig.avatar,
		links: profileConfig.links.map(({ name, icon, url }) => ({
			name,
			icon,
			url,
		})),
	},
	wallpapers: { desktop, mobile },
	music: { version: music.version, tracks: music.tracks },
};

const json = `${JSON.stringify(manifest, null, 2)}\n`;
if (values.output !== undefined) {
	writeFileSync(values.output, json, "utf8");
} else {
	process.stdout.write(json);
}
