# DcElysion 协作约定

Astro + Svelte 博客，使用 Swup 局部导航。依赖版本与命令以 `package.json` 为准；使用项目固定的 pnpm，Windows 可通过 `corepack pnpm` 调用。

## 个人协作偏好。

- 优先完成完整功能实现与可运行构建；验证限定为覆盖实际改动的必要检查，复用已有有效结果，不重复验收或扩展测试矩阵。检查通过且无新变更、失败或具体风险时即交付；非阻断的体验与兼容问题可留到上线后逐步修复，登录权限、私有数据保护和基本回退仍需确认。
- 分阶段推进的工作，默认每个阶段单独新开一个对话执行；新对话带上前阶段成果、详细执行方案、验收条件和授权边界，模型按用户指定使用。用户要求开始下一阶段时，视为授权为该阶段新建对话；用户另有明确安排时遵从。

## 工作范围与完成条件

- 修改前查看工作区状态并保留任务外改动；直接阅读受影响的实现，涉及共享配置、事件或接口时再追踪调用方。无需为小改动通读仓库或全部参考文档。
- 在已授权范围内完成实现、相关验证和由本次变更引起的修复，达到可检查的结果后交付。只读检查及不访问生产、不破坏持久数据的本地验证可以连续执行；遇到真实授权边界或缺失的关键输入才暂停依赖它的操作。
- 用能覆盖实际风险的验证判断完成。文档只检查内容、差异和引用；代码检查受影响的类型和行为；生成流程或生产特有行为再做完整构建。通过后，仅因新变更、失败或未解决风险追加检查。
- 文档事实因本次变更失真时，同步对应章节；不要求每次改动检查全部语言或无关架构文档。
- 修改 README 已介绍的页面布局、外观或交互时，默认在同一任务中同步更新 `README.md` 的相关介绍和 `docs/images/dcelysion/` 中受影响的实际页面截图，无需另行询问。只更新受影响部分，保留仍准确的素材；截图应来自包含本次改动且已加载完成的页面。此约定不扩大 Git 提交、推送或部署授权。
- 简要说明结果、验证证据和影响结论的限制，不把环境失败当作验证通过。
- 本地预览遵循“检查端口 → 持续运行服务 → 验证页面及关键资源 → 打开浏览器”；不能仅凭启动日志宣布可用。失败时按[本地预览启动与故障处理](docs/agent-reference/build.md#本地预览启动与故障处理)定位，避免重复启动或反复打开失效地址。

## 项目约束

- 保持用户给出的正文、标点、表情和图片顺序；未要求时不润色。局部视觉调整限定作用范围。
- 编写页面、HTML mockup、UI 视觉稿、营销页或产品页时，正文面向最终用户，说明能获得什么、如何操作以及会看到什么结果。错误提示可以保留，优先说清发生了什么；有可行的下一步时，告诉用户怎么做。设计推导、组件规则、开发边界和验收标准等内部说明放在规范文档或备注中。
- 上游同步带来的教学、指南和功能示例文章保持 `draft: true`，只有明确要求公开时才改变；个人正式文章不受此默认规则限制。
- 同步上游更新时，顺带查看 [Shirone](https://github.com/LyraVoid/Shirone)（及 [Shirone Docs](https://docs.shirone.mysqil.com/)）的近期更新，涵盖前端/UI 交互与视觉设计、后端/构建脚本、架构、代码实现与工程细节，评估并列出值得 DcElysion 借鉴的内容（仅做对比评估，不自动合入）。
- 交互修改须考虑 Swup 重入与清理，保留现有容器 ID 和事件契约；相关细节见架构参考。
- 浮层与弹出面板优先与触发入口保持空间连贯（同侧展开），材质、圆角与四边留白对齐现有 `.float-panel` 玻璃体系；避免在卡片内硬塞破坏构图对称的冗余顶栏，常驻状态条（如迷你播放器）遵循显式关闭原则，出现后不因状态暂停而自动消失。
- 同时用于窄侧栏、顶栏下拉和移动端浮层的复用组件，优先用原生 CSS 容器查询（`container-type: inline-size` + `clamp(..., cqi, ...)`）按容器宽度比例调整间距与尺寸；移动端顶部或底部浮层已承接的功能，避免在页面底部侧栏折叠区重复渲染同一入口。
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

- 未获 Git 提交或推送授权时，保留本地结果并说明未提交或未推送；只有完成用户要求的发布目标需要该授权时才询问。已有本任务明确授权时无需重复询问。暂存和提交仅包含本任务文件，使用 Conventional Commits。
- 当用户在发布请求中明确说“同步”时，视为已授权完成本次 Git 提交和 GitHub 推送，无需重复确认。
- OpenAI Sites 默认不部署。仅要求 GitHub 提交、推送或未指定平台的“同步”，不构成 Sites 授权。用户明确要求或确认本次 Sites 发布后，即授权完成源码同步、版本保存和正式部署，无需重复确认；尚未获得明确授权时才询问。
- 主站正式发布统一使用与完整提交 SHA 对应的云端 `blog-<SHA>` 共享产物；下载或校验失败时不得用本地构建包替换生产产物。细则见 [部署状态核验](docs/agent-reference/build.md#部署状态核验)。
- 正式双站线上验收须运行 `node scripts/verify-blog-route.mjs --expected-sha <完整40位提交SHA>`；不得仅凭 GitHub Actions 成功或 `workers.dev` 返回 200 宣布验收通过。
- 分别报告 Git 提交/推送、主站双源（Cloudflare / EdgeOne）、独立后台、Memos 和 Sites 的实际状态，区分部署与线上验证，并注明 Sites 同步/版本/部署及未实测的交互项（如移动端 OAuth 回跳）。

## 按任务查阅

下面均为按需参考，不是开工必读清单。文档中的源码路径以仓库根目录为基准。

| 任务 | 参考 |
| --- | --- |
| 路由、配置、组件、排版、Swup、滚动或布局 | [架构与浏览器行为](docs/agent-reference/architecture.md)；按受影响模块选择小节 |
| 依赖、构建、缓存、字体、搜索或验证选择 | [构建与验证](docs/agent-reference/build.md) |
| 音乐、视频、相册、R2 或媒体域名 | [媒体约定](docs/agent-reference/media.md) |
| 新内容、页面、Widget、Markdown 或文档维护 | [工作流参考](docs/agent-reference/workflows.md) |
| 博客体验、内容组织、写作工具或开源项目调研 | 长期参考：[余弦の博客与 GitHub 项目](docs/agent-reference/cosine.md)；按主题对照实站、源码和本站已有实现 |
| 创建或修改动态及附件 | [.agents/skills/publish-dynamic/SKILL.md](.agents/skills/publish-dynamic/SKILL.md) |

## UI 设计参考

- 设计新项目的 UI、新增页面或调整现有 UI 时，可按需从本机 `C:/Users/Darcy/Documents/Codex/design-references/awesome-design-md/design-md` 挑选设计参考，优先读相关模板的 `DESIGN.md`，需要时查看同目录的 HTML 预览。本机目录不可用时，可查阅 [上游模板库](https://github.com/VoltAgent/awesome-design-md/tree/main/design-md)。 博客优先沿用现有视觉语言、阅读排版与浅深色规则；局部调整只借鉴本次需要的设计元素。
