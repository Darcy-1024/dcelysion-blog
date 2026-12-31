# 架构与浏览器行为参考

仅在任务涉及相应模块时阅读相关小节。路径以仓库根目录为基准，当前代码与配置是事实来源。

## 1. 项目概览

DcElysion 是一个配置驱动的个人博客/内容站点，当前核心技术栈为：

- Astro 7：文件路由、内容集合、服务端/构建期渲染和页面外壳。
- Svelte 5：搜索、显示设置、动态流、番剧与 VNDB 列表等需要持续状态的交互岛。
- TypeScript：配置、工具函数与数据模型。
- Tailwind CSS 4 + 原生 CSS（Design Tokens）：工具类、语义主题变量和各功能样式（已彻底清退 Stylus）。
- Swup：在多个固定容器之间执行局部页面切换；站点并非只依赖传统整页加载。
- Astro Content Collections：管理文章、特殊页面和动态内容。
- Remark/Rehype：扩展 Markdown，处理阅读时间、图片网格、数学、Mermaid、PlantUML、指令、外链等。
- Pagefind：生产构建后的静态全文搜索索引。

项目默认生成静态站点到 `dist/`。设置 `CF_WORKERS` 时，`astro.config.mjs` 会启用 Cloudflare adapter；仓库同时保留 Vercel 和 Cloudflare Workers 部署配置。

## 2. 总体数据流

```text
src/config/* ───────────────┐
src/content/* ── Content API ├─> src/pages/* ─> MainGridLayout ─> Layout ─> HTML
public/ 与 src/assets/* ────┘          │               │
                                       │               ├─> 全局功能、主题、分析、音乐
                                       └─> Astro 组件 + Svelte 交互岛

Markdown/MDX
  -> content.config.ts 校验
  -> astro.config.mjs 中的 remark/rehype 管线
  -> 页面 render(entry)
  -> Markdown.astro / 文章页呈现

pnpm build（见 scripts/build/index.ts 与 build.md）
  -> prepare：校验媒体快照 -> 生成 GitHub 卡片缓存 -> 生成 LQIP 数据
  -> compile：Astro 构建
  -> optimize：裁剪未使用的 Pio 资源 -> 本地字体子集化 -> 压缩内联脚本
  -> pagefind：建立 dist 搜索索引
  -> validate：字体体积门禁 -> 隐私与加密脱敏检查
  -> prepare-sites / finalize-release：生成 Sites 入口 -> 按条件打包公开 Release 产物
```

## 3. 根目录结构

| 路径 | 职责 | 修改提示 |
| --- | --- | --- |
| `src/` | 站点源代码和内容 | 绝大多数功能修改发生在这里 |
| `admin/` | 独立可视化管理后台（Svelte 5 + Node.js + PostgreSQL） | 与 `src/config/contracts/` 共享配置契约；不随公开静态站发布 |
| `.agents/skills/` | 仓库级 Agent 工作流技能 | 动态发布入口见 `.agents/skills/publish-dynamic/SKILL.md` |
| `public/` | 原样复制并按根路径访问的静态资源 | Pio 模型、第三方脚本及媒体本地副本等放在这里；线上分发见媒体约定 |
| `scripts/` | 内容脚手架、外源同步、媒体维护和构建/校验脚本 | 注意部分脚本会改写受版本控制的生成数据 |
| `deploy/` | 腾讯云服务器、GitHub Actions Builder 与双源路由运维配置 | 包含现行服务模板、同步脚本与历史归档 |
| `tests/` | Playwright 端到端测试（`tests/e2e/`） | 使用 `playwright.e2e.config.ts` 运行 |
| `workers/` | 独立 Cloudflare Worker | 包含 Twikoo 反向代理与 Sites 静态资源入口，不属于 Astro 页面代码 |
| `docs/` | 架构/运维参考文档、代码组说明、页面截图与历史计划/审查归档 | 不参与站点运行时；总索引见 `docs/README.md` |
| `astro.config.mjs` | Astro 集成、Markdown 管线、Swup、字体、图片和 Vite 配置 | Markdown/构建行为的首要入口 |
| `src/content.config.ts` | 内容集合与 frontmatter schema | 新增字段时必须先更新这里 |
| `package.json` / `pnpm-workspace.yaml` | 命令、依赖、pnpm 版本与构建脚本许可的事实来源 | 使用 `pnpm`，不要生成其他锁文件 |
| `biome.json` | 格式化和静态检查规则 | CSS 被排除，Astro/Svelte 有局部放宽 |
| `tsconfig.json` | TypeScript 与路径别名 | 优先使用既有别名 |
| `vercel.json` / `wrangler.jsonc` / `edgeone.json` | 各托管平台部署与响应头配置 | 不要把密钥写入仓库 |
| `playwright.config.ts` / `playwright.e2e.config.ts` | 代码组与全站 E2E 测试配置 | 分别由 `test:code-groups` 与 `test:e2e` 使用 |
| `dist/`, `.astro/`, `node_modules/` | 构建产物、生成类型和依赖 | 不手工编辑，且不提交 |

## 4. `src/` 模块边界

### `src/pages/`：路由与页面编排

页面文件负责读取内容/配置、准备页面级数据并组装组件。可复用逻辑应下沉到 `components` 或 `utils`，不要继续扩大大型页面文件。

主要路由：

| 路由文件 | 输出/职责 |
| --- | --- |
| `[...page].astro` | 首页和分页文章列表；使用 Astro `paginate` |
| `posts/[...slug].astro` | 文章静态路径、正文渲染、前后篇、推荐、加密、评论、分享与结构化数据 |
| `about.astro`, `friends.astro`, `guestbook.astro`, `sponsor.astro` | 从 `spec` 集合或配置读取固定内容，组合友链/赞赏/评论 |
| `now.astro` | 「此刻」近况便笺页（不受 `pageRegistry` 开关控制，数据来自 `src/data/now.ts` 与 `desk.now`） |
| `music.astro` | 「我的歌单」沉浸式全屏播放页（AMLL 逐字/TTML 歌词、WebGL 流体背景与线路切换） |
| `footprint.astro` | 「年度足迹」静态聚合页（年度文章、动态、ACGN 离线快照与馆藏统计） |
| `circle.astro` | 「朋友圈」友链订阅聚合页（消费 `src/data/external/circle.json` 或双源 JSON） |
| `projects/index.astro`, `projects/[slug].astro` | 个人作品集列表与详情页（读取 `projects` 内容集合） |
| `archive.astro`, `categories/index.astro`, `tags/index.astro` | 从文章集合派生的归档、分类和标签聚合页 |
| `series/index.astro`, `series/[slug].astro` | 已接入 `pageRegistry.ts`，按文章 `series` / `seriesOrder` 生成系列总览页与专题详情页 |
| `search.astro` | 挂载 Pagefind 驱动的 `AdvancedSearch.svelte` |
| `dynamic/index.astro` | 动态流页面；数据来自本地 JSON API 或外部接口 |
| `dynamic/[...slug].astro` | 公开本地动态详情页，按固定 ID 生成，草稿不生成；复用图库、点赞、评论和按需分享海报 |
| `dynamic/comments.astro` | 动态内嵌评论 iframe 页面及跨窗口主题/高度通信 |
| `auth/waline.astro` | 同源 Waline 评论与点赞登录页（`waline-auth-page.ts`） |
| `gallery/index.astro`, `gallery/[album].astro`, `gallery/automatic.json.ts` | 配置驱动的相册列表、相册详情及自动聚合相册 JSON |
| `bilibili.astro`, `bangumi.astro`, `myanimelist.astro`, `vndb.astro` | 读取本地外源快照并挂载 Svelte 列表；页面和交互组件不请求外源 API |
| `booknav.astro` | 从 `booknavConfig` 生成书签导航页 |
| `rss.astro`, `rss.xml.ts`, `atom.astro`, `atom.xml.ts` | RSS / Atom 说明页与经过渲染/清理的订阅源 |
| `llms.txt.ts`, `llms-full.txt.ts` | 构建期预渲染的机器可读站点索引与全文汇编（排除草稿与加密正文） |
| `og/[...slug].ts` | 使用 Takumi 静态生成文章 OG 图片 |
| `api/allPostMeta.json.ts`, `api/dynamic.json.ts`, `assets/data/music-data.[hash].json.ts` | 文章元数据、动态流 JSON 与带内容哈希的歌单数据端点 |
| `robots.txt.ts`, `site.webmanifest.ts`, `404.astro` | 爬虫规则、Web Manifest 与错误页 |

`siteConfig.pages` 由 `src/config/pageRegistry.ts` 统一声明，控制 `series`、`friends`、`circle`、`projects`、`sponsor`、`guestbook`、`bilibili`、`bangumi`、`vndb`、`mal`、`gallery`、`dynamic`、`music`、`footprint`、`booknav` 等受管页面是否开放。关闭的页面通过 `isRouteEnabled()` 自动联动路由守卫重定向 `/404/`、导航栏 `pageKey` 过滤、sitemap 过滤与 FAB 路由解析。

本地动态正文经 `rehype-dynamic-image-source` 标记本地图片，再由 `DynamicContent.astro` 在服务端把原图请求替换为最大 960px 的响应式预览，保留正文和图片顺序。图库网格、缩略图及页内查看使用预览，仅显式打开 Fancybox 时读取原图；未知远程图保持原样。这样避免多张手机照片同时以完整分辨率解码。

`FancyboxManager.astro` 的初始化不等待 SVG 网络预处理。SVG 尺寸修正只在灯箱附加对应 slide（包括灯箱相邻预加载 slide）时执行，不替换正文图片或链接；普通图片仍同步交给媒体选路加载。每个灯箱实例单独缓存 SVG blob，关闭或 Swup 切页时撤销并使迟到结果失效；SVG 处理失败回退原媒体 URL。

### `src/layouts/`：页面骨架

- `Layout.astro` 是最底层 HTML 外壳，负责 `<head>`、SEO、favicon、全局 CSS、字体、分析服务、主题初始化、全局音乐/特效、Swup 生命周期和通用浏览器增强。
- `MainGridLayout.astro` 构建可变壁纸/横幅、导航栏、分类栏、主内容区、左右侧边栏、页脚、悬浮控件和看板娘。普通网格由 `resolveSidebarLayout()` 统一计算输入变量，SSR 写到 `#main-grid`，Swup 换页时更新同一组变量；`layout-base.css` 按 768/1280 断点消费。沉浸阅读以 `body` 状态类提供独立的生效列、正文列号和间距变量，沿用同一网格消费规则；1024px 是进入资格，1200px 是目录由浮层转为 sticky 双列的断点。退出后撤销状态类，即恢复当前普通输入变量。

首页、相册、动态等非文章页面使用内容区与右侧单栏，外层内容宽度限制为 `min(var(--page-width), 80rem)`，避免单侧栏下内容过宽；该限制由 `layout-base.css` 的 `body:not([data-page-kind="post"])` 选择器随 Swup 页面类型属性切换生效。复用常驻逻辑左栏的作者卡和音乐，在两者之间显示最新动态；其他模块在非文章页面隐藏。其中 Profile 在首页（含分页）及关于/友链/留言板保持完整大卡（`full`），其余子页与文章页统一切换为紧凑小横卡（`compact`：头像、名称和签名），为最新动态与音乐播放器留出首屏空间。SSR 与 `grid-layout-utils.ts` 根据页面路径同步布局、组件可见性和 Profile 变体，不移动侧栏 DOM，保留播放器状态。

非全宽顶部栏在非文章页共用上述 `80rem` 宽度上限，桌面端与内容区两侧对齐；同样由 `Layout.astro` / `MainGridLayout.astro` 同步的 `body[data-page-kind]` 随 Swup 切换恢复文章页宽度。`navbar.widthFull` 和移动端原有边距不变。

顶部栏按自身容器宽度逐级收起控件：小于 `76rem` 时搜索框改为图标入口，小于 `70rem` 时菜单改为抽屉入口；桌面搜索框聚焦不再扩宽。窄手机同步缩小字标，为右侧按钮保留空间。

侧栏顶部组通过 `.sidebar-top:has(> .card-base:not(.hidden))` 保留与吸顶组的 1rem 间隔，全隐藏时不留空位；不再按 `offsetHeight` 增删组间距，避免窄屏隐藏后恢复宽屏时卡片贴合。顶部作者卡随文档滚动，仅下方 sticky 组吸顶。

普通站内页面优先使用 `MainGridLayout`；动态评论 iframe 使用独立轻量文档，保留评论样式、字体和主题同步，不挂载整站统计、音乐、特效或布局初始化。其高度以实际评论内容测量，父子消息去重，避免视口最小高度参与反馈；`body[data-no-swup]` 让评论链接不走整站局部导航。Swup 替换容器已收敛为 `#swup-container` 与 `#banner-overlay-container` 两处：`#banner-dim-container` 由 `#swup-container[data-banner-dim]` 在换页时同步，左右侧栏与 `#floating-toc-wrapper` 保持常驻 DOM（不因切页卸载音乐播放器或丢失侧栏状态），页面级生命周期监听收口至 `src/utils/page-lifecycle.ts` 与 `astro:page-load`。

### `src/components/`：按职责分组的 UI

- `ui/`：轻量原子组件层（`Callout.astro`、`ToggleSwitch.svelte` 等），统一消费 Design Tokens。
- `layout/`：Navbar、Footer、SideBar、PostCard、PostPage、PostMeta、CategoryBar、WallpaperSection 等站点结构组件。
- `common/`：按钮、下拉面板、图片/路由图片包装、点赞按钮、Markdown 包装、分页/跳转、TabGroup、通用 Widget 外壳。
- `controls/`：搜索、命令面板（`CommandPalette.svelte`）、模块化显示设置（`DisplaySettingsIntegrated.svelte` + `display-settings/`）、阅读轨（`ScrollRail.astro`）、移动端阅读胶囊（`MobileReadingCapsule.astro`）、归档热力图、返回顶部、悬浮目录和沉浸阅读等用户控制。
- `features/`：加密内容、Fancybox、KaTeX、代码组管理（`CodeGroupManager.astro`）、GitHub 卡片管理、媒体选路（`MediaRouting.astro`）、自动排版（`ArticleTypography.astro`）、字体、全局音乐与移动播放条、壁纸播放器、樱花、Live2D/Spine 等跨页面能力。
- `widget/`：由侧边栏配置选择和排序的资料、公告、日历、分类、标签、动态、音乐、统计、广告组件。
- `pages/`：只服务某个页面的组件；复杂页面按 `bilibili/`、`bangumi/`、`mal/`、`dynamic/`、`gallery/`、`vndb/`、`circle/`、`projects/` 再分组。
- `comment/`：评论选择器与 Artalk、Disqus、Giscus、Twikoo、Waline 适配。
- `analytics/`：Google Analytics、Microsoft Clarity、Umami、51la 接入。
- `misc/`：许可证、相关文章、关联动态、系列导航、友链申请生成器、文章落款/导读/底部动作条和分享海报等辅助功能。

选择组件类型时：静态输出和轻量 DOM 增强优先 `.astro`；确实需要响应式状态与生命周期时才使用 `.svelte`，并在调用处明确 `client:*` 指令。避免把可在构建期完成的工作发送到浏览器。

### `src/config/` 与 `src/types/`：配置驱动层

`src/config/index.ts` 是统一出口，业务代码优先从 `@/config` 导入。配置层同时包含契约校验与合并（`contracts/`）、受管 JSON 清单与适配器（`manifests/`、`manifest-adapters.ts`）、受管页面单一真相源（`pageRegistry.ts`）、统一悬浮控制（`fabConfig.ts`）、品牌与印章（`brand.ts`、`seals.ts`）以及外源账号（`externalSources.ts`）和各功能配置模块（详见 [src/config/README.md](../../src/config/README.md)）。

规则：

1. 配置对象应满足 `src/types/` 中对应类型。
2. 改配置结构时同时修改类型、默认配置和所有读取方。
3. 新的公共配置应从 `src/config/index.ts` 导出；公共类型经 `src/types/config.ts` 或 config barrel 导出。
4. 页面开关属于 `siteConfig.pages`，具体页面行为属于该功能自己的配置文件。
5. API key、token、评论服务密钥等敏感值不得硬编码提交；使用部署平台环境变量。

### `src/content/`：内容源

集合在 `src/content.config.ts` 中定义：

- `posts/`：支持 `.md` 和 `.mdx`。必填 `title`、`published`；常用可选字段含 `updated`、`draft`、`description`、`summary`、`image`、`tags`、`category`、`series`、`seriesOrder`、`lang`、`pinned`、`author`、`sourceLink`、`licenseName`、`licenseUrl`、`comment`、`encrypted`、`password`、`passwordHint`、`colophon`、`aiUsage`、`contentKind`、`spoiler`、`writingStatus`、`typography`、`outdated`、`outdatedThreshold`、`llmExclude`、`sourceDynamics`、`related`、`recommend`。同名 `series` 的文章会按 `seriesOrder` 排序；`prev*`/`next*` 是内部字段，由 `getSortedPosts()` 注入，不应在文章里手填。
- `dynamic/`：仅 `.md`，必填 `published`，可用 `draft`、`pinned`、`location`、`topics`、`refs`。
- `projects/`：支持 `.md` 和 `.mdx`，用于 `/projects/` 作品集展示与详情页，包含 `title`、`summary`、`cardImage`、`order`、`link`、`status`、`typography`、`colophon` 等字段。
- `spec/`：about、friends、guestbook 等固定页面正文，schema 当前不接受自定义 frontmatter 字段。

生产环境会过滤 `draft: true`，开发环境会显示草稿。LLM 文本导出始终排除草稿和加密文章，`llmExclude` 只排除全文汇编。文章排序为“置顶优先，再按发布时间倒序”。文章 ID/相对路径决定 URL；处理 URL 时使用 `url-utils.ts`，不要手工拼接 base path。

同步上游时，上游新增、移动或更新的教学、指南和功能示例文章必须默认保持 `draft: true`；即使上游 frontmatter 未填写 `draft` 或设为 `false`，合并后也要改为草稿。只有用户明确要求公开时才能改为 `draft: false`。个人正式文章不属于此默认规则。

内容资源的选择：

- 与文章一起维护、需要 Astro 处理的图片可放在文章目录或 `src/assets/`。
- 必须以稳定根路径原样访问、体积较大或由外部库读取的资源放 `public/`。
- 相册由 `galleryConfig.ts` 声明元数据，并在构建期从 `public/gallery/<album-id>/` 扫描本地副本；可用 `cover.*`、`urls.txt` 和可选密码。设置 `assetBaseUrl` 后，本地图片映射为 R2 URL，第三方 `urls.txt` 外链保持原样。

### 加密文章与公开元数据

- `encrypted` 经内容 schema 校验后是唯一文章锁定状态。构建端用 Web Crypto 将正文 HTML 加密为 `v2.<base64(salt16 | iv12 | ciphertextAndTag)>`；PBKDF2-SHA-256 固定 310,000 次，AES-256-GCM 使用随机 16 字节 salt、12 字节 IV 和 128-bit tag。AAD 为 UTF-8 `dcelysion:post:v2:<canonical-id>`，ID 由路由 slug 解码、去首尾斜线、trim 并转小写；共享组件给相册 ID 加独立 `gallery/` 前缀。浏览器从当前路由推导 ID，跨文章搬运密文不能解锁；改 slug 后重新构建，不兼容旧格式密文。
- 浏览器只收到密文、公开提示和路由前缀，不水合或存储密码；含密码原文的提示不输出。解锁仍派发 `password:decrypted`。标题、封面、标签、分类和日期是公开元数据；加密文章对列表、系列、Wiki 卡片、Feed、元数据接口和 OG 图片投影空描述，详情页的布局、横幅和结构化数据使用固定锁定提示。目录、字数、阅读时长和 Pagefind 正文/标题索引不从密文前的正文生成公开输出。推荐排除加密文章，`allPostMeta.json` 仍用布尔 `password` 表达锁定状态。
- 此机制保护静态页面里的正文 HTML，不替代访问控制。源码仓库权限、已发布的历史产物及可按独立 URL 访问的媒体不会随 HTML 加密；不要将秘密放在公开元数据、明文提示或公开媒体中。

### Umami 统计链路

- **采集**：正式域名加载 `stats.dcelysion.cn/script.js`，通过 `/api/send` 发送事件。**私有查询**：后台按原有鉴权访问 Umami，浏览器和公开 Nginx 入口不开放 `/api/websites/*`，也不接收查询凭据。
- **公开快照**：腾讯部署模板每五分钟通过回环 Umami 3.4.0 查询全站 PV，并用 `metrics/expanded` 的 `limit` / `offset` 读完分路径结果。只保留正式发布的 `/api/allPostMeta.json` 中标记未加密的规范文章路径，原子替换 `{ version: 1, generatedAt, sitePageviews, postPageviews }`，失败保留旧文件。不公开访客、会话、查询字符串或原始排行。
- 模板使用系统账户 `umami-public-stats`，从 root 管理的 `/opt/dcelysion-umami/public-stats.env` 读取仅具查询权限的 `UMAMI_PUBLIC_STATS_API_KEY` 与 `UMAMI_PUBLIC_STATS_WEBSITE_ID`；脚本装在同目录并需账户可读，Node 入口为 `/usr/bin/node`。systemd 管理 `/var/lib/umami-public-stats`，Nginx 仅映射 `/public-stats.json` 到该文件，允许 GET/HEAD，跨域限 `https://blog.dcelysion.cn`。部署模板、启用 timer 和开启前台 URL 均是独立的上线操作。
- `umamiAnalytics.publicStatsUrl` 默认留空，不发快照请求、不改变原有阅读量展示。配置后，侧栏显示全站 PV，公开文章详情用 Umami PV 替代原评论系统计数。内存和 `localStorage` 按版本及 URL 共用五分钟 TTL，从存储回填时不续期；存储不可用时仅用内存，失败不缓存。桌面、移动与文章组件共用同 URL 的在途请求。`onBeforeSwap` 使旧读取失效，`onPageLoad` 重绑当前视图；真实零显示 0、路径缺失显示短横线、请求失败显示本地化错误。

### `src/plugins/`：Markdown AST 扩展

插件在 `astro.config.mjs` 中按顺序组成处理管线。Remark 阶段包括告示块兼容、数学、阅读时间、图片网格、摘要、Wiki 链接（`remarkWikiLink`）、代码组预处理、指令（含 `:spoiler[内容]` 防剧透文本与媒体嵌入）、section、Mermaid 和 PlantUML；Rehype 阶段包括 KaTeX、callout、代码组（`rehypeCodeGroup`）、slug、动态表情（`rehypeDynamicEmoji`）、图表渲染与缩放/放大预览/一键下载（`rehype-diagram-panzoom`）、单图宽度指令与自动图题（`rehype-figure` 支持 `![说明 w-60%](url "图题")`）、媒体选路重写（`rehypeMediaRouting`）、图片 referrer policy、外链、邮件保护、GitHub 卡片和标题锚点。

修改插件时必须考虑 AST 前后顺序，并至少用覆盖该语法的 Markdown 页面执行完整构建。插件相关浏览器脚本也在此目录中，不能只验证服务端转换结果。

### 其他源码目录

- `src/utils/`：无 UI 的共享逻辑。重点包括内容查询/推荐、日期、URL、图片/LQIP（含 Tonal Bloom 辉光占位）、壁纸自动取色（`wallpaper-accent.ts`）、布局响应式、导航、设置持久化、目录、动态/Memos、书签导航、Bilibili、MyAnimeList、VNDB、NSFW 处理、GitHub 卡片和加密。
- `src/components/ui/`：轻量 Atomic Design 原子组件层，遵循“零 JS 展示走 `.astro`（`Button`、`Badge`、`Card`、`Callout`）、有持续交互状态走 `.svelte`（`ToggleSwitch`）”的边界，统一消费 Design Tokens。
- `src/styles/`：已彻底清退 Stylus。`tokens.css` 是 Design Tokens 单一真相源（OKLCH `--hue`、浅/深色及半透明壁纸叠层对比度语义变量）；`main.css` 为全局入口并通过 Tailwind v4 `@theme inline` 单向消费；`markdown-extend.css` 管正文扩展样式；`body[data-page-kind]` 替代脆弱的 `body:has()` 选择器。
- `src/config/fabConfig.ts`：声明式统一 FAB 悬浮控制配置，复用 `pageRegistry.ts` 控制页面显隐，SSR 直出设备响应式类（0 CLS），关闭功能时零 DOM；回顶按钮内置滚动百分比进度环。
- `src/i18n/`：`i18nKey.ts` 定义键，`languages/*.ts` 提供语言字典，`translation.ts` 负责查找。新增用户可见文本时应补齐所有语言或提供明确回退。
- `src/data/`：构建期消费的静态数据与离线外源快照，包括 `now.ts`（`/now/` 页面数据）以及 `external/*.json`（Bangumi / VNDB / Bilibili / MAL / Circle 等离线快照）。
- `src/scripts/`：按需加载的浏览器端模块，涵盖音乐播放引擎（`music-manager.js`、`music-vinyl-page.ts`）、Waline 初始化/登录页/图片上传（`waline-init.ts`、`waline-login.ts`、`waline-auth-page.ts`、`waline-image-upload.ts`）等。
- `src/constants/`：站点常量、图标数据、LQIP、GitHub 卡片缓存和相册预览映射。`icons-data.json`、`lqips.json`、`github-card-data.json`、`gallery-previews.json` 是生成数据，不要无理由手改；其中相册预览映射由 `pnpm gallery-previews` 生成。
- `src/assets/`：由构建系统管理的图片等源码资源。
- `src/workers/`：浏览器 Web Worker；当前用于樱花效果计算，与根目录 `workers/` 的部署 Worker 不同。

### 文章自动排版

- 文章默认启用排版，frontmatter 可设置 `typography: false` 为单篇关闭。仅文章页把该值传给 `Markdown.astro`；不改写原始 Markdown，示例草稿保持草稿。
- `ArticleTypography.astro` 按需加载固定版本 `@tiqian/prose`，增强可支持的中文段落；页面不显示排版开关，加载失败或无 JavaScript 时仍显示原文。
- 排版增强会在初始化前排除居中、右对齐及末端对齐的段落，保留作者指定的结束语与署名位置。
- 自定义元素管理 Swup 换页与解密插入的连接/清理；库负责字体、容器尺寸变化后的重排。代码、表格、公式及不支持的富文本保留原生渲染，须验证目录、复制、查找和移动端。
- `markdown.css` 为中文文章提供显示层的中西文间距及严格断行，代码和公式排除。显式关闭排版的文章不加载排版引擎；暂不使用构建期预排。

## 5. 浏览器端与 Swup 生命周期

这是本项目最容易引入回归的区域。Swup 会替换多个内容容器，但某些全局组件和 `window` 状态会跨导航保留。

- 初始化逻辑不能只依赖 `DOMContentLoaded`；根据组件所在容器处理 `astro:page-load`、Swup 事件或项目自定义的 `firefly:page:loaded`。
- 重复进入页面时必须避免重复绑定监听器、重复创建播放器/观察器或重复注册自定义元素。
- 长生命周期功能应提供清理逻辑。Svelte 使用挂载清理函数；原生脚本保存 handler 引用后在换页/卸载时移除。
- 全局状态已有约定，如 `window.__fireflyMusic`、`window.__allPostMetaCache`；新增全局变量前先搜索现有命名和类型声明。

点赞与 Waline 评论共用 `WALINE_USER` 身份。`content-like-auth.ts` 在点赞登录成功、凭证失效清理时同步评论状态；`waline-init.ts` 在首次挂载及 Swup 重建时恢复当前身份。固定版本 Waline 3.15.2 的响应式身份只监听 `localStorage`，临时登录也需通过该存储区域的合成 `storage` 事件传入内存，原始凭证仍留在 `sessionStorage`，不因此改成长久登录。升级 Waline/VueUse 时需复核此事件契约。
`waline-login.ts` 在评论挂载容器的捕获阶段接管固定版本的登录按钮，复用点赞的独立登录窗口及来源校验，避免手机端将评论 iframe 导航到登录页；销毁或更新评论实例时解绑并取消等待。同源登录页位于 `src/pages/auth/waline.astro`（`src/scripts/waline-auth-page.ts`）；评论图片上传由 `src/scripts/waline-image-upload.ts` 在前端压缩至 ≤ 2 MiB 后走 `/api/comment-image`。升级 Waline 时须核对登录按钮选择器，提交、预览等按钮继续使用原处理流程。
- 主题、壁纸、布局、目录和音乐通过 CustomEvent 协作。修改事件名或 payload 时必须同步全部发送方和接收方。
- 新增页面级脚本要验证：首次直达、站内进入、离开后再次进入、前进/后退、移动端尺寸变化。

## 6. 样式与响应式布局

- Tailwind 4 从 `src/styles/main.css` 引入，项目大量使用 CSS 变量和自定义 utility。
- Biome 不格式化 CSS；修改 CSS 时保持相邻文件现有风格。
- 站点布局不仅有常规断点，还受左右/双侧边栏、平板侧边栏、文章页隐藏侧栏、壁纸模式与用户显示设置影响。
- 修改网格时先查看 `responsive-utils.ts`、`MainGridLayout.astro` 和 `sidebarConfig.ts`，不要只改一个 class。
- 通用颜色与圆角优先复用 `--primary`、`--page-bg`、`--card-bg`、`--radius-*` 等现有变量，避免写死主题颜色。
- 视觉修改应检查本次变更实际影响的桌面/移动端、明暗主题、普通整页加载与 Swup 导航组合。全局布局或生命周期修改应覆盖完整组合；局部改动可缩小范围，有影响结论的未覆盖项时在交付中说明。
- `SideBar.astro` 的 `isMobileBottom` 分支会独立渲染移动端底部组件，且 `widget-non-post-only` 等样式可能覆盖 Tailwind `hidden`；移动端隐藏侧栏组件应从该分支源头移除（零 DOM），而非仅叠隐藏类。
- 带 `overflow-y: auto` 的抽屉/浮层容器内避免对子行使用负横向外边距（`-mx-*`），否则会隐式触发横向滚动条撑大底部留白；首尾按钮对齐改用单侧 padding + `overflow-x: hidden`。
- 毛玻璃浮层的全屏遮罩宜保持轻暗角与适度虚化（如 `rgba(0,0,0,0.22)` + `blur(6px)`），避免过重暗幕导致前景玻璃发灰失透。
- 浮层与弹出面板优先与触发入口保持空间连贯（同侧展开），材质、圆角与四边留白对齐现有 `.float-panel` 玻璃体系；避免在卡片内硬塞破坏构图对称的冗余顶栏，常驻状态条（如迷你播放器）遵循显式关闭原则，出现后不因状态暂停而自动消失。
- 同时用于窄侧栏、顶栏下拉和移动端浮层的复用组件，优先用原生 CSS 容器查询（`container-type: inline-size` + `clamp(..., cqi, ...)`）按容器宽度比例调整间距与尺寸；移动端顶部或底部浮层已承接的功能，避免在页面底部侧栏折叠区重复渲染同一入口。

### 滚动性能约束

`src/utils/` 中与滚动绑定的逻辑均经 rAF 节流，移动端必须保持低开销，不要回退以下约束：

- `fullscreen-wallpaper-utils.ts`：Hero 全屏壁纸的标题淡出与模糊渐变。`--fullscreen-blur` 按 **2px 步进量化**（值未变时跳过写入），最大模糊值 `--overlay-blur` 通过 `#wallpaper-wrapper` 的 `MutationObserver` 缓存而非每帧读取。禁止每帧调用 `getComputedStyle` 或连续改写全屏 `filter: blur()`，避免移动端整屏重复光栅化。
- `grid-layout-utils.ts`：`updateSidebarStickySpacing()` 位于滚动路径上，**禁止读取触发布局回流的属性**（如 `offsetHeight`）。侧栏顶部容器可见性（`hasVisibleTop`）由仅在初始化与换页时执行的 `refreshSidebarStickyState()` 缓存。
- 全屏模糊渐变可通过 `backgroundWallpaper.fullscreen.blurRamp.enable.{desktop,mobile}` 按设备开关；关闭时对应设备不应用全屏模糊，并隐藏显示设置面板中的模糊滑块。

### 路径别名（`tsconfig.json`）

`@components/*`, `@assets/*`, `@constants/*`, `@utils/*`, `@i18n/*`, `@layouts/*` → `./src/<dir>/*`；`@/*` → `./src/*`

## 代码风格与校验

- **Biome**：使用 Tab 缩进、双引号与推荐 Lint 规则；对 `.svelte` / `.astro` / `.vue` 放宽了部分规则（`useConst`、`useImportType`、`noUnusedVariables`、`noUnusedImports` 关闭）。
- `pnpm lint` / `pnpm format` 会对 `./src` 与 `./scripts` 全目录写入；局部只读检查优先使用 `pnpm exec biome check <file>`。
- `scripts/subset-font.d.ts` 是无类型包 `subset-font` 的手写环境声明。
- 提交规范：**Conventional Commits**（`feat:`、`fix:`、`chore:` 等）。
