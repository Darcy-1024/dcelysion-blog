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
		while (offset + header.length <= size) {
			const { bytesRead } = await file.read(header, 0, header.length, offset);
			if (bytesRead !== header.length) return false;

			const blockType = header[0] & 0x7f;
			const isLast = (header[0] & 0x80) !== 0;
			const length = header.readUIntBE(1, 3);
			offset += header.length + length;
			if (offset > size) return false;
			if (blockType === 3 && length >= 18) return true;
			if (isLast) return false;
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
): Promise<boolean> {
	if (await hasFlacSeektable(filePath)) return false;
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
		return true;
	} catch (cause) {
		if ((cause as ExecException | null)?.code === "ENOENT") return false;
		throw new Error("metaflac failed to add a FLAC SEEKTABLE", { cause });
	}
}
