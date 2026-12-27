import type { Job } from "../shared/publishing.js";
export function jobStatus(job: Job) {
	const { effects: e } = job;
	if (job.status === "failed")
		return (
			(job.kind === "preview"
				? "预览失败"
				: job.kind === "withdraw"
					? "撤回失败"
					: "发布失败") +
			(e.installed ? " · 已部署" : e.pushed ? " · 已推送" : "")
		);
	if (job.kind === "preview")
		return job.status === "succeeded" ? "预览已就绪" : "正在生成预览";
	const prefix = job.target.mode === "local-fixture" ? "隔离目标 · " : "";
	if (job.kind === "withdraw") {
		if (e.pushed && e.commit && e.verifiedCommit === e.commit) return "已撤回";
		if (e.installed) return prefix + "撤回已部署，待核验";
		if (e.pushed) return prefix + "已推送撤回，等待生效";
		return job.status === "succeeded" ? "撤回等待核验" : "正在撤回";
	}
	if (e.pushed && e.commit && e.verifiedCommit === e.commit) return "已上线";
	if (e.installed) return prefix + "已部署，待核验";
	if (e.pushed) return prefix + "已推送，等待上线";
	return job.status === "succeeded" ? "等待核验" : "正在发布";
}
export const running = (job: Job) => ["queued", "running"].includes(job.status);
