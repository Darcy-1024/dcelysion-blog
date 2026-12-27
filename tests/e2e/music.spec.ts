import { expect, test } from "@playwright/test";
import {
	mockMusicMedia,
	SILENT_WAV,
	swupNavigate,
	waitForSwup,
} from "./music-fixture";

test.beforeEach(async ({ page }) => {
	await mockMusicMedia(page);
});

for (const path of [
	"/",
	"/posts/when-knowledge-stops-compressing-for-us/",
	"/music/",
]) {
	test(`浏览 ${path} 不会启动音频流`, async ({ page }) => {
		const requests: string[] = [];
		page.on("request", (request) => {
			if (/\.(?:mp3|wav|flac|m4a|ogg)(?:$|\?)/i.test(request.url()))
				requests.push(request.url());
		});
		await page.goto(path);
		await page.keyboard.press("Tab");
		await page.waitForFunction(
			() => window.__fireflyMusic?.getState().initialized,
		);
		expect(await page.locator("body > audio").getAttribute("src")).toBeNull();
		expect(requests).toHaveLength(0);
	});
}

test("省流量时首次键盘定位后播放，暂停恢复保留断点", async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem("music-player-volume", "invalid");
		Object.defineProperty(navigator, "connection", {
			value: { saveData: true },
		});
	});
	await page.goto("/music/");
	const slider = page.locator("[data-vinyl-progress-track]");
	await slider.press("ArrowRight");
	await expect(slider).toHaveAttribute("aria-valuenow", "5");
	const audio = page.locator("body > audio");
	await expect(audio).toHaveJSProperty("paused", true);
	const play = page.locator("[data-vinyl-play]");
	await play.click();
	await expect
		.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
		.toBeGreaterThan(1);
	await play.click();
	await expect(audio).toHaveJSProperty("paused", true);
	const time = await audio.evaluate((el: HTMLAudioElement) => el.currentTime);
	await play.click();
	await expect
		.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
		.toBeGreaterThan(time);
});

test("旧的 play 拒绝不会中断下一首，暂停后不再响应过期回调", async ({
	page,
}) => {
	await page.goto("/music/");
	await page.evaluate(() => {
		const audio = document.querySelector<HTMLAudioElement>("body > audio");
		if (!audio) throw new Error("missing audio");
		const play = audio.play.bind(audio);
		audio.play = () => {
			audio.play = play;
			return new Promise<void>((_, reject) =>
				window.addEventListener(
					"reject-old",
					() => reject(new DOMException("test", "NotAllowedError")),
					{ once: true },
				),
			);
		};
	});
	await page.locator("[data-vinyl-play]").click();
	await page.locator("[data-vinyl-next]").click();
	const deck = page.locator("[data-vinyl-deck]");
	await expect(deck).toHaveAttribute("data-playing", "true");
	await page.evaluate(() => window.dispatchEvent(new Event("reject-old")));
	await expect(deck).toHaveAttribute("data-playing", "true");
	await page.evaluate(() =>
		window.dispatchEvent(new Event("fm:request-pause")),
	);
	await expect(deck).toHaveAttribute("data-playing", "false");
	await expect(deck).toHaveAttribute("data-buffering", "false");
});

test("首选线路失败只切一次，双源失败保留错误并允许点击重试", async ({
	page,
}) => {
	const primary = "https://music.dcelysion.cn/fixture.wav";
	const backup = "https://media-tx.dcelysion.cn/media/objects/fixture.wav";
	await page.addInitScript(() =>
		sessionStorage.setItem(
			"dcelysion.media.route.v1",
			JSON.stringify({
				version: 1,
				phase: "ready",
				preferred: "r2",
				tencentAllowed: true,
			}),
		),
	);
	await page.route("**/media-routing/distribution-v1.json", (route) =>
		route.fulfill({
			headers: { "access-control-allow-origin": "*" },
			json: {
				version: 1,
				snapshot: "fixture",
				entries: [
					{
						id: "test",
						key: "fixture.wav",
						variant: "original",
						sha256: "a".repeat(64),
						size: SILENT_WAV.length,
						mime: "audio/wav",
						defaultUrl: primary,
						sources: { r2: primary, tencent: backup },
					},
				],
			},
		}),
	);
	const seen: string[] = [];
	let fail = true;
	for (const url of [primary, backup])
		await page.route(url, (route) => {
			seen.push(url);
			return fail || url === primary
				? route.fulfill({ status: 503, body: "" })
				: route.fulfill({ contentType: "audio/wav", body: SILENT_WAV });
		});
	await page.goto("/music/");
	await page.evaluate((url) => {
		const mgr = window.__fireflyMusic;
		if (!mgr) throw new Error("missing manager");
		mgr.getState().playlist[0].url = url;
		mgr.loadTrack(0, false);
	}, primary);
	const play = page.locator("[data-vinyl-play]");
	await play.click();
	await expect(page.locator("[data-vinyl-status]")).toHaveText("播放器错误");
	await expect(play).not.toHaveAttribute("aria-busy", "true");
	expect(seen).toEqual([primary, backup]);
	fail = false;
	await play.click();
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	expect(seen).toEqual([primary, backup, primary, backup]);
	await play.click();
	await play.click();
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	expect(seen).toHaveLength(4);
});

test("按需加载歌词，切歌取消未完成的请求，失败状态跨页保留且可重试", async ({
	page,
}) => {
	let reads = 0;
	let cancelled = false;
	const slow = "https://music.dcelysion.cn/slow.lrc";
	const retry = "https://music.dcelysion.cn/retry.lrc";
	const headers = { "access-control-allow-origin": "*" };
	await page.route(slow, (route) =>
		route.fulfill({ body: "[00:00.00]stale", headers }),
	);
	await page.route(retry, (route) => {
		reads++;
		return route.fulfill({
			status: reads === 1 ? 503 : 200,
			body: "[00:00.00]A\n[00:01.00]B",
			headers,
		});
	});
	await page.addInitScript((slow) => {
		const fetch = window.fetch;
		window.fetch = (input, init) =>
			String(input) === slow
				? new Promise<never>((_, reject) => {
						init?.signal?.addEventListener("abort", () => {
							Reflect.set(window, "cancelledLyrics", true);
							reject(init.signal?.reason);
						});
					})
				: fetch(input, init);
	}, slow);
	await page.goto("/music/");
	await waitForSwup(page);
	await page.evaluate(
		([slow, retry]) => {
			const mgr = window.__fireflyMusic;
			if (!mgr) throw Error("missing manager");
			const list = mgr.getState().playlist;
			list[0].lrc = slow;
			list[1].lrc = retry;
			mgr.loadTrack(0, false);
		},
		[slow, retry],
	);
	expect(
		await page.evaluate(() => window.__fireflyMusic?.getState().lyricsStatus),
	).toBe("idle");
	const lyrics = page.locator('[data-am-tab="lyrics"]');
	const message = page.locator("[data-am-lyrics-message]");
	await lyrics.click();
	await expect(message).toHaveText("正在加载歌词...");
	await page.locator("[data-vinyl-next]").click();
	await expect(message).toHaveText("歌词加载失败");
	cancelled = await page.evaluate(() => Reflect.get(window, "cancelledLyrics"));
	expect(cancelled).toBe(true);
	await swupNavigate(page, "/about/");
	await expect(page).toHaveURL(/\/about\/$/);
	await swupNavigate(page, "/music/");
	await expect(message).toHaveText("歌词加载失败");
	expect(reads).toBe(1);
	await lyrics.click();
	await lyrics.click();
	await expect(page.locator(".am-lyric-line")).toHaveText(["A", "B"]);
	expect(reads).toBe(2);
});

test("移动端收起的列表延后加载封面，展开后补齐", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/music/");
	const covers = page.locator("[data-vinyl-track-row] img");
	expect(await covers.count()).toBeGreaterThan(1);
	await expect(page.locator("[data-vinyl-track-row] img[src]")).toHaveCount(0);
	await page.locator('[data-am-tab="queue"]').click();
	await expect(page.locator("[data-vinyl-track-row] img[src]")).toHaveCount(
		await covers.count(),
	);
	await expect
		.poll(() =>
			covers.first().evaluate((img: HTMLImageElement) => img.naturalWidth),
		)
		.toBeGreaterThan(0);
});
