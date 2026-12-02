import assert from "node:assert/strict";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import test from "node:test";
import { decryptContent, encryptContent } from "./crypto-utils.js";

// Decode the published v2 envelope with an independent Node crypto consumer.
function decryptNode(encoded: string, password: string, id: string): string {
	assert.ok(encoded.startsWith("v2."));
	const raw = Buffer.from(encoded.slice(3), "base64");
	const key = pbkdf2Sync(password, raw.subarray(0, 16), 310_000, 32, "sha256");
	const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(16, 28));
	const canonicalId = decodeURIComponent(id)
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.trim()
		.toLowerCase();
	decipher.setAAD(Buffer.from(`dcelysion:post:v2:${canonicalId}`, "utf8"));
	decipher.setAuthTag(raw.subarray(raw.length - 16));
	return Buffer.concat([
		decipher.update(raw.subarray(28, raw.length - 16)),
		decipher.final(),
	]).toString("utf8");
}

test("same password, slug and HTML receive fresh salt and IV and remain decryptable", async () => {
	const html = "<p>合成正文，标点！🙂</p>\n<div>second line</div>";
	const password = "synthetic-password";
	const first = await encryptContent(html, password, "fixture");
	const second = await encryptContent(html, password, "fixture");
	assert.ok(first.startsWith("v2."));
	assert.ok(second.startsWith("v2."));
	const a = Buffer.from(first.slice(3), "base64");
	const b = Buffer.from(second.slice(3), "base64");
	assert.equal(a.length, 44 + Buffer.byteLength(html));
	assert.notDeepEqual(a.subarray(0, 16), b.subarray(0, 16));
	assert.notDeepEqual(a.subarray(16, 28), b.subarray(16, 28));
	for (const encoded of [first, second]) {
		assert.equal(decryptNode(encoded, password, "fixture"), html);
		assert.equal(await decryptContent(encoded, password, "fixture"), html);
		assert.equal(await decryptContent(encoded, password, "/Fixture/"), html);
	}
	assert.equal(
		await decryptContent(
			await encryptContent("", password, "empty"),
			password,
			"empty",
		),
		"",
	);
});

test("wrong passwords, mismatched slugs, and altered envelope fields fail authentication", async () => {
	const encoded = await encryptContent(
		"synthetic content",
		"correct",
		"fixture",
	);
	assert.throws(() => decryptNode(encoded, "wrong", "fixture"));
	await assert.rejects(decryptContent(encoded, "wrong", "fixture"));
	assert.throws(() => decryptNode(encoded, "correct", "other-post"));
	await assert.rejects(decryptContent(encoded, "correct", "other-post"));
	for (const offset of [0, 16, 28, 44]) {
		const tampered = Buffer.from(encoded.slice(3), "base64");
		tampered[offset] ^= 1;
		const altered = `v2.${tampered.toString("base64")}`;
		assert.throws(() => decryptNode(altered, "correct", "fixture"));
		await assert.rejects(decryptContent(altered, "correct", "fixture"));
	}
});
