---
title: "DcElysion 个人博客"
slug: dcelysion-blog
published: 2026-12-25
draft: false
order: 90
summary: "把文章、动态与音乐放在一起。阅读长文时可以收起侧栏，切换页面时音乐继续。"
description: "基于 Firefly 深度定制的 Astro 7 + Svelte 5 + Tailwind v4 静态个人博客，集沉浸阅读、Swup 跨页音乐保活、多元离线快照、Fail-Closed 加密与单次构建多端分发链路于一体。"
image: "/assets/images/projects/dcelysion-blog.webp"
status: "published"
tags:
  - Astro
  - Svelte 5
  - Tailwind CSS
  - TypeScript
  - Swup
  - Pagefind
link:
  - label: "在线访问"
    icon: "material-symbols:public"
    value: "https://blog.dcelysion.cn/"
  - label: "GitHub"
    icon: "fa7-brands:github"
    value: "https://github.com/Darcy-1024/dcelysion-blog"
---

## 站点定位与架构演进

DcElysion 是东方未晞在互联网上的个人自留地，基于 [Firefly](https://github.com/CuteLeaf/Firefly)（源自 [Fuwari](https://github.com/saicaca/fuwari)）持续迭代与深度定制。底层采用 **Astro 7 + Svelte 5 + Tailwind CSS v4 + TypeScript**，围绕“长文专注阅读、日常碎片沉淀、视听体验连贯、工程边界可控”四个维度，逐步演进出一套纯静态产出、模块化易维护的个人内容站点架构：

- **组件与样式边界**：严格区分“纯展示零 JS 走 `.astro`、持续交互状态走 `.svelte`”；全站样式已清退 Stylus，统一收口到 `src/styles/tokens.css`（基于 OKLCH `--hue` 的浅深色与半透明壁纸对比度变量）和 `src/components/ui/` 原子组件层。
- **单一真相源**：受管页面的启用状态、路由守卫、导航过滤、FAB 悬浮入口与 Sitemap 统一由 `src/config/pageRegistry.ts` 派生；配置校验与覆写规则统一走 `src/config/contracts/`，并与独立管理后台共享同一套类型契约。

## 沉浸阅读与视觉排版体系

对于以漫评、随笔和技术复盘为主的博客而言，阅读体验始终是第一优先级。站点在字体、排版、版式和色彩上做了系统化的细化处理：

- **沉浸阅读模式**：在文章页可一键进入沉浸模式，收起顶部横幅、导航栏与两侧边栏；依据视口断点自动切换目录为悬浮抽屉或侧边双列 `sticky` 目录，退出后精准恢复原阅读位置。
- **中文字体与自动排版**：构建期对自托管的 **MiSans** 与 **霞鹜文楷** 进行本地字体子集化，并配合 `@tiqian/prose` 在正文段落实装中西文间距与严格断行优化（代码、公式、表格及居中/右对齐落款自动跳过）。
- **主题、壁纸与阅读落款**：支持浅深双色主题、壁纸自动取色（`wallpaper-accent`）、单列/网格列表切换、字号及卡片透明度调节；文章末尾嵌入随深浅模式联动的「東方未晞」个人电子印章落款，并衔接同系列与相关文章推荐。

![开启沉浸阅读模式后：收起横幅与侧栏，仅留正文与侧边章节目录](/assets/images/projects/dcelysion-blog/reading.webp)

![显示设置面板：壁纸自动取色、文章布局、卡片样式、阅读字号与线路选择](/assets/images/projects/dcelysion-blog/settings.webp)

## Swup 局部导航与跨页视听体验

为打破传统静态站“每点一次链接就整页白屏、音乐随之打断”的割裂感，站点围绕 Swup 重构了页面壳层与生命周期管理：

- **容器收敛与播放器保活**：Swup 仅替换 `#swup-container` 与 `#banner-overlay-container` 两处动态容器，左右侧栏与全局音频实例作为常驻 DOM 跨页存活；跨页初始化与事件清理统一收口到 `src/utils/page-lifecycle.ts`，避免路由重入造成监听器泄漏。
- **多形态音乐入口联动**：全局无损音频播放器接入 Media Session 系统媒体控制，在导航栏迷你控件、侧边栏卡片与独立**[黑胶听歌页](/music/)**之间共享同一音频实例，逛遍全站旋律不中断。
- **全局命令面板与静态搜索**：内置 `Ctrl / Cmd + K` 全局命令面板，整合 Pagefind 静态全文检索（带上下文关键词高亮）、站内栏目跳转以及深浅主题、音乐播控、沉浸阅读等快捷动作。

![独立黑胶听歌页：旋转唱盘、随身无损歌单与跨页保活音频实例无缝同步](/assets/images/projects/dcelysion-blog/music-vinyl.webp)

## 多元内容生态与外源双平面

除核心长文系统外，站点将日常记录、视觉摄影、ACGN 收藏与年度回顾收敛在同一套视觉与数据规范下；针对外部数据严格执行**“离线同步落盘 + 构建期纯静态读取”双平面架构**，禁止 `.astro` 页面在构建或渲染期直连外部 API：

| 栏目模块 | 核心能力与呈现细节 | 数据来源与同步边界 |
| --- | --- | --- |
| **文章与归档** | 支持系列专题、写作热力图、创作元数据筛选、Markdown 扩展（KaTeX / Mermaid / PlantUML / 防剧透 / 可缩放图表） | 本地 `src/content/posts/` 集合；生成静态 RSS / Atom 与 `/llms*.txt` |
| **图文动态** | 支持话题与年份检索、960px 响应式预览 + Fancybox 原图灯箱、点赞互动、独立评论 iframe 与一键分享海报 | 本地 `src/content/dynamic/`，支持由独立后台原生动态工作台发布 |
| **主题相册** | 按原图画幅比例自适应排版，同时自动聚合公开壁纸与文章插图并去重留源（严格排除私有稿与加密正文） | `src/config/manifests/gallery.json` + 自动相册清单 |
| **ACGN 收藏** | [Bangumi](/bangumi/) 番剧与 [VNDB](/vndb/) 视觉小说封面墙，按想看/在看/看过与已玩状态分类检索 | `scripts/sync-external.ts` 离线拉取落盘 `src/data/` 与本地封面 |
| **年度足迹** | 纯静态聚合每年的公开文章、日常动态、字数与月度创作节奏，串联站内馆藏与离线快照 | 构建期从站内集合与离线快照静态汇总 |
| **友链与留言** | 交互式友链申请卡片预览生成器、朋友圈聚合与自托管 Waline 评论/点赞统一账号登录 | 离线友链权重与朋友圈快照 + 自托管 Waline 服务 |

![年度足迹回顾页：构建期静态聚合月度创作节奏、高频话题与公开时间线](/assets/images/projects/dcelysion-blog/footprint.webp)

## 隐私安全、工程门禁与多端分发链路

- **加密文章 Fail-Closed 脱敏**：加密文章在构建期使用 Web Crypto `PBKDF2-SHA-256`（310,000 次迭代）与 `AES-256-GCM` 加密正文 HTML，并把规范化路由 slug 写入 AAD 防止跨篇搬运密文；空密码直接阻断构建，且全链路自动从 Feed、摘要、Pagefind 索引、OG 图与 `/llms*.txt` 中隔离草稿与加密正文。
- **构建优化与质量门禁**：全站图标打包为离线集合（`icons-data.json`，零运行时 Iconify CDN 请求），构建期自动产出 LQIP 辉光占位与 Takumi 静态 OG 分享图；配套字体体积检查（`check-fonts`）、隐私产物扫描（`check:privacy`）、外链巡检（`check:links`）及单元与 Playwright E2E 测试。
- **单次构建、多端分发**：推送至主分支后，由 GitHub Actions 执行一次完整构建并打包生成与完整 40 位提交 SHA 绑定的 `blog-<SHA>` 公开 Release（自动剔除后台与私有文件）；随后 GitHub Pages、Cloudflare Workers 与 EdgeOne Pages 拉取并校验同一份共享产物上线，避免多端重复构建与版本漂移，并由双站路由核验脚本确认线上一致性。
