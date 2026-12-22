import { appendFileSync, statSync } from "node:fs";
import { maximumReleaseArchiveBytes as limit } from "./blog-route-contract.mjs";

const { size } = statSync("blog-public.tar.gz");
const mib = (bytes) => (bytes / 1024 ** 2).toFixed(2);
const usage = `${mib(size)} / ${mib(limit)} MiB（${((size / limit) * 100).toFixed(2)}%）`;
const status =
	size > limit
		? "超限，禁止发布"
		: size >= limit * 0.8
			? "已达到 80% 预警线"
			: "正常";
const message = `blog-public.tar.gz：${usage} · ${status}（${size} / ${limit} 字节）`;

if (process.env.GITHUB_STEP_SUMMARY) {
	appendFileSync(
		process.env.GITHUB_STEP_SUMMARY,
		`### 公开发布包\n\n${message}\n`,
	);
}
if (size > limit) {
	console.error(`::error::RELEASE_SIZE_LIMIT: ${size} > ${limit} · ${message}`);
	process.exitCode = 1;
} else {
	console.log(size >= limit * 0.8 ? `::warning::${message}` : message);
}
