# 📦 Components 组件目录

## 动态组件

- `widget/Dynamic.astro`：显示最新动态的侧边栏组件（本地数据源在构建期直出，远程接口或 Memos 按需水合 `DynamicSidebar.svelte`）。
- `pages/dynamic/DynamicFeed.svelte`：动态流客户端交互岛，接管首屏预渲染条目并按需加载完整动态 JSON 支持搜索、年份筛选和分页。
- `pages/dynamic/DynamicFeedCard.astro`：动态列表卡片组件，供首屏预渲染与客户端 `<template>` 共用。
- `pages/dynamic/DynamicGallery.astro`：动态图片网格、轮播和按需灯箱。
- `pages/dynamic/DynamicInlineComments.astro`：单条动态的按需评论区。
- `pages/dynamic/DynamicItem.astro`：动态详情页的服务端渲染组件。
- `pages/dynamic/DynamicItemTemplate.astro`：动态条目的客户端渲染模板。

Firefly 项目中所有可复用组件的集中管理。组件按照功能和职责进行分类，提供清晰的架构和易于维护的代码组织。

## 📁 目录结构

### 🏗️ layout/ - 页面布局组件

负责整体页面框架和布局结构的组件。

- `CategoryBar.astro` - 分类栏组件
- `ConfigCarrier.astro` - 配置载体组件
- `DropdownMenu.astro` - 下拉菜单组件
- `Footer.astro` - 页脚组件
- `Navbar.astro` - 导航栏组件；品牌首页按钮使用透明背景、无边框和阴影，标题和 Logo 颜色由 `siteConfig.navbar.followTheme` 控制，启用时图片 Logo 以原图透明轮廓着主题色
- `NavMenuPanel.astro` - 导航菜单面板
- `PostCard.astro` - 文章卡片组件
- `PostMeta.astro` - 文章元数据组件
- `PostPage.astro` - 文章页面布局组件
- `SideBar.astro` - 侧边栏组件

### 🎮 controls/ - 导航和交互控件

页面导航和用户交互功能组件。

**导航控件**
- `BackToComment.astro` - 返回评论区按钮
- `BackToHome.astro` - 返回主页按钮
- `BackToTop.astro` - 返回顶部按钮
- `FloatingControls.astro` - 右下角悬浮控件容器，包含沉浸阅读及目录开关
- `FloatingTOC.astro` - 浮动目录组件（桌面端侧栏目录不可见时启用）
- `ImmersiveReading.astro` - 文章页沉浸阅读开关
- `ImmersiveScrollRail.astro` - 桌面端全站右侧融合阅读轨（内置同轴常显进度线与可拖拽滑块，文章页同步章节标记）
- `ImmersiveTOC.astro` - 沉浸阅读模式版心内的左右目录面板；宽屏透明无框、靠上定位，隐藏滚动条并保留滚轮操作，上下渐隐，自动跟随当前章节避开渐隐区，由右下角控件展开/收起
- `MobileReadingCapsule.astro` - 移动端（`< 1024px`）文章详情页吸顶章节进度胶囊与下拉目录
- `ScrollProgressBar.astro` - 右侧边缘极细滚动进度条（移动端或桌面阅读轨未启用时显示，桌面端由融合阅读轨同轴承接）
- `ScrollDownIndicator.astro` - 向下滚动指示器
- `ArchiveHeatmap.astro` - 归档页「年 × 月」写作热力图矩阵（纯展示 + 悬停提示与点击跳转联动）
- `ArchivePanel.astro` - 归档面板组件（服务端渲染 + 热力图联动 + 客户端筛选/折叠）

**交互组件**
- `DisplaySettings.svelte` - 显示设置组件
- `DisplaySettingsIntegrated.svelte` - 集成显示设置组件
- `LayoutSwitchButton.svelte` - 布局切换按钮
- `LightDarkSwitch.svelte` - 主题切换组件
- `Search.svelte` - 搜索功能组件
- `WallpaperSwitch.svelte` - 壁纸模式切换组件

### 🔧 common/ - 公共可复用组件

通用的 UI 组件和工具组件，支持跨项目复用。

**基础 UI 组件**
- `ButtonLink.astro` - 链接按钮
- `ButtonTag.astro` - 标签按钮
- `DropdownItem.astro` / `.svelte` - 下拉选项
- `DropdownPanel.astro` / `.svelte` - 下拉面板容器
- `FloatingButton.astro` - 悬浮按钮基础组件
- `Icon.svelte` - 图标组件（带加载状态和错误处理）
- `WidgetLayout.astro` - 小部件布局容器

**内容和展示组件**
- `CoverImage.astro` - 封面图组件（支持本地图片和随机图API）
- `ImageWrapper.astro` - 图片包装器（支持本地和远程图片）
- `Markdown.astro` - Markdown 内容样式包装器；文章默认传入启用的 `typography` 属性，frontmatter 可用 `typography: false` 关闭，由 `features/ArticleTypography.astro` 按需加载 Tiqian，页面不显示排版开关；居中或右对齐段落保留原生排版
- `PioMessageBox.astro` - 消息框组件（Live2D/Spine 消息显示）
- `Timeline.astro` / `TimelineItem.astro` - MDX 时间线组件（左侧竖线节点，条目支持日期/标题/正文 Markdown、节点换色和内置图标）
- `Steps.astro` / `StepItem.astro` / `Badge.astro`  - MDX 内容组件（编号步骤条、内联徽章）

**分页组件**
- `ClientPagination.svelte` - 客户端分页（JavaScript 控制）
- `Pagination.astro` - 静态路由分页（Astro 原生）

**列表与筛选组件**
- `FilterControls.svelte` - 筛选控制组件（胶囊筛选按钮，bangumi/vndb/mal 共用）
- `TabNav.svelte` - 标签导航组件（支持 URL hash 深链，bangumi/vndb/mal/bilibili 共用）
- `GridSkeleton.svelte` - 媒体网格加载骨架

### 🧩 widget/ - 小部件

侧边栏中使用的各种功能小部件。

- `Advertisement.astro` - 广告组件
- `Announcement.astro` - 公告组件
- `Calendar.astro` - 日历组件
- `Categories.astro` - 分类组件
- `Music.astro` - 音乐播放器小部件；吸附侧栏空间不足时，播放列表自动缩短至至少两行歌曲的高度，仍放不下则随页面滚动。高度适配由 `src/utils/sidebar-playlist-fit.ts` 管理，并在 Swup 换页后重新绑定。
- `Profile.astro` - 个人信息/社交链接小部件
- `SidebarTOC.astro` - 侧边栏目录组件
- `SiteInfo.astro` - 站点信息组件
- `SiteStats.astro` - 站点统计组件
- `SpineModel.astro` - Spine 看板娘组件
- `Tags.astro` - 标签组件

### ✨ features/ - 全局功能特效组件

全局加载的功能增强和特效组件。

**管理器（初始化和管理功能）**
- `FancyboxManager.astro` - Fancybox 图片查看器管理
- `FontSetup.astro` - 字体加载和管理（基于 Astro Font API）
- `KatexManager.astro` - Katex 数学公式渲染管理
- `MusicManager.astro` - 全局音乐播放管理器（单例，管理唯一 audio 元素和播放状态，通过 CustomEvent 同步所有 MusicPlayer 视图实例）

**功能组件**
- `BackgroundPlayer.astro` - 响应式视频壁纸播放器（双 video 轮换，仅在当前视频稳定播放且网络条件允许时预载一条下一视频）
- `EncryptedContent.astro` - 加密内容组件
- `EncryptedPost.astro` - 加密文章组件
- `FloatingLyrics.astro` - 底部居中悬浮歌词
- `Live2DWidget.astro` - Live2D 看板娘组件
- `MusicPlayer.astro` - 音乐播放器 UI 视图控制器（纯 UI，委托 MusicManager 进行播放控制）
- `SakuraEffect.astro` - 樱花飘落特效
- `SpineModel.astro` - Spine 看板娘组件
- `TypewriterText.astro` - 打字机动画效果
- `PostColophon.astro` - 文章末尾创作落款条与印章徽记
- `PostSummaryPanel.astro` - 文章顶部可折叠导读面板（rAF 打字机渐现效果，加密文章 fail-closed 不渲染）

### 📃 pages/ - 页面特定组件

特定页面使用的组件，不用于其他页面。

- `AdvancedSearch.svelte` - 高级搜索组件

**pages/bangumi/** - 番组计划页面组件
- `BangumiGrid.svelte` - 番组网格布局组件
- `BangumiSection.svelte` - 番组分类展示组件
- `Card.svelte` - 番组卡片组件

**pages/gallery/** - 相册页面组件
- `AlbumCard.astro` - 相册卡片组件
- `PhotoCard.astro` - 照片卡片组件

### 💬 comment/ - 评论系统组件

第三方评论系统集成组件。

- `index.astro` - 评论主组件
- `Artalk.astro` - Artalk 评论集成
- `Disqus.astro` - Disqus 评论集成
- `Giscus.astro` - Giscus 评论集成（GitHub 讨论）
- `Twikoo.astro` - Twikoo 评论集成
- `Waline.astro` - Waline 评论集成

### 📊 analytics/ - 数据统计组件

网站分析和统计集成组件。

- `GoogleAnalytics.astro` - Google Analytics
- `La51Analytics.astro` - 51la 统计
- `MicrosoftClarity.astro` - Microsoft Clarity
- `UmamiAnalytics.astro` - Umami 统计

### 🔧 misc/ - 杂项工具组件

其他辅助和工具类组件。

- `FriendApplyGenerator.svelte` - 友链页交互式申请生成器（实时同款卡片预览 + 评论留言生成与一键复制）
- `License.astro` - 许可证信息显示
- `RecommendedPost.astro` - 推荐文章组件
- `SeriesNav.astro` - 文章系列的顺序导航组件
- `SharePoster.svelte` - 分享海报生成

---

## 🗂️ 分类原则

| 分类 | 用途 | 特点 |
|------|------|------|
| **layout/** | 页面布局和结构 | 决定整体页面框架 |
| **controls/** | 导航和交互 | 用户交互功能 |
| **common/** | 通用可复用组件 | 跨多个页面/组件使用 |
| **widget/** | 侧边栏小部件 | 侧边栏特定组件 |
| **features/** | 全局功能特效 | 全局加载的增强功能 |
| **pages/** | 页面特定组件 | 仅在特定页面使用 |
| **comment/** | 评论系统 | 第三方服务集成 |
| **analytics/** | 数据统计 | 分析和统计服务 |
| **misc/** | 工具和辅助 | 其他杂项功能 |
