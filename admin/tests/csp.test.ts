import assert from "node:assert/strict";
import { test } from "node:test";
import { adminCsp } from "../server/csp.js";

test("admin CSP preserves same-origin and anti-framing protections", () => {
	const directives = adminCsp().split("; ");
	for (const directive of [
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self'",
		"connect-src 'self'",
		"frame-src 'self'",
		"object-src 'none'",
		"frame-ancestors 'none'",
		"base-uri 'none'",
		"form-action 'self'",
	]) {
		assert.ok(directives.includes(directive), `Missing CSP: ${directive}`);
	}
});
