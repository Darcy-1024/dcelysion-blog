# DcElysion 文档索引

本目录包含项目现行参考文档、说明素材以及历史计划/审查归档。查阅或维护文档时请先区分**现行参考**与**历史归档**。

## 现行参考文档

| 文档 | 用途 |
| --- | --- |
| [根目录 README](../README.md) · [English](../README.en.md) | 面向读者的站点导览、截图展示、本地运行与部署说明 |
| [AGENTS.md](../AGENTS.md) | 仓库协作约束、架构不变量与 Git / 发布边界 |
| [架构与浏览器行为](agent-reference/architecture.md) | 模块边界、路由、`pageRegistry`、Swup 生命周期、排版、加密与样式约定 |
| [构建与验证](agent-reference/build.md) | 构建流水线、命令清单、字体预算、本地预览故障处理与双站部署核验 |
| [媒体与 R2 约定](agent-reference/media.md) | 现行 COS + CDN / R2 双源分发、歌词与律动侧车、相册预览与后台受管媒体 |
| [内容、功能与文档维护](agent-reference/workflows.md) | 新增文章/页面/Widget、友链权重与朋友圈同步、文档同步规则 |
| [长期参考：余弦の博客与项目](agent-reference/cosine.md) | 交互细节与开源工具按主题对照学习索引 |
| [Code Groups 说明](code-groups.md) | `rehype-code-group` 代码组语法、样式与 Playwright 回归说明 |
| [配置文件说明](../src/config/README.md) | `src/config/` 模块、共享契约与受管 JSON 清单说明 |
| [组件目录说明](../src/components/README.md) | `src/components/` 按职责分层说明 |
| [独立管理后台手册](../admin/README.md) | Svelte 5 + Node.js + PostgreSQL 后台架构、环境变量、本地体验与核验 |
| [部署与运维文档](../deploy/tencent/README.md) | 腾讯云服务器服务总览（另见 [双域打包](../deploy/blog-routing/README.md)、[私有 Builder](../deploy/github-actions-builder/README.md)、[媒体接入](../deploy/tencent/media-routing.md)） |

## 历史归档（仅供参考，不代表现行状态）

| 目录 / 文件 | 说明 |
| --- | --- |
| [docs/plans/](plans/README.md) | 2026-09 ~ 2026-10 各阶段上线计划、交接与验收记录（含已下线的 Memos 方案） |
| [docs/reviews/](reviews/2026-10-05-architecture-code-review.md) | 历史架构代码审查与专题评审记录 |
| [docs/baselines/](baselines/README.md) | 布局迁移阶段 2–5 基线对比记录（均已合入主干） |
| `docs/README.{zh-TW,ja,ko}.md` | 上游 Firefly 主题多语言历史存档（DcElysion 介绍以根目录 README 为准） |
| `admin/PHASE2.md`、`admin/PHASE3*.md` | 后台重构第二/三阶段历史实现与验收记录（均已合入主干） |
