# Components 组件目录

本目录集中管理 DcElysion 博客的所有可复用 UI 组件，按职责分层。选择组件类型时遵循：**纯展示与轻量 DOM 增强优先 `.astro`（零 JS），持续交互状态走 `.svelte`（显式声明 `client:*`）**。

## 目录结构

### `ui/` — 原子基础组件

统一消费 `src/styles/tokens.css` Design Tokens 的最小复用单元：

- `Callout.astro` — 语义提示框（纯展示零 JS）
- `ToggleSwitch.svelte` — 开关控件（持续交互状态）

### `layout/` — 页面布局与框架组件

负责整站框架、文章列表与横幅/壁纸结构：

- `Navbar.astro` / `HeaderTopRow.astro` / `DropdownMenu.astro` / `NavMenuPanel.astro` — 顶部导航栏、响应式收起与下拉菜单；品牌按钮透明无边框，支持 `siteConfig.navbar.followTheme`
- `WallpaperSection.astro` / `BannerHomeTextOverlay.astro` / `BannerPostMetaOverlay.astro` — 横幅、全屏壁纸与标题/元信息叠层
- `SideBar.astro` / `SidebarColumn.astro` — 左右与移动端底部侧边栏容器
- `PostPage.astro` / `PostCard.astro` / `PostMeta.astro` / `PostStats.astro` / `CategoryBar.astro` — 文章流、卡片、元数据与分类栏
- `Footer.astro` / `ConfigCarrier.astro` / `BrowserChrome.astro` — 页脚、配置载体与浏览器主题色/视口适配

### `controls/` — 导航、搜索与交互控件

- **阅读与目录**：`FloatingControls.astro`（由 `fabConfig.ts` 统一声明）、`FloatingTOC.astro`、`ImmersiveReading.astro`、`ImmersiveTOC.astro`、`ScrollRail.astro`（全站右侧阅读轨与章节标记）、`MobileReadingCapsule.astro`（移动端吸顶章节胶囊）、`BackToTop.astro`、`BackToComment.astro`、`BackToHome.astro`、`ScrollDownIndicator.astro`
- **归档与检索**：`ArchiveHeatmap.astro`、`ArchivePanel.astro`、`Search.svelte`、`CommandPalette.svelte`（全局命令面板）
- **主题与显示设置**：`LightDarkSwitch.svelte`、`DisplaySettingsIntegrated.svelte` 及拆分后的子面板目录 `display-settings/`（`CardSettings.svelte`、`EffectsSettings.svelte`、`FontSizeSettings.svelte`、`LayoutSettings.svelte`、`MediaRoutingSettings.svelte`、`ThemeSettings.svelte`、`WallpaperSettings.svelte`、`display-settings.svelte.ts`）

### `common/` — 公共可复用组件

- **基础交互**：`ButtonLink.astro`、`ButtonTag.astro`、`DropdownItem.astro` / `.svelte`、`DropdownPanel.astro` / `.svelte`、`FloatingButton.astro`、`Icon.svelte`（离线图标集合）、`LikeButton.astro`、`WidgetLayout.astro`、`TabGroup.svelte`、`TabNav.svelte`、`FilterControls.svelte`、`GridSkeleton.svelte`
- **内容与媒体**：`CoverImage.astro`、`ImageWrapper.astro`、`RoutedLocalImage.astro`、`Markdown.astro`（文章默认启用 `typography` 传给 `ArticleTypography.astro`）、`PioMessageBox.astro`
- **MDX 内容组件**：`Timeline.astro` / `TimelineItem.astro`、`Steps.astro` / `StepItem.astro`、`Badge.astro`、`mdx-icons.ts`（另有根目录 `firefly-mdx.ts` 汇总导出）
- **分页**：`Pagination.astro`（静态路由分页）、`ClientPagination.svelte`、`PageJump.svelte`

### `widget/` — 侧边栏小部件

- `Profile.astro`、`Dynamic.astro`（本地构建期直出，远程按需水合 `DynamicSidebar.svelte`）、`Music.astro`（空间适配由 `src/utils/sidebar-playlist-fit.ts` 管理）、`Announcement.astro`、`Categories.astro`、`Tags.astro`、`Calendar.astro`、`SidebarTOC.astro`、`SiteInfo.astro`、`SiteStats.astro`、`Advertisement.astro`、`SpineModel.astro`

### `features/` — 全局功能与跨页管理器

- **核心管理器**：`MusicManager.astro`（全局单例音频与事件同步）、`MediaRouting.astro`（双源媒体选路注入）、`FancyboxManager.astro`、`CodeGroupManager.astro`（含 `CodeGroupManager.spec.ts`）、`GithubCardManager.astro`、`FontSetup.astro`、`KatexManager.astro`、`ArticleTypography.astro`（按需加载 `@tiqian/prose`）
- **跨页功能与特效**：`MusicPlayer.astro`、`MusicPlayerView.astro`、`MobileMusicBar.astro`、`FloatingLyrics.astro`、`BackgroundPlayer.astro`（双 video 轮换壁纸）、`EncryptedContent.astro`、`EncryptedPost.astro`、`PostColophon.astro`（文末落款与电子印章）、`PostSummaryPanel.astro`（顶部导读，加密文章 Fail-Closed）、`SakuraEffect.astro`、`WavesEffect.astro`、`Live2DWidget.astro`、`SpineModel.astro`、`TypewriterText.astro`

### `pages/` — 页面专属组件

- `AdvancedSearch.svelte` — `/search/` 全文搜索页
- `dynamic/` — 动态流与详情页：`DynamicFeed.svelte`、`DynamicFeedCard.astro`、`DynamicContent.astro`、`DynamicGallery.astro`、`DynamicInlineComments.astro`、`DynamicItem.astro`、`DynamicItemTemplate.astro`、`DynamicShareButton.svelte` 及客户端模块 `dynamic-gallery.ts`、`dynamic-inline-comments.ts`、`dynamic-comment-embed.ts`
- `gallery/` — 相册页：`AlbumCard.astro`、`PhotoCard.astro`
- `bangumi/` — 番组页：`BangumiGrid.svelte`、`BangumiSection.svelte`、`Card.svelte`
- `vndb/` — 视觉小说页：`VndbGrid.svelte`、`VndbSection.svelte`
- `bilibili/` — B 站收藏页：`BilibiliGrid.svelte`、`BilibiliCard.svelte`、`BilibiliDetailModal.svelte`
- `mal/` — MyAnimeList 页：`MalGrid.svelte`、`MalSection.svelte`
- `circle/` — 朋友圈页：`CircleFeed.svelte`
- `projects/` — 作品集页：`ProjectCard.astro`

### `comment/` — 评论系统适配

- `index.astro`、`Waline.astro`、`Twikoo.astro`、`Artalk.astro`、`Giscus.astro`、`Disqus.astro`

### `analytics/` — 统计分析接入

- `UmamiAnalytics.astro`、`GoogleAnalytics.astro`、`MicrosoftClarity.astro`、`La51Analytics.astro`

### `misc/` — 辅助组件

- `FriendApplyGenerator.svelte` / `FriendApplyGeneratorIsland.astro` — 友链交互式申请生成器
- `PostActionFooter.astro` — 文章底部点赞、分享与后续阅读动作条
- `RelatedDynamics.astro` — 文章关联动态展示
- `SeriesNav.astro`、`RecommendedPost.astro`、`License.astro`、`SharePoster.svelte`

## 分类原则

| 分类 | 用途 | 特点 |
| --- | --- | --- |
| `ui/` | 原子组件 | 最小无业务展示/交互单元，统一消费 Tokens |
| `layout/` | 页面骨架 | 整站外壳、导航、横幅与文章框架 |
| `controls/` | 交互控件 | 导航、搜索、显示设置、目录与沉浸阅读控制 |
| `common/` | 通用组件 | 跨多个页面或模块复用的基础/内容组件 |
| `widget/` | 侧边栏小部件 | 受 `sidebarConfig.ts` 编排的侧栏卡片 |
| `features/` | 全局功能特效 | 跨页管理器与全局增强能力 |
| `pages/` | 页面专属组件 | 仅服务特定路由页面 |
| `comment/` | 评论系统 | 第三方评论平台适配 |
| `analytics/` | 数据统计 | 站点统计脚本接入 |
| `misc/` | 辅助功能 | 落款外延、友链申请、海报、系列导航等 |
