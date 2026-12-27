import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import {
	maximumReleaseArchiveBytes,
	maximumReleaseExpandedBytes,
} from "./blog-route-contract.mjs";
import { directorySizes, measureRelease } from "./release-size.mjs";

const summary = process.env.GITHUB_STEP_SUMMARY;
const mib = (n) => (n / 1024 ** 2).toFixed(2);
async function report(line) {
	console.log(line);
	if (summary) await appendFile(summary, `${line}\n`);
}
await report("### 公开发布包");
try {
	const { compressed, expanded } = await measureRelease("blog-public.tar.gz");
	for (const [label, size, limit] of [
		["压缩包", compressed, maximumReleaseArchiveBytes],
		["展开流", expanded, maximumReleaseExpandedBytes],
	]) {
		const line = `${label} ${mib(size)} / ${mib(limit)} MiB（${((100 * size) / limit).toFixed(2)}%）`;
		await report(`- ${line}`);
		if (size >= limit * 0.8)
			console.warn(`::warning::${line} 已达到 80% 预警线`);
	}
} catch (error) {
	await report(`::error::${error.message}`);
	throw error;
}

const sha = process.env.GITHUB_SHA;
if (sha) {
	const manifest = JSON.parse(
		await readFile(`cache/public-${sha}/manifest.json`, "utf8"),
	);
	const totals = directorySizes(manifest.files);
	const baseline = "cache/release-size/directories.json";
	let previous;
	try {
		const cached = JSON.parse(await readFile(baseline, "utf8"));
		if (
			typeof cached?.sha === "string" &&
			/^[0-9a-f]{40}$/i.test(cached.sha) &&
			cached.totals &&
			typeof cached.totals === "object" &&
			!Array.isArray(cached.totals) &&
			Object.values(cached.totals).every(
				(size) => Number.isSafeInteger(size) && size >= 0,
			)
		) {
			previous = cached;
		} else {
			console.warn("忽略格式无效的历史体积记录");
		}
	} catch (error) {
		if (error.code !== "ENOENT") console.warn("忽略不可读的历史体积记录");
	}
	const names = new Set([
		...Object.keys(totals),
		...Object.keys(previous?.totals ?? {}),
	]);
	const changes = [...names].map((name) => {
		const size = Object.hasOwn(totals, name) ? totals[name] : 0;
		const before =
			previous && Object.hasOwn(previous.totals, name)
				? previous.totals[name]
				: 0;
		return { name, size, delta: size - before };
	});
	await report(
		previous
			? `\n与缓存构建 ${previous.sha} 比较，按增量排序`
			: "\n首次记录，按目录体积排序",
	);
	await report(
		"\n| 公开目录 | 文件合计 MiB | 变化 MiB |\n| --- | ---: | ---: |",
	);
	for (const { name, size, delta } of changes.sort(
		(a, b) => b.delta - a.delta,
	)) {
		await report(`| ${name} | ${mib(size)} | ${previous ? mib(delta) : "—"} |`);
		if (previous && delta >= 10 * 1024 ** 2)
			console.warn(`::warning::目录 ${name} 增长 ${mib(delta)} MiB`);
	}
	await mkdir("cache/release-size", { recursive: true });
	await writeFile(baseline, JSON.stringify({ sha, totals }));
}
