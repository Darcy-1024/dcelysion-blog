import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
	ensureFlacSeektable,
	hasFlacSeektable,
} from "../server/flac-seektable.js";

function metadataBlock(type: number, payload: Buffer, last = false) {
	const header = Buffer.alloc(4);
	header[0] = type | (last ? 0x80 : 0);
	header.writeUIntBE(payload.length, 1, 3);
	return Buffer.concat([header, payload]);
}

function flacHeader(...blocks: Buffer[]) {
	const streamInfo = Buffer.alloc(34);
	streamInfo.writeUInt16BE(4096, 0);
	streamInfo.writeUInt16BE(4096, 2);
	streamInfo.writeBigUInt64BE((44_100n << 44n) | (15n << 36n) | 4096n, 10);
	return Buffer.concat([
		Buffer.from("fLaC"),
		metadataBlock(0, streamInfo, blocks.length === 0),
		...blocks,
	]);
}

const seekPoint = Buffer.alloc(18);
seekPoint.writeUInt16BE(4096, 16);

async function fixture(t: TestContext, bytes: Buffer) {
	const dir = await mkdtemp(join(tmpdir(), "flac-seektable-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const file = join(dir, "audio sample.flac");
	await writeFile(file, bytes);
	return file;
}

test("detects a complete seektable after other FLAC metadata", async (t) => {
	const file = await fixture(
		t,
		flacHeader(
			metadataBlock(1, Buffer.alloc(64)),
			metadataBlock(3, seekPoint, true),
		),
	);
	assert.equal(await hasFlacSeektable(file), true);
	assert.equal(
		await ensureFlacSeektable(file, {
			execFileImpl: () => assert.fail("metaflac should be skipped"),
		}),
		false,
	);
});

test("adds seekpoints to FLAC without a seektable", async (t) => {
	const file = await fixture(t, flacHeader());
	assert.equal(await hasFlacSeektable(file), false);
	assert.equal(
		await ensureFlacSeektable(file, {
			execFileImpl: (command, args, options, callback) => {
				assert.equal(command, "metaflac");
				assert.deepEqual(args, ["--add-seekpoint=1s", file]);
				assert.equal(options.timeout, 30_000);
				callback(null);
			},
		}),
		true,
	);
});

test("skips missing metaflac and surfaces other tool errors", async (t) => {
	const file = await fixture(t, flacHeader());
	const missing = Object.assign(new Error("missing"), {
		cmd: "metaflac",
		code: "ENOENT",
	});
	assert.equal(
		await ensureFlacSeektable(file, {
			execFileImpl: (_command, _args, _options, callback) => callback(missing),
		}),
		false,
	);
	const failure = Object.assign(new Error("tool failed"), { cmd: "metaflac" });
	await assert.rejects(
		ensureFlacSeektable(file, {
			execFileImpl: (_command, _args, _options, callback) => callback(failure),
		}),
		{ message: "metaflac failed to add a FLAC SEEKTABLE", cause: failure },
	);
});

test("rejects incomplete metadata and stops at the last block", async (t) => {
	const file = await fixture(t, Buffer.from("fLa"));
	assert.equal(await hasFlacSeektable(file), false);
	await writeFile(file, flacHeader(metadataBlock(3, Buffer.alloc(0), true)));
	assert.equal(await hasFlacSeektable(file), false);
	const table = metadataBlock(3, seekPoint, true);
	await writeFile(file, flacHeader(table.subarray(0, -1)));
	assert.equal(await hasFlacSeektable(file), false);
	await writeFile(file, Buffer.concat([flacHeader(), table]));
	assert.equal(await hasFlacSeektable(file), false);
});
