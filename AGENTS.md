# DcElysion 协作约定

Astro + Svelte 博客，使用 Swup 局部导航。依赖版本与命令以 `package.json` 为准；使用项目固定的 pnpm，Windows 可通过 `corepack pnpm` 调用。

## 工作范围与完成条件

- 修改前查看工作区状态并保留任务外改动。并行编辑同一批文稿时，写入前将目标文件与读到的版本比对；有变化时先暂停冲突文件，保留并行改动，其余文件继续。直接阅读受影响的实现，涉及共享配置、事件或接口时再追踪调用方。无需为小改动通读仓库或全部参考文档。
- 在已授权范围内完成实现、相关验证和由本次变更引起的修复，达到可检查的结果后交付。只读检查及不访问生产、不破坏持久数据的本地验证可以连续执行；遇到真实授权边界或缺失的关键输入才暂停依赖它的操作。
- 用能覆盖实际风险的验证判断完成。文档只检查内容、差异和引用；代码检查受影响的类型和行为；生成流程或生产特有行为再做完整构建。通过后，仅因新变更、失败或未解决风险追加检查。
- 文档事实因本次变更失真时，同步对应章节；不要求每次改动检查全部语言或无关架构文档。
- 修改 README 已介绍的页面布局、外观或交互时，默认在同一任务中同步更新 `README.md` 的相关介绍和 `docs/images/dcelysion/` 中受影响的实际页面截图，无需另行询问。只更新受影响部分，保留仍准确的素材；截图应来自包含本次改动且已加载完成的页面。此约定不扩大 Git 提交、推送或部署授权。
- 简要说明结果、验证证据和影响结论的限制，不把环境失败当作验证通过。
- 本地预览遵循“检查端口 → 持续运行服务 → 验证页面及关键资源 → 打开浏览器”；不能仅凭启动日志宣布可用。失败时按[本地预览启动与故障处理](docs/agent-reference/build.md#本地预览启动与故障处理)定位，避免重复启动或反复打开失效地址。

## 项目约束

- 保持用户给出的正文、标点、表情和图片顺序；未要求时不润色。博客优先沿用现有视觉语言、阅读排版与浅深色规则，局部视觉调整限定作用范围；错误提示优先说清发生了什么及可行下一步。
- 上游同步带来的教学、指南和功能示例文章保持 `draft: true`，只有明确要求公开时才改变；个人正式文章不受此默认规则限制。
- 同步上游更新时，顺带查看 [Shirone](https://github.com/LyraVoid/Shirone)（及 [Shirone Docs](https://docs.shirone.mysqil.com/)）的近期更新，涵盖前端/UI 交互与视觉设计、后端/构建脚本、架构、代码实现与工程细节，评估并列出值得 DcElysion 借鉴的内容（仅做对比评估，不自动合入）。
- 交互修改须考虑 Swup 重入与清理，保留现有容器 ID 和事件契约；浮层、常驻状态条与跨容器复用组件的样式/行为约定见 [样式与响应式布局](docs/agent-reference/architecture.md#样式与响应式布局)。
- 使用既有配置类型与模块约定。配置结构或事件契约变化时同步读取方；用户可见文案沿用 i18n。
- 不手改 `dist/`、`.astro/` 或依赖产物。构建可能改写受版本控制的缓存与 LQIP，提交前只保留任务相关差异。
- `pnpm lint` / `pnpm format` 会全目录写入；局部只读检查使用 `pnpm exec biome check <相关文件>`。
- 不提交密钥、真实密码或 `.env`；未经明确要求不运行会移动内容的 `scripts/quarantine-bad-posts.mjs`。

## 架构不变量

后续迭代默认维护已统一的底层结构，非明确重构授权不得绕开或回退：

- **配置与页面单一真相源**：配置校验与覆写合并统一走 `src/config/contracts/`（对象递归合并、数组整体替换），与 `admin/` 共享契约；受管页面的开关、路由守卫、导航过滤与 Sitemap 统一由 `src/config/pageRegistry.ts` 派生，不在路由或 `astro.config.mjs` 中另写分散开关。
- **外源数据双平面**：Bangumi / VNDB / Bilibili / MAL 等外部数据仅在离线同步链路（`scripts/sync-external.ts` 或 `admin/` 同步接口）拉取并落盘 `src/data/` 快照与本地封面；禁止在 `.astro` 页面构建或渲染期直连外部 API。
- **样式 Token、原子组件与 FAB**：样式统一基于 Tailwind v4 与 `src/styles/tokens.css` 语义变量，不再引入 `.styl`（Stylus），避免新增跨模式 `!important` 叠压；基础组件优先复用 `src/components/ui/`，保持“纯展示零 JS 走 `.astro`、持续交互状态走 `.svelte`”；悬浮控制统一收口在 `src/config/fabConfig.ts`（关闭即零 DOM）。
- **Swup 与页面生命周期**：跨页初始化、状态同步与清理统一接入 `src/utils/page-lifecycle.ts` 与既有 Swup 壳层契约，不散落新增重复全局事件监听，不破坏音乐播放器跨页保活与动态评论 `body[data-no-swup]`。
- **隐私脱敏与 Fail-Closed**：加密文章保持构建期 Fail-Closed（空密码阻断构建）与全链路脱敏；新增任何摘要、列表、Feed、搜索、OG 或机器可读输出（如 `/llms*.txt`）时，默认排除 `draft: true` 与加密正文。
- **离线资源与构建门禁**：前台图标沿用离线集合（`src/constants/icons-data.json`），避免新增运行时 Iconify CDN 请求；保持字体体积门禁（`scripts/check-fonts.ts`）与公开 Release 打包边界（`scripts/package-public-blog.mjs`）。

## Git 与发布边界

- 未获 Git 提交或推送授权时，保留本地结果并说明未提交或未推送；只有完成用户要求的发布目标需要该授权时才询问。已有本任务明确授权时无需重复询问。暂存和提交仅包含本次获授权的改动，使用 Conventional Commits。指定对话发布时，从该对话的交付清单定范围，纳入用户明确追加的更新，逐项核对暂存差异和待推送提交；同一文件混有任务外改动时只暂存相关段落。
- 当用户在发布请求中明确说“同步”时，视为已授权完成本次 Git 提交和 GitHub 推送，无需重复确认。
- 当本次改动涉及独立管理后台（`admin/`），且用户要求“提交部署”或发布上线时，默认同时视为已授权部署独立管理后台（含所需数据库迁移与线上健康核验），无需另行确认；不扩大 OpenAI Sites 授权。
- OpenAI Sites 默认不部署。仅要求 GitHub 提交、推送或未指定平台的“同步”，不构成 Sites 授权。用户明确要求或确认本次 Sites 发布后，即授权完成源码同步、版本保存和正式部署，无需重复确认；尚未获得明确授权时才询问。
- 主站正式发布统一使用与完整提交 SHA 对应的云端 `blog-<SHA>` 共享产物；下载或校验失败时不得用本地构建包替换生产产物。细则见 [部署状态核验](docs/agent-reference/deploy.md#部署状态核验)。
- 正式双站线上验收须运行 `node scripts/verify-blog-route.mjs --expected-sha <完整40位提交SHA>`；不得仅凭 GitHub Actions 成功或 `workers.dev` 返回 200 宣布验收通过。
- 分别报告 Git 提交/推送、主站双源（Cloudflare / EdgeOne）、独立后台和 Sites 的实际状态，区分部署与线上验证，并注明 Sites 同步/版本/部署及未实测的交互项（如移动端 OAuth 回跳）。

## 按任务查阅

[工程文档总索引](docs/README.md)按任务提供入口，选择本次涉及的小节即可。文档中的源码路径以仓库根目录为基准。默认不读 `docs/archive/`，仅在追溯历史决策、验收或迁移时使用[归档索引](docs/archive/README.md)。

| 任务 | 参考 |
| --- | --- |
| 路由、配置、组件、排版、Swup、滚动或布局 | [架构与浏览器行为](docs/agent-reference/architecture.md) · [样式与响应式布局](docs/agent-reference/architecture.md#样式与响应式布局) |
| 依赖、构建、缓存、字体或搜索 | [构建、生成文件与外部依赖](docs/agent-reference/build.md#构建生成文件与外部依赖) |
| 本地验证或预览 | [验证要求](docs/agent-reference/build.md#验证要求) · [本地预览启动与故障处理](docs/agent-reference/build.md#本地预览启动与故障处理) |
| 主站部署、共享产物、双站线上验收或 Sites | [部署与发布核验](docs/agent-reference/deploy.md) · [部署状态核验](docs/agent-reference/deploy.md#部署状态核验) |
| 独立后台 | [后台本地运行](admin/README.md) · [后台架构](admin/docs/architecture.md) · [发布与运维](admin/docs/publishing.md) |
| 音乐、视频、相册、R2 或媒体域名 | [媒体约定](docs/agent-reference/media.md) |
| 新内容、页面、Widget、Markdown 或文档维护 | [工作流参考](docs/agent-reference/workflows.md) · [文档同步维护](docs/agent-reference/workflows.md#文档同步维护) |
| 选择脚本或核对操作影响 | [脚本索引](scripts/README.md) |
| 博客体验、内容组织、写作工具或开源项目调研 | 长期参考：[余弦の博客与 GitHub 项目](docs/agent-reference/cosine.md)，按主题对照实站、源码和本站已有实现 |
| 创建或修改动态及附件 | [动态发布技能](.agents/skills/publish-dynamic/SKILL.md) |
