import { expect, type Page, test } from "@playwright/test";

const fixture = `
	export function options() {}
	let queries = 0;
	window.fragmentReads = 0;
	export async function search(query) {
		if (query === "zz-failure" && ++queries === 1) throw Error("offline");
		const length = query === "zz-zero" ? 0 : 17;
		return { results: Array.from({ length }, (_, i) => ({
			async data() {
				window.fragmentReads++;
				return { url: "/search/?q=" + i, excerpt: "", meta: { title: query + "-" + i } };
			}
		})) };
	}
`;

// Never contact a real media host or request local music, even if the
// configured source changes. Serve only the synthetic search module.
async function mockSearch(page: Page, failFirst = false) {
	const requests: string[] = [];
	await page.route("**/*", (route) => {
		const req = route.request();
		const url = new URL(req.url());
		if (
			!["127.0.0.1", "localhost"].includes(url.hostname) ||
			req.resourceType() === "media" ||
			/\/assets\/music\/|\.(?:lrc|flac|mp3|ogg|wav|m4a)$/i.test(url.pathname)
		)
			return route.abort();
		if (!url.pathname.endsWith("/pagefind/pagefind.js"))
			return route.continue();
		requests.push(req.method());
		if (failFirst && requests.length === 1)
			return route.fulfill({ status: 503 });
		return route.fulfill({ contentType: "text/javascript", body: fixture });
	});
	return requests;
}

test("命令面板加载失败时保留快捷操作，原词重试后仅请求五条详情", async ({
	page,
}) => {
	const requests = await mockSearch(page, true);
	await page.goto("/");
	await page.waitForFunction(() => Boolean(Reflect.get(window, "swup")));
	await page.keyboard.press("Control+k");
	const dialog = page.locator(".cp-dialog");
	const input = dialog.getByRole("combobox");
	await expect(input).toBeFocused();
	await input.fill("theme");
	await expect(dialog.getByRole("status")).toContainText("搜索暂时不可用");
	await expect(dialog.getByRole("option").first()).toBeVisible();
	expect(requests).toEqual(["GET"]);
	await dialog.getByRole("button", { name: "重试" }).click();
	await expect(input).toBeFocused();
	await expect(dialog.locator(".cp-item-arrow")).toHaveCount(6);
	await expect(dialog.locator(".cp-item-title").nth(5)).toContainText("12");
	expect(await page.evaluate(() => Reflect.get(window, "fragmentReads"))).toBe(
		5,
	);
	expect(requests).toEqual(["GET", "GET"]);
	await input.press("ArrowDown");
	await expect(input).toHaveAttribute("aria-activedescendant", "cp-item-1");
	await input.fill("zz-zero");
	await expect(dialog.locator(".cp-item-arrow")).toHaveCount(0);
	await expect(dialog.locator(".cp-status")).toContainText("没有匹配");
	await input.press("Escape");
	await expect(dialog).toHaveCount(0);
});

for (const mobile of [false, true]) {
	test(`导航搜索在查询异常后可通过键盘重试（${mobile ? "手机" : "桌面"}）`, async ({
		page,
	}) => {
		const requests = await mockSearch(page);
		await page.setViewportSize({ width: mobile ? 390 : 1680, height: 900 });
		await page.goto("/");
		if (mobile) await page.locator("#search-switch").click();
		const input = page.locator(
			mobile ? "#search-bar-inside input" : "#search-input-desktop",
		);
		if (mobile) await expect(input).toBeFocused();
		const panel = page.locator("#search-panel");
		await input.fill("zz-failure");
		await expect(panel.getByRole("status")).toContainText("搜索暂时不可用");
		await input.press("Enter");
		const links = panel.locator("[data-search-nav-item]");
		await expect(links).toHaveCount(6);
		await expect(links.last()).toContainText("12");
		expect(
			await page.evaluate(() => Reflect.get(window, "fragmentReads")),
		).toBe(17);
		expect(requests).toEqual(["GET"]);
		await input.press("ArrowDown");
		await expect(links.first()).toHaveClass(/search-result-active/);
		await input.fill("zz-zero");
		await expect(panel.getByRole("status")).toContainText("找不到相关结果");
		await input.fill(" ");
		if (mobile) {
			await expect(panel.getByRole("status")).toContainText("请输入搜索关键词");
			await input.press("Escape");
		}
		await expect(panel).toHaveAttribute("aria-hidden", "true");
	});
}

test("搜索页从网址恢复关键词，脚本失败可重试并展示完整结果", async ({
	page,
}) => {
	const requests = await mockSearch(page, true);
	await page.goto("/search/?q=zz-many");
	const main = page.locator("main");
	await expect(
		main.getByText("搜索暂时不可用。", { exact: false }),
	).toBeVisible();
	await main.getByRole("button", { name: "重试" }).click();
	await expect(main.locator("h5", { hasText: "zz-many-" })).toHaveCount(17);
	await expect
		.poll(() => page.evaluate(() => Reflect.get(window, "fragmentReads")))
		.toBe(17);
	expect(requests).toEqual(["GET", "GET"]);
	await expect(page).toHaveURL(/\?q=zz-many$/);
});

test("Swup 后退时恢复最后一次搜索词", async ({ page }) => {
	await mockSearch(page);
	await page.goto("/search/?q=first");
	await page.waitForFunction(() => window.history.state?.source === "swup");
	const main = page.locator("main");
	const input = main.getByRole("textbox");
	await input.fill("second");
	await expect(main.locator("h5", { hasText: "second-" })).toHaveCount(17);
	await expect(page).toHaveURL(/\?q=second$/);
	expect(await page.evaluate(() => window.history.state.url)).toBe(
		"/search/?q=second",
	);

	await page.evaluate(() => {
		Reflect.get(window, "swup").navigate("/about/");
	});
	await expect(page).toHaveURL(/\/about\/$/);
	await expect(main.getByRole("textbox")).toHaveCount(0);
	await page.goBack();
	await expect(page).toHaveURL(/\/search\/\?q=second$/);
	await expect(input).toHaveValue("second");
	await expect(main.locator("h5", { hasText: "second-" })).toHaveCount(17);
});
