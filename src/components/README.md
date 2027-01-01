# Components 组件目录

页面路由在 [`src/pages/`](../pages/)，站点布局在 [`src/layouts/`](../layouts/)。本目录提供它们使用的 UI 和浏览器端功能。

| 目录 | 职责与入口 |
| --- | --- |
| [`ui/`](ui/) | 基础 UI，例如纯展示的 [`Callout.astro`](ui/Callout.astro) 和有交互状态的 [`ToggleSwitch.svelte`](ui/ToggleSwitch.svelte)。 |
| [`layout/`](layout/) | 导航、壁纸、侧栏和文章框架。顶部导航从 [`Navbar.astro`](layout/Navbar.astro) 和 [`HeaderTopRow.astro`](layout/HeaderTopRow.astro) 开始查找。 |
| [`controls/`](controls/) | 阅读、主题、导航搜索和浮动控件。[`FloatingControls.astro`](controls/FloatingControls.astro) 根据 [FAB 配置](../config/fabConfig.ts) 渲染操作。 |
| [`common/`](common/) | 跨功能复用的内容和媒体组件，例如 [`Markdown.astro`](common/Markdown.astro)、[`ImageWrapper.astro`](common/ImageWrapper.astro)。MDX 组件由 [`firefly-mdx.ts`](firefly-mdx.ts) 汇总。 |
| [`widget/`](widget/) | 由 [侧栏配置](../config/sidebarConfig.ts) 编排的卡片。动态卡片按数据来源选择构建时输出或按需水合。 |
| [`features/`](features/) | 跨页功能和管理器，例如负责播放状态的 [`MusicManager.astro`](features/MusicManager.astro) 和注入媒体选路的 [`MediaRouting.astro`](features/MediaRouting.astro)。 |
| [`pages/`](pages/) | 页面专属 UI，例如 [全文搜索](pages/AdvancedSearch.svelte)、[动态](pages/dynamic/) 和 [相册](pages/gallery/)。 |
| [`comment/`](comment/)、[`analytics/`](analytics/) | 评论服务和统计平台适配。 |
| [`misc/`](misc/) | 底部动作条、关联动态、海报和友链申请等辅助功能。 |

## 扩展规则

- 纯展示使用 `.astro`，轻量 DOM 增强可用 Astro 脚本，持续交互状态使用 `.svelte` 并按需声明 `client:*`。页面专属组件先放在 `pages/` 对应模块，出现跨页面复用需求时再提取。
- 优先复用 `ui/` 与 [`tokens.css`](../styles/tokens.css) 的语义变量。图标沿用离线集合 [`icons-data.json`](../constants/icons-data.json)，用户可见文案走 [i18n](../i18n/)。
- 跨页初始化、状态同步与清理使用 [`page-lifecycle.ts`](../utils/page-lifecycle.ts)。改导航或浮层时，保留 Swup 容器与事件约定，并检查重复进入时的表现。音乐播放依赖跨页保活，动态评论入口保留 `body[data-no-swup]`。
- 新增列表、摘要、分享和机器可读输出时，排除草稿与加密正文。新增站点浮动按钮从 [FAB 配置](../config/fabConfig.ts) 接入。

布局、样式与 Swup 细节见 [架构与浏览器行为](../../docs/agent-reference/architecture.md)。验证范围见 [构建与验证矩阵](../../docs/agent-reference/build.md#验证要求)。
