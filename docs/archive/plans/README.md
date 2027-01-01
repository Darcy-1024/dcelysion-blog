# 历史计划与交接文档索引

> [!NOTE]
> 本目录保存 2026-09 至 2026-10 期间的阶段设计、联调与上线交接记录，用于追溯历史决策与回执。**现行架构、运维命令与线上状态请以 [docs/README.md](../../README.md) 所列现行参考文档为准。**

## 状态总览

| 状态 | 涉及文档 | 说明 |
| --- | --- | --- |
| **已废弃（原方案下线）** | `2026-10-15-memos-dynamic-handoff.md`、`2026-10-18-memos-stage1-readiness.md`、`2026-10-18-memos-stage2-sync.md`、`2026-10-20-memos-stage3-publish.md`、`2026-10-21-memos-emoji.md`、`2026-10-21-memos-production-acceptance.md` | 早期 Memos 动态方案已由独立后台内置**原生动态工作台（`DynamicStudio`）**取代，`deploy/memos/` 与 `scripts/memos-sync/` 已移除 |
| **已被后续架构替代** | `2026-10-10-launch-stage3-handoff.md`、`2026-10-10-launch-stage4-handoff.md`、`2026-10-10-launch-stage3-media-candidate.json`、`2026-10-10-launch-stage4-media-candidate.json`、`2026-10-12-all-public-media-routing-handoff.md` | 轻量服务器 `media-edge` + `/media/capacity` 方案已于 2026-12-31 迁至腾讯云 COS + CDN（见 [media.md](../../agent-reference/media.md)） |
| **已完成（历史里程碑）** | `2026-09-25-email-password-reset.md`、`2026-09-25-review-followup.md`、`2026-09-29-unified-admin.md`、`2026-10-01-admin-stage9.md`、`2026-10-02-admin-private-integration.md`、`2026-10-03-admin-edit-only-launch.md`、`2026-10-03-admin-runtime-integration.md`、`2026-10-04-admin-launch-readiness.md`、`2026-10-04-umami-selfhost.md`、`2026-10-10-launch-stage1-handoff.md`、`2026-10-10-launch-stage2-handoff.md`、`2026-10-10-public-launch-resume.md`、`2026-10-11-avatar-upload-release.md`、`2026-10-11-blog-routing-stage-a-handoff.md`、`2026-10-11-dual-cdn-dns-sol-plan.md`、`2026-10-17-waline-public-cutover.md`、`2026-10-21-interaction-mail-release.md`、`2026-10-23-admin-password-login.md`、`2026-10-23-memos-assets-release.md` | 对应阶段已完成上线或合入主干，保留用于回溯历史配置、备份与验收依据 |
