import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import sharp from "sharp";
import { createApi } from "../server/api.js";
import type { AuthService, Owner } from "../server/auth.js";
import { readConfig } from "../server/config.js";
import { createDeskFixture, deskFixtureState } from "./memos-desk-fixture.js";

test("Memos desk uses the fixed author, publishes ordered attachments atomically and reconciles a lost response", async (t) => {
	const owner = { id: 7, name: "Fixture", version: 1 } as Owner;
	const config = readConfig({
		ADMIN_ORIGIN: "https://admin.example.invalid",
		ADMIN_MEMOS_ORIGIN: "https://memos.example.invalid",
	});
	const creator = "users/author";
	let allowed = true;
	const verify = async (value: string) =>
		allowed && value === "desk-fixture" ? owner : null;
	const state = deskFixtureState();
	state.dropWriteResponse = true;
	const { memos, attachments } = state;
	const bridge = createDeskFixture(verify, state, config.origin);
	const api = createApi(
		config,
		{ verify } as AuthService,
		null,
		null,
		null,
		null,
		undefined,
		undefined,
		bridge,
	);
	const server = createServer(
		(req, res) => void api(req, res, new URL(req.url || "/", config.origin)),
	);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(async () => {
		await bridge.close();
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const endpoint = `http://127.0.0.1:${address.port}/api/memos/desk`;
	const headers = {
		cookie: "__Host-dc_admin=desk-fixture",
		origin: config.origin,
		"content-type": "application/json",
	};
	const png = (background: string) =>
		sharp({ create: { width: 3, height: 3, channels: 3, background } })
			.png()
			.toBuffer();
	const red = await png("red");
	const green = await png("green");
	const image = (content: Buffer) => ({
		type: "image/png",
		content: content.toString("base64"),
	});
	const input = {
		id: "a".repeat(32),
		content: "动态，保留标点。🙂\n第二行",
		images: [image(red), image(green)],
	};
	const post = (payload: typeof input, options = headers) =>
		fetch(endpoint, {
			method: "POST",
			headers: options,
			body: JSON.stringify(payload),
		});
	assert.equal((await fetch(endpoint)).status, 401);
	assert.equal(
		(await post(input, { ...headers, origin: "https://outside.invalid" }))
			.status,
		403,
	);
	assert.equal(
		(await post({ ...input, images: [image(Buffer.from("<svg/>"))] })).status,
		400,
	);
	assert.equal(attachments.size, 0);
	const response = await post(input);
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("set-cookie"), null);
	const serialized = await response.text();
	assert.doesNotMatch(
		serialized,
		/only-upstream|isolated-pass|test\.author\.token/u,
	);
	const { data } = JSON.parse(serialized);
	assert.equal(data.content, input.content);
	assert.deepEqual(
		data.images.map(({ filename }: { filename: string }) => filename),
		["image-1.png", "image-2.png"],
	);
	assert.equal(
		state.content,
		input.content +
			data.images
				.map(({ id }: { id: string }) => `\n\n![图片](/file/attachments/${id})`)
				.join(""),
	);
	assert.equal(state.writes, 1);
	assert.equal((await post(input)).status, 200);
	assert.equal(
		(await post({ ...input, content: "different content" })).status,
		409,
	);
	assert.equal(state.writes, 1);
	assert.deepEqual(
		(await (await fetch(endpoint, { headers })).json()).data.items,
		[data],
	);
	const params = new URLSearchParams({
		memo: data.id,
		image: data.images[0].id,
	});
	const preview = await fetch(`${endpoint}?${params}`, { headers });
	assert.equal(preview.status, 200);
	assert.equal(preview.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(Buffer.from(await preview.arrayBuffer()), red);
	const row = memos.get(`memos/${data.id}`);
	assert.ok(row);
	row.creator = "users/another";
	assert.equal((await fetch(`${endpoint}?${params}`, { headers })).status, 404);
	assert.equal((await fetch(endpoint, { headers })).status, 503);
	row.creator = creator;
	const interrupted = { ...input, id: "b".repeat(32) };
	state.failMemoWrite = true;
	assert.equal((await post(interrupted)).status, 409);
	assert.equal(attachments.size, 4);
	assert.equal(
		[...attachments.values()].filter((attachment) => !attachment.memo).length,
		2,
	);
	assert.equal(memos.size, 1);
	state.failMemoWrite = false;
	assert.equal((await post(interrupted)).status, 200);
	assert.equal(memos.size, 2);
	assert.equal(
		attachments.size,
		4,
		"retry reuses exactly the two staged images",
	);
	state.role = "ADMIN";
	assert.equal((await fetch(endpoint, { headers })).status, 503);
	state.role = "USER";
	allowed = false;
	assert.equal((await fetch(`${endpoint}?${params}`, { headers })).status, 401);
});
