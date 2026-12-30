// Builds trusted synthetic content in a temporary directory for phase-three QA.
import { spawn } from "node:child_process";
import {
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { command } from "../server/executor.js";
import { configurationPaths } from "../shared/configuration.js";

const project = fileURLToPath(new URL("../../", import.meta.url));
const trackedInput =
	/^(?:src\/|public\/|scripts\/|workers\/sites-static\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|astro\.config\.mjs$|tsconfig\.json$)/u;
const excludedInput =
	/(?:^src\/content\/(?:posts|dynamic)\/|^public\/assets\/(?:music|videos)\/|(?:^|\/)\.env(?:\.|$))/u;

const provenance = [
	[
		"qa-public.md",
		"隔离公开验证",
		"",
		"公开索引文章的唯一正文标记可用来确认搜索与访问页面正常渲染。",
	],
	[
		"qa-draft.md",
		"隔离草稿验证",
		"draft: true\n",
		"阶段三草稿正文只供本地验证严格禁止出现在静态公开文件与搜索索引。",
	],
	[
		"qa-encrypted.md",
		"隔离加密验证",
		"encrypted: true\npassword: synthetic-only\n",
		"阶段三加密章节正文只供本地验证禁止明文进入分享卡片和公开文章索引。",
	],
] as const;

export async function buildPhaseThreeBlog(settingsSource?: string) {
	const root = await mkdtemp(join(tmpdir(), "dc-blog-phase3-qa-"));
	const files = (
		await command(
			"git",
			["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
			project,
		)
	)
		.split("\0")
		.filter((file) => trackedInput.test(file) && !excludedInput.test(file));
	for (const file of new Set(files)) {
		const dest = join(root, file);
		await mkdir(dirname(dest), { recursive: true });
		try {
			await copyFile(join(project, file), dest);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			// A file deleted in the worktree is still present in git ls-files --cached.
		}
	}

	const modules = join(root, "node_modules");
	await mkdir(modules, { recursive: true });
	// Link packages individually so Astro/Vite cache and temporary files stay off the installed dependencies.
	const junction = process.platform === "win32" ? "junction" : "dir";
	const installed = join(project, "node_modules");
	for (const name of await readdir(installed)) {
		if (name.startsWith(".") && name !== ".bin") continue;
		await symlink(join(installed, name), join(modules, name), junction);
	}

	const postDirectory = join(root, "src/content/posts");
	await mkdir(postDirectory, { recursive: true });
	for (const [file, title, meta, prose] of provenance) {
		await writeFile(
			join(postDirectory, file),
			[
				"---",
				"title: " + title,
				"published: 2026-10-01",
				meta + "---",
				"",
				prose,
				"",
			].join("\n"),
		);
	}
	const dynamicDirectory = join(root, "src/content/dynamic");
	await mkdir(dynamicDirectory, { recursive: true });
	await writeFile(
		join(dynamicDirectory, "2026-10-01-120000.md"),
		"---\npublished: 2026-10-01\ndraft: false\n---\n\n阶段三隔离动态。\n",
	);
	if (settingsSource !== undefined) {
		JSON.parse(settingsSource);
		await writeFile(join(root, configurationPaths.settings), settingsSource);
	}

	const offline = join(root, "qa-offline.cjs").replaceAll("\\", "/");
	await writeFile(
		offline,
		[
			'const net = require("node:net");',
			'net.Socket.prototype.connect = function () { throw new Error("QA: socket connections are disabled"); };',
			'globalThis.fetch = async () => { throw new Error("QA: network fetch is disabled"); };',
		].join("\n"),
	);
	console.log("Phase-three temporary build root: " + root);
	await new Promise<void>((accept, reject) => {
		const child = spawn(
			process.execPath,
			["--import", "tsx", "scripts/build/index.ts"],
			{
				cwd: root,
				stdio: "inherit",
				windowsHide: true,
				env: {
					// pnpm 的 Windows 启动器从 .bin 相对定位同级 .pnpm，不能经过临时目录联接。
					PATH: [join(installed, ".bin"), process.env.PATH]
						.filter(Boolean)
						.join(delimiter),
					SystemRoot: process.env.SystemRoot,
					TEMP: tmpdir(),
					TMP: tmpdir(),
					ASTRO_TELEMETRY_DISABLED: "1",
					NODE_OPTIONS: '--require "' + offline + '"',
				},
			},
		);
		child.once("error", reject);
		child.once("close", (status, signal) => {
			if (status === 0) accept();
			else
				reject(
					new Error("Phase-three Astro build failed: " + (signal ?? status)),
				);
		});
	});
	return root;
}

// Optional argument is the exact settings manifest exported from the isolated target.
if (
	process.argv[1] &&
	resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
	const manifest = process.argv[2];
	const root = await buildPhaseThreeBlog(
		manifest ? await readFile(resolve(manifest), "utf8") : undefined,
	);
	console.log("Phase-three build verified: " + root);
}
