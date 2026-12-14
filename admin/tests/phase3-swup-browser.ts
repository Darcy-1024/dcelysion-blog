// Scripted checks complement the direct loopback admin preview.
// Every browser request is intercepted before loading a synthetic HTTPS origin.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { safeFile } from "../server/executor.js";

const host = "https://blog.phase-three.invalid";
const loopback = "http://127.0.0.1";
const tracker = "/__fixture/tracker.js";
const article = "/posts/qa-public/";
const friends = "/friends/";
const root = resolve(process.argv[2] || "");
const chrome = process.env.PHASE3_BROWSER_EXECUTABLE;
assert.ok(process.argv[2], "Provide the built isolated dist folder");

type Capture = { name: string; url: string; data: Record<string, unknown> };
type QaWindow = Window & {
	qaCapture: Capture[];
	qaDocument: string;
	swup?: { navigate: (path: string) => Promise<void> };
};
const types = new Map([
	[".html", "text/html; charset=utf-8"],
	[".xml", "application/xml; charset=utf-8"],
	[".js", "application/javascript"],
	[".css", "text/css"],
	[".json", "application/json"],
	[".jpg", "image/jpeg"],
	[".png", "image/png"],
	[".webp", "image/webp"],
	[".avif", "image/avif"],
	[".woff2", "font/woff2"],
	[".svg", "image/svg+xml"],
]);
const trackerStub =
	"window.umami = { track: (format) => { window.qaCapture.push(format({url:location.href,referrer:document.referrer})); return Promise.resolve(); } };";
const browser = await chromium.launch({
	executablePath: chrome,
	args: ["--disable-background-networking", "--disable-quic"],
});
try {
	const context = await browser.newContext({
		serviceWorkers: "block",
		viewport: { width: 1440, height: 1000 },
		reducedMotion: "reduce",
	});
	let trackerLoads = 0;
	let blocked = 0;
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== host && url.origin !== loopback) {
			blocked++;
			return route.abort();
		}
		if (url.pathname === tracker) {
			trackerLoads++;
			return route.fulfill({
				contentType: "application/javascript",
				body: trackerStub,
			});
		}
		try {
			const file = await safeFile(
				root,
				url.pathname.slice(1) +
					(url.pathname.endsWith("/") ? "index.html" : ""),
			);
			const mime = types.get(extname(file)) ?? "application/octet-stream";
			const bytes = await readFile(file);
			const body =
				extname(file) === ".html"
					? bytes
							.toString()
							.replace(/<meta\b[^>]*\bname="dc-umami"[^>]*>/u, (original) =>
								original
									.replace(
										/content="[^"]*"/u,
										'content="phase-three-synthetic-id"',
									)
									.replace(
										/data-domains="[^"]*"/u,
										'data-domains="blog.phase-three.invalid"',
									)
									.replace(
										/data-script-url="[^"]*"/u,
										'data-script-url="' + host + tracker + '"',
									),
							)
					: bytes;
			return route.fulfill({ contentType: mime, body });
		} catch {
			return route.fulfill({
				status: 404,
				body: "Isolated fixture file unavailable",
			});
		}
	});
	await context.addInitScript(() => {
		const qa = window as unknown as QaWindow;
		qa.qaCapture = [];
		qa.qaDocument = String(Math.random());
		// Keep the page open when interacting with a friend anchor using a trusted click.
		document.addEventListener("click", (event) => {
			if (
				event.target instanceof Element &&
				event.target.closest("a[data-dc-friend]")
			)
				event.preventDefault();
		});
	});
	const page = await context.newPage();
	await page.goto(loopback + friends, { waitUntil: "networkidle" });
	assert.equal(await page.locator("#dc-umami-tracker").count(), 0);
	assert.equal(trackerLoads, 0);
	await page.goto(host + friends, { waitUntil: "domcontentloaded" });
	await page.waitForFunction(
		() =>
			!!(window as unknown as QaWindow).swup &&
			!!document.getElementById("dc-umami-tracker"),
	);
	const originalDocument = await page.evaluate(
		() => (window as unknown as QaWindow).qaDocument,
	);
	const counts = () =>
		page.evaluate(() => (window as unknown as QaWindow).qaCapture);
	const friendClick = async () => {
		await page
			.locator("a[data-dc-friend]")
			.filter({ visible: true })
			.first()
			.click();
	};
	const navigate = async (path: string) => {
		await page.evaluate(
			(next) => void (window as unknown as QaWindow).swup?.navigate(next),
			path,
		);
		await page.waitForURL(host + path);
	};
	await page.waitForFunction(() => "umami" in window);
	await friendClick();

	for (let i = 0; i < 2; i++) {
		await navigate(article);
		await page
			.locator("#swup-container [data-dc-read-end]")
			.scrollIntoViewIfNeeded();
		await page.mouse.wheel(0, 1);
		await navigate(friends);
		await page
			.locator("a[data-dc-friend]")
			.filter({ visible: true })
			.first()
			.waitFor();
		await friendClick();
	}
	const events = await counts();
	assert.equal(
		await page.evaluate(() => (window as unknown as QaWindow).qaDocument),
		originalDocument,
	);
	assert.equal(trackerLoads, 1);
	assert.equal(
		events.filter(({ name }) => name === "dc-friend").length,
		3,
		JSON.stringify(events),
	);
	assert.equal(
		events.filter(({ name }) => name === "dc-read").length,
		2,
		JSON.stringify(events),
	);
	assert.equal(
		events.filter(({ url, name }) => url === article && name === "dc-read")
			.length,
		2,
		JSON.stringify(events),
	);
	console.log(
		JSON.stringify(
			{
				loopbackTracker: false,
				sameSwupDocument: true,
				trackerLoads,
				blocked,
				events,
			},
			null,
			2,
		),
	);
} finally {
	await browser.close();
}
