import { type ExecException, execFile } from "node:child_process";
import { open } from "node:fs/promises";

export async function hasFlacSeektable(filePath: string): Promise<boolean> {
	const file = await open(filePath, "r");
	try {
		const { size } = await file.stat();
		const header = Buffer.alloc(4);
		const magic = await file.read(header, 0, header.length, 0);
		if (
			magic.bytesRead !== header.length ||
			header.toString("latin1") !== "fLaC"
		)
			return false;

		let offset = header.length;
		let total = 0n;
		let table: Buffer | undefined;
		while (offset + header.length <= size) {
			const { bytesRead } = await file.read(header, 0, header.length, offset);
			if (bytesRead !== header.length) return false;

			const first = offset === 4;
			const blockType = header[0] & 0x7f;
			const isLast = (header[0] & 0x80) !== 0;
			const length = header.readUIntBE(1, 3);
			offset += header.length + length;
			if (offset > size) return false;
			if (first) {
				if (blockType !== 0 || length !== 34) return false;
				const info = Buffer.alloc(34);
				if (
					(await file.read(info, 0, length, offset - length)).bytesRead !==
					length
				)
					return false;
				total = info.readBigUInt64BE(10) & ((1n << 36n) - 1n);
			} else if (blockType === 0) return false;
			if (blockType === 3) {
				if (table || length < 18 || length % 18 !== 0) return false;
				table = Buffer.alloc(length);
				if (
					(await file.read(table, 0, length, offset - length)).bytesRead !==
					length
				)
					return false;
			}
			if (!isLast) continue;
			if (!table || offset >= size) return false;
			let previous = -1n;
			let previousOffset = -1n;
			const placeholder = (1n << 64n) - 1n;
			for (let i = 0; i < table.length; i += 18) {
				const sample = table.readBigUInt64BE(i);
				if (sample === placeholder) {
					previous = sample;
					continue;
				}
				const position = table.readBigUInt64BE(i + 8);
				const count = table.readUInt16BE(i + 16);
				if (
					sample <= previous ||
					!count ||
					(total && sample + BigInt(count) > total) ||
					position <= previousOffset ||
					position >= BigInt(size - offset)
				)
					return false;
				previous = sample;
				previousOffset = position;
			}
			return previousOffset >= 0n;
		}
		return false;
	} finally {
		await file.close();
	}
}

type ExecFile = (
	file: string,
	args: string[],
	options: { timeout: number },
	callback: (error: ExecException | null) => void,
) => void;

export async function ensureFlacSeektable(
	filePath: string,
	{ execFileImpl = execFile }: { execFileImpl?: ExecFile } = {},
): Promise<"present" | "added" | "unavailable"> {
	if (await hasFlacSeektable(filePath)) return "present";
	try {
		await new Promise<void>((resolve, reject) => {
			execFileImpl(
				"metaflac",
				["--add-seekpoint=1s", filePath],
				{ timeout: 30_000 },
				(error) => {
					if (error) reject(error);
					else resolve();
				},
			);
		});
	} catch (cause) {
		if ((cause as ExecException | null)?.code === "ENOENT")
			return "unavailable";
		throw new Error("metaflac failed to add a FLAC SEEKTABLE", { cause });
	}
	if (!(await hasFlacSeektable(filePath)))
		throw new Error("metaflac did not add a FLAC SEEKTABLE");
	return "added";
}
