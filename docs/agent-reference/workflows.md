# 内容、功能与文档维护参考

仅选择本次任务对应的流程；步骤是实现提示，已有实现可复用。路径以仓库根目录为基准。

## 常见修改路径

### 新增文章或内容字段

1. 用 `pnpm new-post` 创建文章，或按 `content.config.ts` schema 手工添加。
2. 新字段先更新 schema 和数据类型，再更新消费组件。
3. 检查列表卡片、文章详情、RSS、OG、搜索/API 是否也需要该字段。
4. 参与内容处理的本地图片变更后运行完整构建并检查 `src/constants/lqips.json` 差异。LQIP 按图片内容 SHA-256 与算法版本（`LQIP_CACHE_VERSION`）缓存，同路径替换图片会自动重算；仅在修改 `processImage` 算法时需要递增 `LQIP_CACHE_VERSION`（详见 [build.md](build.md#构建生成文件与外部依赖)）。
5. 文章文末落款由 `siteConfig.post.colophon` 统一控制：普通文章默认单印，`category` 命中 `pairCategories`（默认 `["公告"]`）的文章自动启用白文 + 朱文双印并置；单篇文章可用 frontmatter `colophon.stampPair: true / false` 显式覆写，或用 `colophon.secondaryStampImage` / `colophon.secondaryStampImageDark` 自定义第二印。
6. 维护作品集（`/projects/`）请编辑 `src/content/projects/`（按 `src/content.config.ts` 中 `projectsCollection` schema）；维护「此刻」（`/now/`）请修改 `src/data/now.ts` 或在独立后台「站点设置 → 此刻」中保存并发布。

### 新增或修改 Markdown 正文

1. 用站点的 Markdown 渲染器或本地文章页检查整篇正文的加粗效果。`**` 的开闭取决于内外相邻字符。中文标点或行内代码反引号贴着边界时，可能导致定界符原样显示。
2. 对确认漏解析且原意为加粗的片段，仅把对应的 `**` 换成 `<strong>…</strong>`。例如将 `完成了**“正面对撞”**。` 改为 `完成了<strong>“正面对撞”</strong>。`。保留文字、标点、空格、行内代码和加粗范围。
3. 复核生成的 `<strong>` 与可见正文。代码示例、转义后有意显示的星号照常保留。排查同类问题时，按本次范围扫描渲染结果并逐处确认。若本次包含部署，在线上文章页复核修正片段。

### 通过 Agent 发布动态

使用仓库 `.agents/skills/publish-dynamic/SKILL.md`。正文、附件和本地验证要求在该 Skill 维护；Git 与 Sites 的授权边界在根目录 AGENTS.md 维护。

### 新增或维护友链（含朋友圈订阅源）

1. 在 `src/config/friendsConfig.ts` 新增或启用友链时，若对方未主动提供 `feed` 地址，Agent 应按以下顺序自动探测与处理：
   - **优先探测隐藏 Feed**：抓取对方首页 `<link rel="alternate" type="application/rss+xml|application/atom+xml">`，或探测常见路径（`/rss.xml`、`/atom.xml`、`/feed.xml`、`/index.xml`、`/feed/`、`/rss/`）；找到有效 XML 订阅源后直接回填到 `friendsConfig.ts` 的 `feed` 字段，避免后续同步重复猜测。
   - **无 RSS 但有 Sitemap**：记录其 `/sitemap-index.xml` 或 `/sitemap.xml`；仅当确有需要收录该站点文章时，再按需为 `scripts/sync-circle.ts` 扩展轻量 Sitemap + `<meta>` 兜底，不为单个站点编写易碎的 CSS 选择器爬虫。
   - **第三方同步源**：若对方在 GitHub / 掘金 / 知乎 / B站等平台同步发文，可按需使用稳定可用的 RSSHub 路由作为 `feed`。
   - **彻底无源**：保持 `feed` 留空，由 `scripts/sync-circle.ts` 自动跳过，仅在 `/friends/` 正常展示友链。
2. 每次新增或启用友链时，Agent 须主动核算 `weight`，无需用户另行提醒。口径为公开文章数 + 公开动态数；同一内容按规范链接只计一次，不计归档、分类、标签等索引页。优先用 `pnpm sync:friend-weights --friends <仅含该站点的配置 JSON> --out <临时输出路径>` 本地试算（不上传，不覆盖正式快照），仅将 `source: "live"` 作为脚本实测结果。默认探测不支持对方站点时，改用对方公开归档、Sitemap、RSS 或动态列表核对并回填本地基准值；不能可靠核算时应报告缺项，不把占位值或回退值当作实测值。交付时说明权重和来源。
3. 更新 `friendsConfig.ts` 后，若朋友圈（`pageRegistry.circle`）处于启用状态，运行 `pnpm sync:circle` 刷新本地快照 `src/data/external/circle.json` 并确认抓取统计正常。
4. 生产同步时，将服务器 `/opt/dcelysion-circle` 更新到目标 SHA 并按锁文件安装依赖（权重脚本需要开发依赖 `sitemap`）；CI 通过 GitHub `vars` 注入 `PUBLIC_CIRCLE_R2_URL`、`PUBLIC_CIRCLE_TENCENT_URL`、`PUBLIC_FRIEND_WEIGHTS_R2_URL` 和 `PUBLIC_FRIEND_WEIGHTS_TENCENT_URL`；两项 systemd 服务以 `dc-circle-sync` 非 root 账户运行，启用前需创建该用户和同名组，并配置各自必需的环境文件。

### 新增普通页面

1. 在 `src/pages/` 建路由，默认用 `MainGridLayout`。
2. 页面专属 UI 放 `src/components/pages/<feature>/`，共享 UI 放合适的通用域。
3. 若页面可关闭，在 `src/config/pageRegistry.ts` 声明，检查页面守卫、导航、Sitemap 与 FAB 是否正确使用派生配置。
4. 新文案进入 i18n；新增样式从全局入口或页面明确引入。

### 新增侧边栏 Widget

1. 在 `src/components/widget/` 实现组件。
2. 扩展 `WidgetComponentType` 和对应配置类型。
3. 更新 `SideBar.astro` 的组件映射/渲染分支。
4. 在 `sidebarConfig.ts` 配置位置、顺序和响应式行为。

### 新增交互功能

1. 先判断 Astro + 少量原生脚本是否足够；需要持久状态再用 Svelte。
2. 确认脚本所在区域是否会被 Swup 替换。
3. 实现重复初始化保护和清理。
4. 检查键盘操作、ARIA、焦点、减弱动画和移动端交互。

### 修改 Markdown 能力

1. 确定修改属于 Remark（Markdown AST）还是 Rehype（HTML AST）。
2. 在 `src/plugins/` 实现，并在 `astro.config.mjs` 的正确顺序注册。
3. 添加或更新一篇示例内容用于人工回归。
4. 验证文章页、RSS、安全清理、加密内容解锁后的二次初始化。

## 文档同步维护

实现、配置、目录和工作流变化时，先判断哪些现行文档会因此失真，并在同一任务更新。以当前源码、`package.json` 和配置契约为事实来源，搜索受影响的名称、入口和链接，复核实际差异。

### 知识归属与生命周期

| 类别 | 归属与更新时机 |
| --- | --- |
| 现行规范 | [AGENTS.md](../../AGENTS.md)维护协作边界和架构不变量，[CLAUDE.md](../../CLAUDE.md)共享同一入口。配置与接口约束以代码和 schema 为准，工程文档解释跨模块约定及修改影响。 |
| 操作指南 | 当前命令、构建验证、发布和回退步骤放在对应[工程专题](../README.md)、[后台手册](../../admin/README.md)或服务目录。操作入口或条件变化时更新，由索引链接到实际维护位置。 |
| 长期参考 | 比较、调研和外部案例留在相应参考文档，记录适用范围。已经落地的约定写入现行专题。 |
| 历史归档 | 计划结项、回执完成、阶段限制解除或方案被替换后，保留日期、当时状态和实际证据，移入[归档索引](../archive/README.md)下对应分类。现行指南只保留仍有效的结论及按需追溯的链接。 |

仍生效的临时例外留在对应操作指南，记录适用场景、替代步骤、验收方式和恢复条件。恢复条件满足后，在同一次变更恢复标准步骤并核验，随后将过程和结果归档。

### 改动与文档影响

| 实际改动 | 检查的文档 |
| --- | --- |
| 协作、授权或跨任务边界 | [AGENTS.md](../../AGENTS.md)和受影响的专题入口 |
| 面向用户的功能、安装、配置、命令、部署或内容写法 | [README.md](../../README.md)与[README.en.md](../../README.en.md)对应章节。已介绍页面的布局、外观或交互变化，同时更新受影响的实际截图。无法可靠翻译时先更新默认语言，并在交付中列明遗漏译文。 |
| 配置文件、字段、类型、开关或示例 | [配置目录说明](../../src/config/README.md)与使用方说明 |
| 组件分层、目录职责、共享接口或生命周期 | [组件目录说明](../../src/components/README.md)和[架构参考](architecture.md)对应段落。普通组件增删、重命名和局部实现调整只在现有文档事实变化时更新。 |
| 公开语法、frontmatter、Markdown 插件或 API 契约 | 功能专题、示例和相关代码注释 |
| 前台媒体 URL、选路、播放、相册或公开资格 | [媒体与 R2 约定](media.md)及受影响的配置和产物契约 |
| COS 同步、CDN 规则、公开分发快照或运维验收 | [腾讯云 COS 与 CDN 媒体运维](../../deploy/tencent/media-routing.md)与受影响的[服务运维](../../deploy/tencent/README.md) |
| 独立后台操作、数据边界或发布机制 | [后台手册](../../admin/README.md)、[后台架构](../../admin/docs/architecture.md)或[后台发布与运维](../../admin/docs/publishing.md)的对应章节 |
| 目录迁移或功能下线 | 搜索旧路径、命令及功能名，更新现行索引、链接、配置示例和流程，保留历史状态及证据并更新[归档索引](../archive/README.md)。 |
| 构建、发布、脚本入口或操作风险 | [构建与验证](build.md)、[部署与发布核验](deploy.md)或[脚本索引](../../scripts/README.md)的受影响项目 |

工程文档调整后运行 `pnpm check:docs` 检查本地工程文档，再人工核对说明是否符合代码、权限边界与实际流程。交付时说明与本次改动直接相关的文档变更。
