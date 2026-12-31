# 内容、功能与文档维护参考

仅选择本次任务对应的流程；步骤是实现提示，已有实现可复用。路径以仓库根目录为基准。

## 8. 常见修改路径

### 新增文章或内容字段

1. 用 `pnpm new-post` 创建文章，或按 `content.config.ts` schema 手工添加。
2. 新字段先更新 schema 和数据类型，再更新消费组件。
3. 检查列表卡片、文章详情、RSS、OG、搜索/API 是否也需要该字段。
4. 参与内容处理的本地图片变更后运行完整构建并检查 `src/constants/lqips.json` 差异。LQIP 按图片内容 SHA-256 与算法版本（`LQIP_CACHE_VERSION`）缓存，同路径替换图片会自动重算；仅在修改 `processImage` 算法时需要递增 `LQIP_CACHE_VERSION`（详见 [build.md](build.md#7-构建生成文件与外部依赖)）。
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
3. 若页面可关闭，同步 `SiteConfig` 类型、`siteConfig.pages`、页面守卫、导航生成和 sitemap 过滤。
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

## 9. 文档同步维护

代码、配置、目录或工作流发生变化时，Agent 必须主动判断现有文档是否已经失真，并在同一任务中同步更新受影响的文档；不需要等待用户再次提醒。

重点检查范围：

- `AGENTS.md` 与 `docs/agent-reference/`：协作边界或参考入口改变时更新根文件；架构、命令和工作流细节改变时更新对应参考。
- `CLAUDE.md`：保持共享 AGENTS.md 的入口有效，无需重复架构或命令说明。
- `README.md` 与 `README.en.md`：面向使用者的功能、安装、配置、命令、部署方式或内容写法发生变化时同步更新；两种语言的事实信息应保持一致。
- `docs/README.*.md`（`zh-TW` / `ja` / `ko`）：当前保留为上游 Firefly 历史参考，DcElysion 文档维护以 `README.md` 与 `README.en.md` 为准。
- `src/config/README.md`：新增、删除或重命名配置文件、配置项、开关和示例时更新。
- `src/components/README.md`：新增、删除、移动组件或改变组件分组与职责时更新。
- 功能示例、文章示例和代码注释：公开语法、frontmatter、Markdown 扩展或 API 契约变化时更新。

执行规则：

1. 变更使文档事实失真时，搜索受影响名称的文档引用；纯措辞或局部实现调整不要求扫描全部文档。
2. 只同步与本次变更直接相关的内容，不借机大范围重写或翻译无关章节。
3. 文档描述以当前代码、`package.json` 和配置类型为事实来源；删除已经失效的说明，不保留“将来会实现”的推测。
4. 如果某份多语言文档无法可靠翻译，至少更新默认语言文档，并在交付说明中明确列出尚未同步的译文，不能静默遗漏。
5. 纯内部重构且不改变结构、行为、接口或操作方式时，可以不改用户文档，架构说明只在对应事实发生变化时更新。
6. 交付时说明同步修改了哪些文档；若判断无需修改，也应在内部完成文档影响检查。
