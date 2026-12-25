import { defineConfig, devices } from "@playwright/test";

const port = 4337;
const baseURL = `http://127.0.0.1:${port}`;
const astro = "node node_modules/astro/bin/astro.mjs";

export default defineConfig({
	testDir: "tests/e2e",
	testMatch: "*.spec.ts",
	timeout: 45000,
	expect: { timeout: 10000 },
	workers: 1,
	retries: process.env.CI ? 1 : 0,
	use: {
		baseURL,
		trace: "retain-on-failure",
		...devices["Desktop Chrome"],
		...(process.env.CI ? {} : { channel: "chrome" }),
	},
	webServer: {
		command: `${astro} preview --outDir dist --host 127.0.0.1 --port ${port} --ignore-lock`,
		url: `${baseURL}/`,
		reuseExistingServer: !process.env.CI,
		timeout: 60000,
	},
});
