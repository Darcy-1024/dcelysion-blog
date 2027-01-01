import { expect, type Page, test } from "@playwright/test";
import distribution from "../../src/config/manifests/media-distribution.json" with {
	type: "json",
};
import {
	fulfillSeekableWav,
	mockMusicMedia,
	SILENT_WAV,
	swupNavigate,
	waitForSwup,
} from "./music-fixture";

const routingPrimary = "https://music.dcelysion.cn/fixture.wav";
const routingBackup = "https://media-tx.dcelysion.cn/media/objects/fixture.wav";
const routingCapacity = "https://media-tx.dcelysion.cn/media/capacity";
const distributionPattern = "**/media-routing/distribution-v1.json";
const timingLyrics = [
	"[00:00.000]<00:02.000>Alpha <00:07.000>one<00:08.000>",
	"[00:09.000]<00:10.000>Bravo <00:11.000>two<00:12.000>",
].join("\n");
const playlistFixture = Array.from({ length: 125 }, (_, index) => ({
	name: `Fixture ${index + 1}`,
	artist: "Fixture artist",
	url: `https://music.dcelysion.cn/playlist-fixture-${index}.wav`,
	pic: "",
}));

async function mockMusicRouting(page: Page): Promise<void> {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", {
			value: { saveData: true },
		});
		sessionStorage.setItem(
			"dcelysion.media.route.v1",
			JSON.stringify({
				version: 1,
				phase: "ready",
				preferred: "r2",
			}),
		);
	});
	await page.route(distributionPattern, (route) =>
		route.fulfill({
			headers: { "access-control-allow-origin": "*" },
			json: {
				version: 1,
				snapshot: `public-${"a".repeat(64)}`,
				entries: [
					...distribution.entries,
					{
						id: "test",
						key: "fixture.wav",
						variant: "original",
						sha256: "a".repeat(64),
						size: SILENT_WAV.length,
						mime: "audio/wav",
						defaultUrl: routingPrimary,
						sources: { r2: routingPrimary, tencent: routingBackup },
					},
				],
			},
		}),
	);
}

async function loadRoutingTrack(page: Page, lyrics?: string): Promise<void> {
	const distribution = page.waitForResponse(distributionPattern);
	await page.goto("/music/");
	await distribution;
	await page.waitForFunction(
		() => window.__fireflyMusic?.getState().initialized,
	);
	await page.evaluate(
		({ url, lyrics }) => {
			const mgr = window.__fireflyMusic;
			if (!mgr) throw new Error("missing manager");
			Object.assign(mgr.getState().playlist[0], {
				url,
				alacUrl: undefined,
				lrc: lyrics,
			});
			mgr.loadTrack(0, false);
		},
		{ url: routingPrimary, lyrics },
	);
}

async function dragProgress(page: Page, ratio: number): Promise<void> {
	const slider = page.locator("[data-vinyl-progress-track]");
	const box = await slider.boundingBox();
	if (!box) throw new Error("missing progress slider");
	const y = box.y + box.height / 2;
	await page.mouse.move(box.x + box.width * 0.25, y);
	await page.mouse.down();
	try {
		await expect(slider).toHaveAttribute("data-dragging", "true");
		await page.mouse.move(box.x + box.width * ratio, y, { steps: 4 });
	} finally {
		await page.mouse.up();
	}
	await expect(slider).toHaveAttribute("data-dragging", "false");
}

test.beforeEach(async ({ page }) => {
	await mockMusicMedia(page);
});

test("@core 轻量歌单在 Swup 进入分享页时只扩展一次，离开后保留选曲", async ({
	page,
}) => {
	const assets: string[] = [];
	page.on("request", (request) => {
		if (/\/assets\/data\/music-data\.[a-f0-9]+\.json$/.test(request.url()))
			assets.push(request.url());
	});
	await page.goto("/");
	await waitForSwup(page);
	await page.waitForFunction(
		() => window.__fireflyMusic?.getState().initialized,
	);
	const count = () =>
		page.evaluate(() => window.__fireflyMusic?.getState().playlist.length);
	expect(await count()).toBe(9);
	expect(assets).toHaveLength(1);
	const audio = await page.locator("body > audio").elementHandle();
	await swupNavigate(page, "/music/?track=track-120");
	await expect.poll(count).toBeGreaterThan(119);
	const index = () =>
		page.evaluate(() => window.__fireflyMusic?.getState().currentIndex);
	const expected = await page
		.locator('[data-vinyl-track-row][data-track-id="track-120"]')
		.getAttribute("data-index");
	expect(Number(expected)).toBeGreaterThan(8);
	await expect.poll(index).toBe(Number(expected));
	await swupNavigate(page, "/about/");
	expect(await index()).toBe(Number(expected));
	expect(
		await audio?.evaluate(
			(el) => el === document.querySelector("body > audio"),
		),
	).toBe(true);
	expect(assets).toHaveLength(2);
	expect(new Set(assets).size).toBe(2);
});

test("@core 完整歌单失败提示在预热后保留，重试和最后一次重新选曲均生效", async ({
	page,
}) => {
	await page.route("**/assets/data/music-data.*.json", (route) =>
		route.fulfill({
			json: { localPlaylist: playlistFixture.slice(0, 9), coverPalettes: {} },
		}),
	);
	await page.goto("/");
	await waitForSwup(page);
	await page.waitForFunction(
		() => window.__fireflyMusic?.getState().initialized,
	);
	const full = await page.evaluate(() =>
		String(window.__fireflyMusic?.getState().config.dataUrl),
	);
	let attempts = 0;
	let releaseRetry!: () => void;
	let releaseSelection!: () => void;
	const retryGate = new Promise<void>((resolve) => {
		releaseRetry = resolve;
	});
	const selectionGate = new Promise<void>((resolve) => {
		releaseSelection = resolve;
	});
	await page.route(full, async (route) => {
		attempts++;
		if (attempts <= 2) {
			if (attempts === 2) await retryGate;
			return route.fulfill({ status: 503 });
		}
		await selectionGate;
		return route.fulfill({
			json: { localPlaylist: playlistFixture, coverPalettes: {} },
		});
	});
	await swupNavigate(page, "/music/");
	const error = page.locator("[data-vinyl-error]");
	const retry = page.locator("[data-vinyl-playlist-retry]");
	const audio = page.locator("body > audio");
	await expect(error).toBeVisible();
	await expect(error).toHaveText("完整歌单加载失败");
	await expect(audio).toHaveAttribute("src", playlistFixture[0].url);
	await expect(error).toBeVisible();
	expect(
		await page.evaluate(
			() => window.__fireflyMusic?.getState().playlist.length,
		),
	).toBe(9);
	await page.locator("[data-vinyl-play]").click();
	await expect(audio).toHaveJSProperty("paused", false);
	await expect(error).toBeVisible();
	await retry.click();
	try {
		await expect(retry).toBeDisabled();
		await expect(error).toBeVisible();
		await expect.poll(() => attempts).toBe(2);
	} finally {
		releaseRetry();
	}
	await expect(retry).toBeEnabled();
	await expect(error).toBeVisible();
	const stage = page.locator("[data-vinyl-deck]");
	if ((await stage.getAttribute("data-active-tab")) !== "queue") {
		await page.locator('[data-am-tab="queue"]').click();
	}
	await expect(stage).toHaveAttribute("data-active-tab", "queue");
	try {
		for (const index of [12, 15]) {
			await page
				.locator(`[data-vinyl-track-row][data-index="${index}"]`)
				.click();
		}
		await expect.poll(() => attempts).toBe(3);
		await expect(audio).toHaveAttribute("src", playlistFixture[0].url);
	} finally {
		releaseSelection();
	}
	await expect(audio).toHaveAttribute("src", playlistFixture[15].url);
	await expect
		.poll(() =>
			page.evaluate(() => window.__fireflyMusic?.getState().currentIndex),
		)
		.toBe(15);
	await expect(error).toBeHidden();
	await expect(retry).toBeHidden();
	expect(attempts).toBe(3);
});

test("首次打开分享曲目时整表加载失败，可重试并恢复原选曲", async ({ page }) => {
	let attempts = 0;
	await page.route("**/assets/data/music-data.*.json", (route) =>
		++attempts === 1
			? route.fulfill({ status: 503 })
			: route.fulfill({
					json: { localPlaylist: playlistFixture, coverPalettes: {} },
				}),
	);
	await page.goto("/music/?track=track-120");
	const error = page.locator("[data-vinyl-error]");
	const retry = page.locator("[data-vinyl-playlist-retry]");
	await expect(error).toHaveText("完整歌单加载失败");
	await expect(error).toBeVisible();
	await expect(retry).toBeEnabled();
	await retry.click();
	const linked = page.locator(
		'[data-vinyl-track-row][data-track-id="track-120"]',
	);
	const index = Number(await linked.getAttribute("data-index"));
	await expect
		.poll(() =>
			page.evaluate(() => window.__fireflyMusic?.getState().currentIndex),
		)
		.toBe(index);
	await expect(error).toBeHidden();
	await expect(retry).toBeHidden();
	expect(attempts).toBe(2);
});

for (const path of ["/", "/posts/when-knowledge-stops-compressing-for-us/"]) {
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
	await page.evaluate(() => window.__fireflyMusic?.warmUp());
	await expect(page.locator("body > audio")).not.toHaveAttribute("src", /.+/);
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

test("@core 首选线路失败只切一次，双源失败保留错误并允许点击重试", async ({
	page,
}) => {
	await mockMusicRouting(page);
	const primary = routingPrimary;
	const backup = routingBackup;
	const seen: string[] = [];
	let fail = true;
	for (const url of [primary, backup])
		await page.route(url, (route) => {
			seen.push(url);
			return fail || url === primary
				? route.fulfill({ status: 503, body: "" })
				: route.fulfill({ contentType: "audio/wav", body: SILENT_WAV });
		});
	await loadRoutingTrack(page);
	const play = page.locator("[data-vinyl-play]");
	const deck = page.locator("[data-vinyl-deck]");
	const error = deck.getByRole("alert");
	await play.click();
	await expect(error).toBeVisible();
	await expect(error).toHaveText("播放器错误");
	await expect(play).not.toHaveAttribute("aria-busy", "true");
	await expect(deck).toHaveAttribute("data-playing", "false");
	expect(seen).toEqual([primary, backup]);
	fail = false;
	await play.click();
	await expect(deck).toHaveAttribute("data-playing", "true");
	await expect(error).toBeHidden();
	expect(seen).toEqual([primary, backup, primary, backup]);
	await play.click();
	await expect(deck).toHaveAttribute("data-playing", "false");
	await play.click();
	await expect(deck).toHaveAttribute("data-playing", "true");
	expect(seen).toHaveLength(4);
});

test("原始来源失败后停在当前歌曲，点击播放可原地重试", async ({ page }) => {
	await mockMusicRouting(page);
	await loadRoutingTrack(page);
	const original = "https://music.dcelysion.cn/unlisted.wav";
	await page.evaluate((url) => {
		const mgr = window.__fireflyMusic;
		if (!mgr) throw new Error("missing manager");
		mgr.getState().playlist[0].url = url;
		mgr.loadTrack(0, false);
	}, original);
	await page.route(original, (route) => route.fulfill({ status: 503 }), {
		times: 1,
	});
	const play = page.locator("[data-vinyl-play]");
	await play.click();
	const error = page.locator("[data-vinyl-error]");
	await expect(error).toBeVisible();
	// Advance past the former two-second skip timer.
	await page.waitForTimeout(2300);
	await expect(error).toBeVisible();
	await expect(page.locator("body > audio")).toHaveAttribute("src", original);
	await play.click();
	await expect(error).toBeHidden();
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	await expect(page.locator("body > audio")).toHaveAttribute("src", original);
});

test("@core 移动端清单不可用时，已登记的曲目仍可同曲容灾和手选国内线路", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockMusicRouting(page);
	await page.route(distributionPattern, (route) => route.abort());
	await page.route("https://music.dcelysion.cn/covers/**", (route) =>
		route.abort(),
	);
	await page.route("https://media-tx.dcelysion.cn/**/cover-*.avif", (route) =>
		route.abort(),
	);
	let permits = 0;
	await page.route(routingCapacity, (route) => {
		permits++;
		return route.fulfill({
			headers: { "access-control-allow-origin": "*" },
			json: { allowed: true, expiresAt: Date.now() + 20_000 },
		});
	});
	const requests: string[] = [];
	await page.route(/\.flac$/, (route) => {
		const url = new URL(route.request().url());
		requests.push(url.hostname);
		return url.hostname === "music.dcelysion.cn"
			? route.fulfill({ status: 503 })
			: route.fulfill({ contentType: "audio/wav", body: SILENT_WAV });
	});
	await page.goto("/music/");
	await page.locator('[data-am-tab="queue"]').click();
	await page.locator('[data-track-id="track-113"]').click();
	for (const cover of [
		page.locator('[data-track-id="track-113"] img'),
		page.locator("[data-vinyl-cover]"),
	]) {
		await expect(cover).toHaveAttribute(
			"src",
			/^\/images\/external\/music\/fdc85110.*\.webp$/,
		);
		await expect
			.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth))
			.toBeGreaterThan(100);
	}
	const audio = page.locator("body > audio");
	await expect(audio).toHaveAttribute(
		"src",
		/media-tx\..*track-2be5ce2977\.flac$/,
	);
	await expect
		.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
		.toBeGreaterThan(0);
	expect(permits).toBe(0);
	const settings = page.locator("[data-vinyl-visuals-btn]");
	await settings.click();
	await page.locator('[data-vinyl-route-choice="tencent"]').click();
	await expect(page.locator("[data-vinyl-route-active]")).toHaveText(
		"国内线路",
	);
	await settings.click();
	await page.locator('[data-track-id="track-116"]').click();
	await expect(audio).toHaveAttribute(
		"src",
		/media-tx\..*track-37f0a1d7a3\.flac$/,
	);
	await expect
		.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
		.toBeGreaterThan(0);
	await expect(page.locator("[data-vinyl-error]")).toBeHidden();
	expect(requests).toEqual([
		"music.dcelysion.cn",
		"media-tx.dcelysion.cn",
		"media-tx.dcelysion.cn",
	]);
});

test("@core 第 120 首 MP3 首次请求无响应，改用已登记的同曲备用源", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockMusicRouting(page);
	await page.route(distributionPattern, (route) => route.abort());
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(
		"https://music.dcelysion.cn/tracks/track-ec8627a44a.mp3",
		async (route) => {
			await gate;
			await route.abort();
		},
	);
	await page.goto("/music/");
	await page.locator('[data-am-tab="queue"]').click();
	try {
		await page.locator('[data-track-id="track-120"]').click();
		const audio = page.locator("body > audio");
		await expect(audio).toHaveAttribute(
			"src",
			/music\.dcelysion\.cn\/tracks\/track-ec8627a44a\.mp3$/,
		);
		await expect(audio).toHaveAttribute(
			"src",
			/media-tx\..*track-ec8627a44a\.mp3$/,
			{ timeout: 15_000 },
		);
		await expect
			.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
			.toBeGreaterThan(0);
		await expect(page.locator("[data-vinyl-error]")).toBeHidden();
	} finally {
		release();
	}
});

for (const originalStalls of [false, true]) {
	test(`@core ALAC 首播无响应后${originalStalls ? "原轨耗尽时允许重试" : "用同曲原轨继续播放"}`, async ({
		page,
	}) => {
		await page.addInitScript(() => {
			Object.defineProperty(navigator, "connection", {
				value: { saveData: true },
			});
			const canPlayType = HTMLMediaElement.prototype.canPlayType;
			HTMLMediaElement.prototype.canPlayType = function (type) {
				return type.includes("alac")
					? "probably"
					: canPlayType.call(this, type);
			};
		});
		const alac = "https://music.dcelysion.cn/stalled-fixture.m4a";
		const original = "https://music.dcelysion.cn/original-fixture.wav";
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const urls = originalStalls ? [alac, original] : [alac];
		for (const url of urls) {
			await page.route(url, async (route) => {
				await pending;
				await route.abort();
			});
		}
		try {
			await page.goto("/music/");
			await page.waitForFunction(
				() => window.__fireflyMusic?.getState().initialized,
			);
			await page.evaluate(
				([alac, original]) => {
					const mgr = window.__fireflyMusic;
					if (!mgr) throw new Error("missing manager");
					Object.assign(mgr.getState().playlist[0], {
						alacUrl: alac,
						url: original,
					});
					mgr.loadTrack(0, false);
				},
				[alac, original],
			);
			await page.locator("[data-vinyl-play]").click();
			const audio = page.locator("body > audio");
			const error = page.locator("[data-vinyl-error]");
			await expect(audio).toHaveAttribute("src", alac);
			await expect(audio).toHaveAttribute("src", original, { timeout: 15_000 });
			if (originalStalls) {
				await expect(error).toBeVisible({ timeout: 15_000 });
				await expect(audio).toHaveJSProperty("paused", true);
				for (const url of urls) await page.unroute(url);
				await page.locator("[data-vinyl-play]").click();
			}
			await expect
				.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
				.toBeGreaterThan(0);
			await expect(error).toBeHidden();
			await expect(page.locator("[data-vinyl-track-index]")).toHaveText(
				/^01 \/ /,
			);
		} finally {
			release();
		}
	});
}

test("@core 两线都失败后手选线路立即重试当前歌曲，播放中改偏好不中断", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await mockMusicRouting(page);
	const seen: string[] = [];
	for (const url of [routingPrimary, routingBackup]) {
		await page.route(url, (route) => {
			seen.push(url);
			return seen.length <= 2
				? route.fulfill({ status: 503 })
				: route.fulfill({ contentType: "audio/wav", body: SILENT_WAV });
		});
	}
	await loadRoutingTrack(page);
	await page.locator("[data-vinyl-play]").click();
	const error = page.locator("[data-vinyl-error]");
	await expect(error).toBeVisible();
	expect(seen).toEqual([routingPrimary, routingBackup]);
	await page.locator("[data-vinyl-visuals-btn]").click();
	await page.locator('[data-vinyl-route-choice="r2"]').click();
	await expect(error).toBeHidden();
	const audio = page.locator("body > audio");
	await expect
		.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
		.toBeGreaterThan(0);
	await page.locator('[data-vinyl-route-choice="tencent"]').click();
	await expect(
		page.locator('[data-vinyl-route-choice="tencent"]'),
	).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("[data-vinyl-route-active]")).toHaveText(
		"海外线路",
	);
	await expect(audio).toHaveAttribute("src", routingPrimary);
	expect(seen).toEqual([routingPrimary, routingBackup, routingPrimary]);
});

test("换歌后忽略上首歌迟到的备用源响应", async ({ page }) => {
	await mockMusicRouting(page);
	await page.route(routingPrimary, (route) => route.fulfill({ status: 503 }));
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(routingBackup, async (route) => {
		await gate;
		await route.fulfill({ contentType: "audio/wav", body: SILENT_WAV });
	});
	await loadRoutingTrack(page);
	const requested = page.waitForRequest(routingBackup);
	await page.locator("[data-vinyl-play]").click();
	try {
		await requested;
		await page.locator("[data-vinyl-next]").click();
	} finally {
		release();
	}
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	await expect(page.locator("[data-vinyl-error]")).toBeHidden();
	expect(
		await page.evaluate(() => window.__fireflyMusic?.getState().currentIndex),
	).toBe(1);
	await expect(page.locator("body > audio")).not.toHaveAttribute(
		"src",
		routingBackup,
	);
});

test("切换备用源等待元数据时，拖动目标在新音源上生效", async ({ page }) => {
	await mockMusicRouting(page);
	await page.route(routingPrimary, fulfillSeekableWav);
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(routingBackup, async (route) => {
		await gate;
		await fulfillSeekableWav(route);
	});
	await loadRoutingTrack(page, timingLyrics);
	await page.evaluate(() => window.__fireflyMusic?.seek(0.2));
	const audio = page.locator("body > audio");
	await expect(audio).toHaveJSProperty("currentTime", 3);
	const index = () =>
		page.evaluate(() => window.__fireflyMusic?.getState().currentLrcIndex);
	await expect.poll(index).toBe(0);
	const requested = page.waitForRequest(routingBackup);
	const response = page.waitForResponse(routingBackup);
	const switched = await page.evaluate(() =>
		window.__fireflyMusic?.switchSourceAndResume(),
	);
	try {
		await requested;
		expect(switched).toBe(true);
		await expect(audio).toHaveAttribute("src", routingBackup);
		await expect(audio).toHaveJSProperty("readyState", 0);
		await expect.poll(index).toBe(0);
		await dragProgress(page, 0.7);
	} finally {
		release();
	}
	expect((await response).status()).toBe(206);
	await expect
		.poll(() =>
			audio.evaluate((el: HTMLAudioElement) => Math.abs(el.currentTime - 10.5)),
		)
		.toBeLessThan(0.12);
	await expect(audio).toHaveJSProperty("paused", true);
	await expect.poll(index).toBe(1);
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
	await expect(page.locator('[data-amll-role="line"]')).toHaveText(["A", "B"]);
	expect(reads).toBe(2);
});

test("连续点击不同歌词行后，音频和逐字高亮继续前进", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const lyrics = "https://music.dcelysion.cn/seek-fixture.lrc";
	await page.route(lyrics, (route) =>
		route.fulfill({
			headers: { "access-control-allow-origin": "*" },
			body: [
				"[00:00.00]<00:00.00>Alpha <00:02.00>one",
				"[00:04.00]<00:04.00>Bravo <00:06.00>two",
				"[00:08.00]<00:08.00>Charlie <00:10.00>three",
			].join("\n"),
		}),
	);
	await page.goto("/music/");
	await page.waitForFunction(
		() => window.__fireflyMusic?.getState().initialized,
	);
	await page.evaluate((url) => {
		const manager = window.__fireflyMusic;
		if (!manager) throw new Error("missing manager");
		manager.getState().playlist[0].lrc = url;
		manager.loadTrack(0, false);
	}, lyrics);
	await page.locator('[data-am-tab="lyrics"]').click();
	const lines = page.locator('[data-amll-role="line"]');
	await expect(lines).toHaveText([/Alpha one/, /Bravo two/, /Charlie three/]);
	await page.locator("[data-vinyl-play]").click();
	const audio = page.locator("body > audio");
	await expect(audio).toHaveJSProperty("paused", false);
	await audio.evaluate((element) => {
		element.addEventListener("seeking", () => performance.mark("lyric-seek"));
	});
	const charlie = lines.filter({ hasText: "Charlie three" });
	await charlie.click();
	await expect
		.poll(() =>
			charlie.evaluate((line) =>
				line
					.getAnimations({ subtree: true })
					.some(
						({ effect, playState }) =>
							playState === "running" &&
							effect instanceof KeyframeEffect &&
							effect.getKeyframes().some((frame) => "maskPosition" in frame),
					),
			),
		)
		.toBe(true);
	const firstSeekTime = await audio.evaluate(
		(el: HTMLAudioElement) => el.currentTime,
	);
	expect(firstSeekTime).toBeGreaterThan(8);

	const bravo = lines.filter({ hasText: "Bravo two" });
	await bravo.click();
	const frames = await bravo.evaluate(async (line) => {
		const audio = document.querySelector<HTMLAudioElement>("body > audio");
		if (!audio) throw new Error("missing audio");
		const word = line.querySelector<HTMLElement>('[style*="mask-image"]');
		const highlight = word
			?.getAnimations()
			.find(
				({ effect }) =>
					effect instanceof KeyframeEffect &&
					effect.getKeyframes().some((frame) => "maskPosition" in frame),
			);
		if (!word || !highlight)
			throw new Error("missing rendered lyric highlight");
		const frames = [];
		const start = performance.now();
		while (performance.now() - start < 850) {
			await new Promise(requestAnimationFrame);
			if (typeof highlight.currentTime !== "number")
				throw new Error("missing lyric highlight playback time");
			const style = getComputedStyle(word);
			frames.push({
				audio: audio.currentTime,
				highlight: highlight.currentTime,
				mask: Number.parseFloat(style.maskPosition),
				masked: style.maskImage !== "none",
			});
		}
		return frames;
	});
	const seekTimes = await page.evaluate(() =>
		performance
			.getEntriesByName("lyric-seek")
			.map(({ startTime }) => startTime),
	);
	expect(seekTimes).toHaveLength(2);
	expect(seekTimes[1] - seekTimes[0]).toBeLessThan(500);
	const first = frames[0];
	const last = frames.at(-1);
	if (!first || !last) throw new Error("missing rendered lyric highlight");
	expect(frames.length).toBeGreaterThan(1);
	expect(first.audio).toBeGreaterThanOrEqual(4);
	expect(first.audio).toBeLessThan(4.5);
	expect(last.audio - first.audio).toBeGreaterThan(0.5);
	expect(last.audio).toBeLessThan(6);
	expect(last.highlight - first.highlight).toBeGreaterThan(350);
	expect(last.mask - first.mask).toBeGreaterThan(1);
	// Allow native audio clock corrections while catching a jump to stale time.
	for (const [index, frame] of frames.entries()) {
		const previous = frames[index - 1] ?? frame;
		expect(frame.masked).toBe(true);
		expect(frame.audio).toBeGreaterThanOrEqual(previous.audio);
		expect(frame.highlight).toBeGreaterThanOrEqual(previous.highlight - 150);
		expect(Math.abs(frame.highlight - (frame.audio - 4) * 1000)).toBeLessThan(
			200,
		);
	}
	await expect(audio).toHaveJSProperty("paused", false);
});

test("移动端歌单展开后按滚动位置加载封面", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/music/");
	const covers = page.locator("[data-vinyl-track-row] img");
	const firstCover = covers.first();
	const lastCover = covers.last();
	expect(await covers.count()).toBeGreaterThan(1);
	await expect(page.locator("[data-vinyl-track-row] img[src]")).toHaveCount(0);
	await page.locator('[data-am-tab="queue"]').click();
	await expect
		.poll(() =>
			firstCover.evaluate((img: HTMLImageElement) => img.naturalWidth),
		)
		.toBeGreaterThan(0);
	await expect(lastCover).toHaveAttribute("data-src", /.+/);
	await expect(lastCover).not.toHaveAttribute("src", /.+/);
	await lastCover.scrollIntoViewIfNeeded();
	await expect
		.poll(() => lastCover.evaluate((img: HTMLImageElement) => img.naturalWidth))
		.toBeGreaterThan(0);
});

test("@core 移动端封面预览失败使用原图，原图也失败时隐藏坏图", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const preview = "/images/external/music/fixture-missing-preview.webp";
	const original = "https://music.dcelysion.cn/fixture-cover.png";
	const missing = "https://music.dcelysion.cn/fixture-missing-cover.png";
	await page.route(`**${preview}`, (route) => route.fulfill({ status: 404 }));
	await page.route(missing, (route) => route.fulfill({ status: 404 }));
	await page.goto("/music/");
	await page.waitForFunction(
		() => window.__fireflyMusic?.getState().initialized,
	);
	await page.evaluate(
		([preview, original, missing]) => {
			const mgr = window.__fireflyMusic;
			if (!mgr) throw new Error("missing manager");
			const { playlist } = mgr.getState();
			Object.assign(playlist[1], { preview, pic: original });
			Object.assign(playlist[2], { preview, pic: missing });
			mgr.loadTrack(1, false);
		},
		[preview, original, missing],
	);
	const cover = page.locator("[data-vinyl-cover]");
	await expect(cover).toHaveAttribute("src", original);
	await expect
		.poll(() => cover.evaluate((el: HTMLImageElement) => el.naturalWidth))
		.toBeGreaterThan(0);
	await page.evaluate(() => window.__fireflyMusic?.loadTrack(2, false));
	await expect(cover).not.toHaveAttribute("src", /.+/);
	await expect(cover).toHaveClass(/opacity-0/);
	await page.evaluate(() => window.__fireflyMusic?.loadTrack(1, false));
	await expect(cover).toHaveAttribute("src", original);
	await expect
		.poll(() => cover.evaluate((el: HTMLImageElement) => el.naturalWidth))
		.toBeGreaterThan(0);
});

for (const path of ["/music/", "/"]) {
	test(`仅为当前曲目预热并复用同一音源 ${path}`, async ({ page }) => {
		await page.addInitScript(() => {
			Object.defineProperty(navigator, "connection", {
				value: { effectiveType: "4g" },
			});
			const descriptor = Object.getOwnPropertyDescriptor(
				HTMLMediaElement.prototype,
				"src",
			);
			if (!descriptor?.set) throw new Error("missing media setter");
			Object.defineProperty(HTMLMediaElement.prototype, "src", {
				...descriptor,
				set(value) {
					if (this instanceof HTMLAudioElement)
						Reflect.set(
							window,
							"audioAssignments",
							(Reflect.get(window, "audioAssignments") || 0) + 1,
						);
					descriptor.set?.call(this, value);
				},
			});
		});
		await page.goto(path);
		if (path === "/") await page.locator("#music-player-switch").click();
		const audio = page.locator("body > audio");
		await expect(audio).toHaveCount(1);
		await expect
			.poll(() => audio.evaluate((el: HTMLAudioElement) => el.buffered.length))
			.toBeGreaterThan(0);
		await expect(audio).toHaveJSProperty("paused", true);
		const url = await audio.getAttribute("src");
		await page.evaluate(() => window.__fireflyMusic?.warmUp());
		await page
			.locator(
				path === "/music/"
					? "[data-vinyl-play]"
					: "#music-nav-panel .music-play-btn",
			)
			.click();
		await expect
			.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
			.toBeGreaterThan(0);
		expect(await audio.getAttribute("src")).toBe(url);
		expect(
			await page.evaluate(() => Reflect.get(window, "audioAssignments")),
		).toBe(1);
	});
}

test("后台标签和弱网不预热，恢复可见后再评估网络", async ({ page }) => {
	await page.addInitScript(() => {
		let hidden = true;
		const network = { effectiveType: "4g" };
		Object.defineProperty(document, "visibilityState", {
			get: () => (hidden ? "hidden" : "visible"),
		});
		Object.defineProperty(document, "hidden", { get: () => hidden });
		Object.defineProperty(navigator, "connection", { value: network });
		Reflect.set(window, "setVisibility", (hiddenNow: boolean, type: string) => {
			network.effectiveType = type;
			hidden = hiddenNow;
			document.dispatchEvent(new Event("visibilitychange"));
		});
	});
	await page.goto("/music/");
	const audio = page.locator("body > audio");
	await page.evaluate(() => window.__fireflyMusic?.warmUp());
	expect(await audio.getAttribute("src")).toBeNull();
	await page.evaluate(() => {
		Reflect.get(window, "setVisibility")(false, "3g");
		window.__fireflyMusic?.warmUp();
	});
	expect(await audio.getAttribute("src")).toBeNull();
	await page.evaluate(() => {
		Reflect.get(window, "setVisibility")(true, "4g");
		Reflect.get(window, "setVisibility")(false, "4g");
	});
	await expect(audio).toHaveAttribute("src", /.+/);
	await expect(audio).toHaveJSProperty("paused", true);
});

test("预热双源失败不跳歌，首次播放重新走首选线路", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", {
			value: { effectiveType: "4g" },
		});
		sessionStorage.setItem(
			"dcelysion.media.route.v1",
			JSON.stringify({ version: 1, phase: "ready", preferred: "r2" }),
		);
	});
	const requests: string[] = [];
	await page.route(/\.(?:mp3|flac|m4a|wav|ogg)(?:$|\?)/i, (route) => {
		requests.push(new URL(route.request().url()).hostname);
		return requests.length <= 2
			? route.fulfill({ status: 503, body: "" })
			: fulfillSeekableWav(route);
	});
	await page.goto("/music/");
	await expect
		.poll(() => requests)
		.toEqual(["music.dcelysion.cn", "media-tx.dcelysion.cn"]);
	await page.waitForFunction(
		() => document.querySelector<HTMLAudioElement>("body > audio")?.error,
	);
	const state = () =>
		page.evaluate(() => {
			const state = window.__fireflyMusic?.getState();
			return { index: state?.currentIndex, error: state?.error };
		});
	expect(await state()).toEqual({ index: 0, error: null });
	await page.locator("[data-vinyl-play]").click();
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	await expect
		.poll(() =>
			page
				.locator("body > audio")
				.evaluate((el: HTMLAudioElement) => el.currentTime),
		)
		.toBeGreaterThan(0);
	expect(requests[2]).toBe("music.dcelysion.cn");
	expect(await state()).toEqual({ index: 0, error: null });
});

test("预热后手选国内 CDN，首播和切歌直接使用已登记的国内来源", async ({
	page,
}) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", {
			value: { effectiveType: "4g" },
		});
		sessionStorage.setItem(
			"dcelysion.media.route.v1",
			JSON.stringify({
				version: 1,
				phase: "ready",
				preferred: "r2",
			}),
		);
	});
	await page.route(distributionPattern, (route) => route.abort());
	let permitCount = 0;
	await page.route(routingCapacity, (route) => {
		permitCount++;
		return route.abort();
	});
	await page.goto("/music/");
	const audio = page.locator("body > audio");
	// Wait for idle warm-up to pre-populate the first track on R2.
	await expect(audio).toHaveAttribute(
		"src",
		/^https:\/\/music\.dcelysion\.cn\//,
	);
	await expect(audio).toHaveJSProperty("paused", true);

	// Select domestic route before playing: warm-up src is cleared and first play uses domestic route.
	await page.locator("[data-vinyl-visuals-btn]").click();
	await page.locator('[data-vinyl-route-choice="tencent"]').click();
	await expect(
		page.locator('[data-vinyl-route-choice="tencent"]'),
	).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("[data-vinyl-route-status]")).toBeHidden();
	await page.locator("[data-vinyl-play]").click();
	await expect(audio).toHaveAttribute(
		"src",
		/^https:\/\/media-tx\.dcelysion\.cn\//,
	);
	await expect(page.locator("[data-vinyl-route-active]")).toHaveText(
		"国内线路",
	);
	await expect(audio).toHaveJSProperty("paused", false);
	await expect(page.locator("[data-vinyl-route-status]")).toBeHidden();
	const firstSource = await audio.getAttribute("src");
	await page.locator("[data-vinyl-next]").click();
	await expect(audio).not.toHaveAttribute("src", firstSource ?? "");
	await expect(audio).toHaveAttribute(
		"src",
		/^https:\/\/media-tx\.dcelysion\.cn\//,
	);
	await expect(audio).toHaveJSProperty("paused", false);
	await expect(page.locator("[data-vinyl-route-status]")).toBeHidden();
	expect(permitCount).toBe(0);
});

test("拖动后按实际首词高亮，缓冲和无事件卡顿均可在同一句内恢复", async ({
	page,
}) => {
	const lyrics = "https://music.dcelysion.cn/fixture-timing.lrc";
	await page.route(lyrics, (route) =>
		route.fulfill({
			headers: { "access-control-allow-origin": "*" },
			body: timingLyrics,
		}),
	);
	await page.goto("/music/");
	await page.waitForFunction(
		() => window.__fireflyMusic?.getState().initialized,
	);
	await page.evaluate((url) => {
		const manager = window.__fireflyMusic!;
		manager.getState().playlist[0].lrc = url;
		manager.loadTrack(0, false);
	}, lyrics);
	await page.locator('[data-am-tab="lyrics"]').click();
	await page.locator("[data-vinyl-play]").click();
	const audio = page.locator("body > audio");
	const index = () =>
		page.evaluate(() => window.__fireflyMusic?.getState().currentLrcIndex);
	await expect(audio).toHaveJSProperty("paused", false);
	expect(await index()).toBe(-1);
	await dragProgress(page, 0.2);
	await expect.poll(index).toBe(0);
	const line = page
		.locator('[data-amll-role="line"]')
		.filter({ hasText: "Alpha one" });
	const highlightState = () =>
		line.evaluate((row) => {
			const highlight = row
				.querySelector('[style*="mask-image"]')
				?.getAnimations()
				.find(
					({ effect }) =>
						effect instanceof KeyframeEffect &&
						effect.getKeyframes().some((frame) => "maskPosition" in frame),
				);
			return {
				time:
					typeof highlight?.currentTime === "number"
						? highlight.currentTime
						: -1,
				playState: highlight?.playState,
			};
		});
	const animationTime = async () => (await highlightState()).time;
	await expect.poll(animationTime).toBeGreaterThan(0);
	await audio.dispatchEvent("waiting");
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-buffering",
		"true",
	);
	const pausedMask = await animationTime();
	await audio.evaluate(async (element) => {
		const audio = element as HTMLAudioElement;
		const target = audio.currentTime + 0.36;
		while (audio.currentTime < target) await new Promise(requestAnimationFrame);
	});
	await audio.dispatchEvent("canplay");
	await expect.poll(animationTime).toBeGreaterThan(pausedMask + 250);
	// Simulate a media clock that stops advancing without a native waiting event.
	await audio.evaluate((el: HTMLAudioElement) => {
		const descriptor = Object.getOwnPropertyDescriptor(
			HTMLMediaElement.prototype,
			"currentTime",
		);
		const frozen = el.currentTime;
		Object.defineProperty(el, "currentTime", {
			configurable: true,
			get: () => frozen,
			set: descriptor?.set,
		});
	});
	try {
		await expect
			.poll(async () => (await highlightState()).playState)
			.toBe("paused");
		await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
			"data-buffering",
			"false",
		);
	} finally {
		await audio.evaluate((el) => Reflect.deleteProperty(el, "currentTime"));
	}
	await expect
		.poll(async () => (await highlightState()).playState)
		.toBe("running");
	await dragProgress(page, 8.5 / 15);
	await expect.poll(index).toBe(-1);
});
