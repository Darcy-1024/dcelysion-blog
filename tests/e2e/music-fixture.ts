import type { Page } from "@playwright/test";

function createSilentWav(durationSeconds = 1, sampleRate = 8000): Buffer {
	const dataSize = durationSeconds * sampleRate;
	const buffer = Buffer.alloc(44 + dataSize);
	buffer.write("RIFF", 0);
	buffer.writeUInt32LE(36 + dataSize, 4);
	buffer.write("WAVE", 8);
	buffer.write("fmt ", 12);
	buffer.writeUInt32LE(16, 16);
	buffer.writeUInt16LE(1, 20);
	buffer.writeUInt16LE(1, 22);
	buffer.writeUInt32LE(sampleRate, 24);
	buffer.writeUInt32LE(sampleRate, 28);
	buffer.writeUInt16LE(1, 32);
	buffer.writeUInt16LE(8, 34);
	buffer.write("data", 36);
	buffer.writeUInt32LE(dataSize, 40);
	buffer.fill(0x80, 44);
	return buffer;
}

export const SILENT_WAV = createSilentWav(15);
const PIXEL_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

export async function mockMusicMedia(page: Page): Promise<void> {
	// Only the local preview can fall through. Block all external resources,
	// including future media providers and extensionless audio URLs.
	await page.route("**/*", (route) => {
		const url = new URL(route.request().url());
		if (/\.(?:flac|mp3|ogg|wav|m4a)$/i.test(url.pathname)) {
			return route.fulfill({
				contentType: "audio/wav",
				headers: { "accept-ranges": "bytes" },
				body: SILENT_WAV,
			});
		}
		if (/\.lrc$/i.test(url.pathname)) return route.fulfill({ body: "" });
		if (
			["music.dcelysion.cn", "media-tx.dcelysion.cn"].includes(url.hostname)
		) {
			return route.fulfill({ contentType: "image/png", body: PIXEL_PNG });
		}
		if (url.pathname.startsWith("/assets/music/")) return route.abort();
		return ["localhost", "127.0.0.1"].includes(url.hostname)
			? route.continue()
			: route.abort();
	});
}

export async function waitForSwup(page: Page): Promise<void> {
	await page.waitForFunction(() => Boolean(Reflect.get(window, "swup")));
}

export async function swupNavigate(page: Page, href: string): Promise<void> {
	await page.evaluate((targetHref) => {
		const existing = document.getElementById("__e2e-swup-link");
		existing?.remove();
		const link = document.createElement("a");
		link.id = "__e2e-swup-link";
		link.href = targetHref;
		link.textContent = "E2E Nav";
		link.style.position = "fixed";
		// 避开移动端固定导航栏和底部迷你播放器。
		link.style.top = "50%";
		link.style.left = "50%";
		link.style.zIndex = "99999";
		document.querySelector("main")?.append(link);
	}, href);
	const link = page.locator("#__e2e-swup-link");
	await link.click();
	// History changes before Swup replaces main. A second navigation must
	// not inject its link into the outgoing page.
	await link.waitFor({ state: "detached" });
	await page.waitForFunction(
		() => !document.documentElement.classList.contains("is-changing"),
	);
}
