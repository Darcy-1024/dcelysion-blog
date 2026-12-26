import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
	maximumReleaseArchiveBytes,
	maximumReleaseExpandedBytes,
} from "./blog-route-contract.mjs";

export async function measureRelease(
	archive,
	{
		compressedLimit = maximumReleaseArchiveBytes,
		expandedLimit = maximumReleaseExpandedBytes,
	} = {},
) {
	const { size: compressed } = await stat(archive);
	if (compressed > compressedLimit)
		throw new Error(`RELEASE_SIZE_LIMIT: ${compressed} > ${compressedLimit}`);
	let expanded = 0;
	await pipeline(
		createReadStream(archive),
		createGunzip(),
		new Writable({
			write(chunk, _encoding, done) {
				expanded += chunk.length;
				done(
					expanded > expandedLimit
						? new Error(`RELEASE_EXPANDED_SIZE_LIMIT: > ${expandedLimit}`)
						: null,
				);
			},
		}),
	);
	return { compressed, expanded };
}

export function directorySizes(files) {
	const totals = new Map();
	for (const { path, bytes } of files) {
		const name = path.includes("/") ? path.split("/")[0] : "(root)";
		totals.set(name, (totals.get(name) ?? 0) + bytes);
	}
	return Object.fromEntries(totals);
}
