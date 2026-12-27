import { expect, type Page, test } from "@playwright/test";

const LONG_POST = "/posts/when-knowledge-stops-compressing-for-us/";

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

const SILENT_WAV = createSilentWav(15);
const PIXEL_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

async function mockMusicMedia(page: Page): Promise<void> {
	await page.route(
		/^https:\/\/(?:music|media-tx)\.dcelysion\.cn\//,
		async (route) => {
			const url = route.request().url();
			if (/\.(?:flac|mp3|ogg|wav|m4a)(?:$|\?)/i.test(url)) {
				await route.fulfill({
					status: 200,
					headers: {
						"content-type": "audio/wav",
						"accept-ranges": "bytes",
					},
					body: SILENT_WAV,
				});
				return;
			}
			await route.fulfill({
				status: 200,
				contentType: "image/png",
				body: PIXEL_PNG,
			});
		},
	);
}

async function waitForSwup(page: Page): Promise<void> {
	await page.waitForFunction(() => Boolean(Reflect.get(window, "swup")));
}

async function swupNavigate(page: Page, href: string): Promise<void> {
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
	await page.locator("#__e2e-swup-link").click();
}

test.beforeEach(async ({ page }) => {
	await mockMusicMedia(page);
	// 离线验证文章页，避免访问真实评论和浏览量接口。
	await page.route("**/@waline/emojis@*/**/info.json", (route) =>
		route.fulfill({ json: { name: "test", items: [] } }),
	);
	await page.route(/\/api\/comment(?:\?|$)/, (route) =>
		route.fulfill({
			json: { errno: 0, data: { count: 0, totalPages: 0, data: [] } },
		}),
	);
	await page.route(/\/api\/article(?:\?|$)/, (route) =>
		route.fulfill({ json: { errno: 0, data: [{ time: 0 }] } }),
	);
	await page.route(/\/api\/content-like(?:\?|$)/, (route) =>
		route.fulfill({
			json: {
				errno: 0,
				data: {
					count: 0,
					liked: false,
					users: [],
					hasMore: false,
					nextOffset: null,
				},
			},
		}),
	);
});

test("Swup 跨页导航保持运行时上下文并更新标题与内容", async ({ page }) => {
	const pageErrors: string[] = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));

	await page.goto("/");
	await waitForSwup(page);
	const homeTitle = await page.title();
	await page.evaluate(() => {
		Reflect.set(window, "__e2eSwupMarker", "alive");
	});

	const firstPostLink = page.locator('main a[href^="/posts/"]').first();
	await expect(firstPostLink).toBeVisible();
	const postHref = await firstPostLink.getAttribute("href");
	expect(postHref).toBeTruthy();

	await firstPostLink.click();
	await expect(page).toHaveURL(/\/posts\/.+/);
	await expect(
		page.locator('#post-container [data-pagefind-meta="title"]'),
	).toBeVisible();
	await expect(page.locator("#post-container .post-actions")).toBeVisible();
	await expect(page).not.toHaveTitle(homeTitle);
	expect(
		await page.evaluate(() => Reflect.get(window, "__e2eSwupMarker")),
	).toBe("alive");

	await swupNavigate(page, "/dynamic/");
	await expect(page).toHaveURL(/\/dynamic\/$/);
	await expect(page.locator("#dynamic-page-title")).toBeVisible();
	expect(
		await page.evaluate(() => Reflect.get(window, "__e2eSwupMarker")),
	).toBe("alive");

	expect(pageErrors).toEqual([]);
});

test("音乐播放器在 Swup 跨页导航前后保活同一实例与播放状态", async ({
	page,
}) => {
	await page.goto("/");
	await waitForSwup(page);

	await page.waitForFunction(() => {
		const music = Reflect.get(window, "__fireflyMusic") as
			| { getState?: () => { initialized?: boolean; playlist?: unknown[] } }
			| undefined;
		const state = music?.getState?.();
		return Boolean(state?.initialized && (state.playlist?.length ?? 0) > 1);
	});

	const before = await page.evaluate(() => {
		const music = Reflect.get(window, "__fireflyMusic") as {
			getState: () => {
				currentIndex: number;
				playlist: Array<{ name: string }>;
				track: { name: string } | null;
			};
			loadTrack: (index: number, autoPlay: boolean) => void;
			setVolume: (v: number) => void;
		};
		const audio = document.querySelector("body > audio");
		Reflect.set(window, "__e2eMusicRef", music);
		Reflect.set(window, "__e2eAudioRef", audio);
		music.setVolume(0);
		const initialState = music.getState();
		const targetIndex =
			(initialState.currentIndex + 1) % initialState.playlist.length;
		music.loadTrack(targetIndex, false);
		const nextState = music.getState();
		return {
			initialIndex: initialState.currentIndex,
			nextIndex: nextState.currentIndex,
			nextTrackName: nextState.track?.name ?? "",
			hasAudio: Boolean(audio),
		};
	});

	expect(before.hasAudio).toBe(true);
	expect(before.nextIndex).not.toBe(before.initialIndex);
	expect(before.nextTrackName).not.toBe("");

	// 通过真实点击触发浏览器媒体播放权限
	await page.locator("#music-player-switch").click();
	const playBtn = page.locator("#music-nav-panel .music-play-btn");
	await expect(playBtn).toBeVisible();
	await playBtn.click();

	await expect
		.poll(() =>
			page.evaluate(() => {
				const music = Reflect.get(window, "__fireflyMusic") as {
					getState: () => { isPlaying: boolean };
				};
				return music.getState().isPlaying;
			}),
		)
		.toBe(true);

	await swupNavigate(page, "/about/");
	await expect(page).toHaveURL(/\/about\/$/);

	const after = await page.evaluate(() => {
		const music = Reflect.get(window, "__fireflyMusic") as {
			getState: () => {
				currentIndex: number;
				isPlaying: boolean;
				track: { name: string } | null;
			};
		};
		const state = music.getState();
		return {
			sameManager: music === Reflect.get(window, "__e2eMusicRef"),
			sameAudioNode:
				document.querySelector("body > audio") ===
				Reflect.get(window, "__e2eAudioRef"),
			currentIndex: state.currentIndex,
			trackName: state.track?.name ?? "",
			isPlaying: state.isPlaying,
		};
	});

	expect(after.sameManager).toBe(true);
	expect(after.sameAudioNode).toBe(true);
	expect(after.currentIndex).toBe(before.nextIndex);
	expect(after.trackName).toBe(before.nextTrackName);
	expect(after.isPlaying).toBe(true);
});

test("沉浸阅读支持进入、目录展开、跨页状态同步与 Esc 退出", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(LONG_POST);
	await waitForSwup(page);
	await page.evaluate(() => {
		window.localStorage.removeItem("immersiveReadingEnabled");
	});
	await page.reload();
	await waitForSwup(page);

	const immersiveBtn = page.locator("#immersive-reading-btn");
	await expect(immersiveBtn).toBeVisible();
	await expect(immersiveBtn).not.toHaveClass(/\bhide\b/);

	await immersiveBtn.click();
	await expect(page.locator("body")).toHaveClass(/\bimmersive-reading\b/);
	expect(
		await page.evaluate(() =>
			window.localStorage.getItem("immersiveReadingEnabled"),
		),
	).toBe("true");

	const tocLinks = page.locator("#immersive-toc-content a");
	if ((await tocLinks.count()) > 0) {
		await expect(page.locator("#immersive-toc")).toHaveClass(/\bopen\b/);
		await expect(page.locator("body")).toHaveClass(/\bimmersive-toc-open\b/);
	}

	// Swup 切到非文章页：自动退出沉浸态并隐藏入口
	await swupNavigate(page, "/about/");
	await expect(page).toHaveURL(/\/about\/$/);
	await expect(page.locator("body")).not.toHaveClass(/\bimmersive-reading\b/);
	await expect(immersiveBtn).toHaveClass(/\bhide\b/);

	// Swup 切回文章页：按已保存偏好恢复沉浸阅读
	await swupNavigate(page, LONG_POST);
	await expect(page).toHaveURL(new RegExp(`${LONG_POST}$`));
	await expect(page.locator("body")).toHaveClass(/\bimmersive-reading\b/);

	// Esc 退出并更新持久化偏好
	await page.keyboard.press("Escape");
	await expect(page.locator("body")).not.toHaveClass(/\bimmersive-reading\b/);
	expect(
		await page.evaluate(() =>
			window.localStorage.getItem("immersiveReadingEnabled"),
		),
	).toBe("false");
});

test("滚动轨道在长文章页更新进度、响应键盘导航与章节标记跳转", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(LONG_POST);
	await waitForSwup(page);

	const rail = page.locator("#scroll-rail");
	const track = page.locator("#scroll-track");
	await expect(page.locator("html")).toHaveClass(/\bscroll-rail-active\b/);
	await expect(rail).toHaveClass(/\bis-scrollable\b/);
	await expect(track).toHaveAttribute("role", "scrollbar");
	await expect(track).toHaveAttribute("aria-valuenow", "0");

	const markers = page.locator("#scroll-markers .scroll-marker");
	expect(await markers.count()).toBeGreaterThan(0);

	// 键盘 End 滚到底部
	await track.focus();
	await page.keyboard.press("End");
	await expect
		.poll(async () => Number(await track.getAttribute("aria-valuenow")))
		.toBeGreaterThan(80);

	// 键盘 Home 回到顶部
	await page.keyboard.press("Home");
	await expect
		.poll(async () => Number(await track.getAttribute("aria-valuenow")))
		.toBe(0);

	// 点击最后一个章节标记跳转
	await markers.last().click();
	await expect
		.poll(() => page.evaluate(() => window.scrollY))
		.toBeGreaterThan(100);
});

test("全局命令面板支持 Ctrl+K、/ 唤起、Pagefind 实时搜索与 Swup 跳转", async ({
	page,
}) => {
	await page.goto("/");
	await waitForSwup(page);
	await page.evaluate(() => {
		Reflect.set(window, "__e2ePaletteMarker", "alive");
	});

	const dialog = page.locator('.cp-dialog[role="dialog"]');
	const input = page.locator(".cp-input");

	// Ctrl+K 打开与 Esc 关闭
	await page.keyboard.press("Control+k");
	await expect(dialog).toBeVisible();
	await expect(input).toBeFocused();
	await expect(
		dialog.locator("[data-palette-item]", { hasText: /沉浸|Immersive/i }),
	).toHaveCount(0);

	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);

	// 非编辑态按 / 打开且不写入前导 /
	await page.keyboard.press("/");
	await expect(dialog).toBeVisible();
	await expect(input).toBeFocused();
	await expect(input).toHaveValue("");

	// 输入框聚焦时（超过 250ms 防误触窗口或包含其他字符）可正常键入 /
	await page.keyboard.type("a/");
	await expect(input).toHaveValue("a/");

	// Pagefind 实时搜索并回车跳转到文章页
	// “博客”也会匹配项目，使用文章标题验证阅读快捷项。
	await input.fill("当知识不再");
	const searchArrows = dialog.locator(".cp-item-arrow");
	await expect(searchArrows.first()).toBeVisible({ timeout: 15000 });
	expect(await searchArrows.count()).toBeGreaterThan(0);

	// 键盘上下移动选中项再回车跳转首条搜索结果
	const items = dialog.locator("[data-palette-item]");
	await expect(items.first()).toHaveAttribute("aria-selected", "true");
	if ((await items.count()) > 1) {
		await page.keyboard.press("ArrowDown");
		await expect(items.nth(1)).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("ArrowUp");
		await expect(items.first()).toHaveAttribute("aria-selected", "true");
	}
	await page.keyboard.press("Enter");

	await expect(dialog).toHaveCount(0);
	await expect(page).toHaveURL(/\/posts\/.+/);
	await expect(
		page.locator('#post-container [data-pagefind-meta="title"]'),
	).toBeVisible();
	expect(
		await page.evaluate(() => Reflect.get(window, "__e2ePaletteMarker")),
	).toBe("alive");

	// 等待 Swup 完整切页后再次 Ctrl+K：保活无重复弹窗，且显示沉浸阅读快捷项
	await page.waitForFunction(
		() => !document.documentElement.classList.contains("is-changing"),
	);
	await page.keyboard.press("Control+k");
	await expect(dialog).toHaveCount(1);
	await expect(
		dialog.locator("[data-palette-item]", { hasText: /沉浸|Immersive/i }),
	).toHaveCount(1);
});

test("动态页支持关键词搜索、年份下拉、话题筛选与一键重置", async ({ page }) => {
	await page.goto("/dynamic/");
	await waitForSwup(page);

	const countEl = page.locator("[data-dynamic-page-count]");
	const searchInput = page.locator("[data-dynamic-search]");
	const yearSelect = page.locator("[data-year-select]");
	const resetBtn = page.locator("[data-dynamic-filter-reset]");

	const readFilteredCount = async (): Promise<number> => {
		const raw = (await countEl.textContent())?.trim() ?? "";
		const head = raw.split("/")[0]?.trim() ?? "";
		return Number(head);
	};

	const initialCount = await readFilteredCount();
	expect(initialCount).toBeGreaterThan(0);

	// 1. 关键词搜索命中子集（筛选态格式为 "N / Total"）
	await searchInput.fill("AI");
	await expect(resetBtn).toBeVisible();
	await expect
		.poll(async () => (await countEl.textContent())?.trim() ?? "")
		.toMatch(/^\d+\s*\/\s*\d+$/);
	const aiCount = await readFilteredCount();
	expect(aiCount).toBeGreaterThan(0);
	expect(aiCount).toBeLessThan(initialCount);

	// 2. 无匹配关键词时计数归零
	await searchInput.fill("__e2e_no_dynamic_match_999__");
	await expect.poll(readFilteredCount).toBe(0);

	// 3. 重置恢复全量
	await resetBtn.click();
	await expect(searchInput).toHaveValue("");
	await expect
		.poll(async () => (await countEl.textContent())?.trim() ?? "")
		.toBe(String(initialCount));

	// 4. 年份筛选
	const yearValues = await yearSelect
		.locator("option")
		.evaluateAll((options) =>
			options
				.map((opt) => (opt as HTMLOptionElement).value)
				.filter((val) => val !== "all"),
		);
	expect(yearValues.length).toBeGreaterThan(0);
	await yearSelect.selectOption(yearValues[0]);
	await expect(resetBtn).toBeVisible();
	await expect.poll(readFilteredCount).toBeGreaterThan(0);
	await resetBtn.click();
	await expect
		.poll(async () => (await countEl.textContent())?.trim() ?? "")
		.toBe(String(initialCount));

	// 5. 话题芯片筛选（当存在话题时验证）
	const topicChips = page.locator(
		'[data-dynamic-topics] [data-dynamic-topic]:not([data-dynamic-topic=""])',
	);
	if ((await topicChips.count()) > 0) {
		const firstChip = topicChips.first();
		await firstChip.click();
		await expect(firstChip).toHaveAttribute("aria-pressed", "true");
		await expect(resetBtn).toBeVisible();
		await expect.poll(readFilteredCount).toBeGreaterThan(0);
		await resetBtn.click();
		await expect(
			page.locator('[data-dynamic-topics] [data-dynamic-topic=""]'),
		).toHaveAttribute("aria-pressed", "true");
		await expect
			.poll(async () => (await countEl.textContent())?.trim() ?? "")
			.toBe(String(initialCount));
	}
});

test("项目卡片适配窄屏，平板优先展示两列作品", async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await page.goto("/projects/");
	const cards = page.locator(".project-card");
	await expect(cards.first()).toBeVisible();
	expect(
		await cards.evaluateAll((items) =>
			items.every((item) => {
				const rect = item.getBoundingClientRect();
				return rect.left >= 0 && rect.right <= window.innerWidth;
			}),
		),
	).toBe(true);
	await page.setViewportSize({ width: 768, height: 1024 });
	await expect
		.poll(() =>
			cards.evaluateAll(
				(items) =>
					items[0].getBoundingClientRect().top ===
					items[1].getBoundingClientRect().top,
			),
		)
		.toBe(true);
});

test("歌单主控与移动迷你条互斥，跨页后恢复", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/music/");
	await waitForSwup(page);
	const play = page.locator("[data-vinyl-play]");
	const mini = page.locator("#mobile-music-bar");
	await play.click();
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	await expect(mini).toHaveAttribute("aria-hidden", "true");
	await page.locator('[data-am-tab="queue"]').click();
	const last = page.locator("[data-vinyl-track-row]").last();
	await last.scrollIntoViewIfNeeded();
	await expect(last).toBeInViewport({ ratio: 1 });
	await expect(play).toBeInViewport();
	expect(
		await last.evaluate((el) => el.getBoundingClientRect().bottom),
	).toBeLessThan(await play.evaluate((el) => el.getBoundingClientRect().top));
	await expect(mini).toHaveAttribute("aria-hidden", "true");
	await swupNavigate(page, "/projects/");
	await expect(page.locator(".project-card").first()).toBeVisible();
	await expect(mini).toHaveAttribute("aria-hidden", "false");
	await swupNavigate(page, "/music/");
	await expect(play).toBeInViewport();
	await expect(mini).toHaveAttribute("aria-hidden", "true");
});

async function updateLyrics(page: Page, lines: string[]) {
	await page.evaluate((texts) => {
		window.dispatchEvent(
			new CustomEvent("fm:lyrics", {
				detail: { lyrics: texts.map((text, time) => ({ time, text })) },
			}),
		);
	}, lines);
}

test("歌词入口常驻，纯音乐和无歌词时保留面板", async ({ page }) => {
	await page.goto("/music/");
	await waitForSwup(page);
	const lyrics = page.locator('[data-am-tab="lyrics"]');
	const message = page.locator("[data-am-lyrics-message]");
	await lyrics.click();
	await expect(message).toHaveText("纯音乐，请欣赏");
	await expect(message).toBeVisible();
	await expect(page.locator(".am-queue-list")).toBeHidden();
	await updateLyrics(page, ["第一行", "第二行"]);
	await expect(message).toBeHidden();
	await expect(page.locator(".am-lyric-line")).toHaveCount(2);
	await updateLyrics(page, []);
	await expect(message).toHaveText("暂无歌词");
	await updateLyrics(page, ["纯音乐"]);
	await expect(message).toHaveText("纯音乐，请欣赏");
	await expect(lyrics).toHaveAttribute("aria-expanded", "true");
	await expect(page.locator(".am-lyric-line")).toHaveCount(0);
	await page.locator('[data-am-tab="queue"]').click();
	await expect(page.locator(".am-queue-list")).toBeVisible();
});

test("年度足迹按内容类型筛选，最长文章指向公开文章", async ({ page }) => {
	await page.goto("/footprint/");
	const panel = page.locator("[data-footprint-year-panel]:visible");
	await expect(panel).toHaveCount(1);
	const longest = panel.locator(".footprint-longest");
	const posts = panel.locator('[data-footprint-entry][data-kind="post"]');
	const dynamics = panel.locator('[data-footprint-entry][data-kind="dynamic"]');
	if (await longest.count()) {
		const href = await longest.getAttribute("href");
		expect(
			await posts.evaluateAll((rows) =>
				rows.map((entry) => entry.getAttribute("href")),
			),
		).toContain(href);
	}
	const postFilter = panel.locator('[data-footprint-kind-btn][data-kind="post"]');
	await postFilter.click();
	await expect(postFilter).toHaveAttribute("aria-pressed", "true");
	await expect(dynamics.filter({ visible: true })).toHaveCount(0);
	await expect(posts.filter({ visible: true })).toHaveCount(
		await posts.count(),
	);
	const allFilter = panel.locator('[data-footprint-kind-btn][data-kind="all"]');
	await allFilter.click();
	await expect(postFilter).toHaveAttribute("aria-pressed", "false");
	await expect(allFilter).toHaveAttribute("aria-pressed", "true");
	await expect(dynamics.filter({ visible: true })).toHaveCount(
		await dynamics.count(),
	);
});

test("我的歌单可以独立收起，Swup 返回后保留选择", async ({ page }) => {
	await page.goto("/music/");
	await waitForSwup(page);
	const side = page.locator("[data-am-side]");
	const queue = page.locator('[data-am-tab="queue"]');
	const lyrics = page.locator('[data-am-tab="lyrics"]');
	await expect(queue).toHaveAttribute("aria-expanded", "true");
	await page.locator("[data-vinyl-track-row]").nth(1).click();
	const deck = page.locator("[data-vinyl-deck]");
	await expect(deck).toHaveAttribute("data-playing", "true");
	await queue.click();
	await expect(side).toBeHidden();
	await expect(deck).toHaveAttribute("data-playing", "true");
	await expect(page.locator("[data-vinyl-track-row]").nth(1)).toHaveAttribute(
		"aria-current",
		"true",
	);
	await updateLyrics(page, ["第一行", "第二行"]);
	await lyrics.click();
	await expect(page.locator('[data-am-panel="lyrics"]')).toBeVisible();
	await expect(queue).toHaveAttribute("aria-expanded", "false");
	await page.keyboard.press("Escape");
	await expect(side).toBeHidden();
	await page.locator(".am-back-btn").click();
	await expect(deck).toHaveCount(0);
	await swupNavigate(page, "/music/");
	await expect(queue).toHaveAttribute("aria-expanded", "false");
	await queue.click();
	await expect(side).toBeVisible();
	await page.locator("[data-am-close]").click();
	await expect(queue).toBeFocused();
	await expect(side).toBeHidden();
});

test("手机歌单展开和切换歌词不移动播放键", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/music/");
	const queue = page.locator('[data-am-tab="queue"]');
	await expect(queue).toHaveAttribute("aria-expanded", "false");
	const play = page.locator("[data-vinyl-play]");
	await play.click();
	await expect(page.locator("[data-vinyl-deck]")).toHaveAttribute(
		"data-playing",
		"true",
	);
	await expect(page.locator("#mobile-music-bar")).toHaveAttribute(
		"aria-hidden",
		"true",
	);
	// Leave the play button before measuring so its hover scale is excluded.
	await page.mouse.move(0, 0);
	const centers = await page
		.locator("[data-vinyl-play], [data-vinyl-mode], [data-vinyl-volume-track]")
		.evaluateAll((controls) =>
			controls.map((control) => {
				const { x, width } = control.getBoundingClientRect();
				return x + width / 2;
			}),
		);
	expect(centers).toHaveLength(3);
	for (const center of centers) expect(center).toBeCloseTo(195, 0);
	const position = await play.boundingBox();
	await queue.click();
	await expect(page.locator('[data-am-panel="queue"]')).toBeVisible();
	await expect(play).toBeInViewport();
	expect(await play.boundingBox()).toEqual(position);
	const lyrics = page.locator('[data-am-tab="lyrics"]');
	await updateLyrics(page, ["第一行", "第二行"]);
	await lyrics.click();
	await expect(page.locator('[data-am-panel="lyrics"]')).toBeVisible();
	expect(await play.boundingBox()).toEqual(position);
	await lyrics.click();
	await expect(page.locator("[data-am-side]")).toBeHidden();
});
