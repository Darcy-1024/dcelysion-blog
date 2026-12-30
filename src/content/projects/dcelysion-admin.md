---
title: "DcElysion 独立管理后台"
slug: dcelysion-admin
published: 2026-12-24
draft: false
order: 80
summary: "从写稿、预览到发布，在同一个工作台管理博客内容与读者评论。"
description: "配套 DcElysion 博客的独立 Svelte 5 + Node.js 内容工作台，采用静动态分离架构，集成文章私存预览、原生动态 PWA、四用途分桶媒体库、14 分区站点设置、评论治理与自建访问分析。"
image: "/assets/images/projects/dcelysion-admin.webp"
cardImage: "/assets/images/projects/dcelysion-admin/workspace-overview.webp"
status: "published"
tags:
  - Svelte 5
  - TypeScript
  - Node.js
  - PostgreSQL
  - CMS
link:
  - label: "源码与说明"
    icon: "fa7-brands:github"
    value: "https://github.com/Darcy-1024/dcelysion-blog/tree/master/admin"
---

## 设计初衷与静动态分离架构

纯静态博客在首屏速度、安全性与多端托管上优势显著，但随着日常写长文、发多图动态、换壁纸、扩充歌单和调整站点配置越来越频繁，纯手工编辑 Markdown、JSON 再跑脚本容易打断创作心流。

独立管理后台（位于仓库 `admin/`）正是为这套**静动态分离架构**打造的专属可视化工作台：客户端采用 **Svelte 5 + TypeScript**，服务端采用 **Node.js + PostgreSQL**，完全独立于前台 Astro / Swup 代码树，永不打入公开静态产物。所有编辑操作遵循**“默认落私有库、显式确认才公开”**原则——保存与预览阶段仅影响私有工作区，不会触发任何 Git 推送或公网媒体曝光。

## 创作闭环：长文、原生动态与发布治理

- **长文写作与即时预览**：支持专注写作、双栏对照与完整预览三种视图，内置联动滚动、Markdown 语法速查抽屉、插图选择与文章元信息配置；输入自动防抖保存为受保护私有稿，使用修订号 CAS（Compare-And-Swap）与幂等回执防止多标签并发覆盖，并支持直接从既有公开动态带入素材展开成文。
- **原生动态工作台（PWA）**：面向日常碎片与移动端随手记录，内置多图批量上传、可视化拖拽排序与一键撤销、表情选择、话题自动提取以及私密 / 归档 / 定时发布与撤回能力；结合 **IndexedDB + Service Worker** 实现离线草稿暂存与断网重连同步，并支持发布后双源线上状态核验。
- **固定基准发布与整站回退**：每次提交发布都会生成不可变任务快照，锁定内容修订、Git 基准提交、发布目标与媒体交付计划；在“发布记录”中可查看完整日志、按需重试、挂载官方验证报告（`ADMIN_VERIFIED_MOUNT`）核对双源版本，必要时可执行**整站版本回退**。

## 四用途分桶媒体库与双来源选路

为避免文章插图、相册原图、背景壁纸与无损音频混杂在同一目录导致权限与缓存失控，媒体库按用途强隔离存储、校验与公开交付目标：

| 媒体用途 | 支持格式与校验策略 | 存储与公开交付边界 |
| --- | --- | --- |
| **`article`** | 静态图片（二进制签名识别 + Sharp 生成 1200px WebP 预览） | 私有根/私有桶先行落盘，明确发布后交付 `admin-media` 公开域 |
| **`gallery`** | 高清摄影与插画原件 + 1200px 预览图（列表读预览，灯箱读原图） | 独立 `gallery` 公开桶与域名，保留原图尺寸、哈希与顺序清单 |
| **`wallpaper`** | 桌面/移动端静态壁纸与 MP4 动态壁纸（容器轨道校验） | 独立 `wallpapers` 公开桶与域名，支持批量导入与恢复 |
| **`music`** | MP3 / WAV / FLAC 音频（`music-metadata` 解析）、封面图与 UTF-8 LRC 歌词 | 独立 `music` 公开桶与域名，支持私有试听与单段 Range 请求 |

全部受管对象采用不可变 `<uuid>/original-<sha256>` 命名与数据库触发器引用追踪：软删除仅从可选列表移出且随时可恢复，已发布内容与历史回退版本的引用均受保护，禁止物理误删。同时支持导出 `media-distribution.json` 清单，在明确交付回执与月度流量预算护栏下，为前台提供 R2 与源站双副本的会话级可控选路能力。

## 站点设置、互动治理与访问分析

- **14 分区可视化站点设置**：与前台共享 `src/config/contracts/` 配置契约，涵盖基本设置、个人资料、此刻、公告、友链、导航、页面开关、外观、侧栏、阅读、评论、页脚、订阅与设置历史；所有改动先落本人私有草稿，支持桌面与手机双端隔离预览、单页恢复默认及历史修订回溯。

![后台站点设置：14 个配置分区的私有保存、隔离预览与单页恢复默认](/assets/images/projects/dcelysion-admin/settings.webp)

- **评论与用户治理**：深度对接自托管 Waline `management-v1` 扩展，支持按精确文章路径与状态筛选、查看上下文线程、审核 / 编辑 / 以博主身份回复与删除影响预估；评论用户支持条件并发更新（`guest ↔ banned`）与版本递增保护，本人账号支持查看并即时吊销后台存储会话。
- **自建访问分析面板**：服务端只读对接自建 **Umami 3.4.0**，展示总览趋势（PV / 区间 UV / 访问次数）、热门文章、来源与友链往来及后台宿主运行状态；内置 60 秒分项缓存、同键并发合并、429 退避与陈旧快照降级提示，所有查询凭据严守服务端不透传浏览器。

![后台访问分析总览：趋势曲线、热门文章与来源分布（本地隔离样例数据）](/assets/images/projects/dcelysion-admin/analytics.webp)

## 安全边界与本地隔离体验

- **强鉴权与最小暴露**：复用既有 Waline 单管理员身份并强制要求开启二步验证（2FA），密码或安全状态变化自动递增版本使旧会话失效；全部管理 API 强制 `no-store`、逐请求会话核验与 POST Origin / 同站 Cookie 防护，日志自动脱敏不记录正文与密钥。
- **零依赖隔离体验**：仓库内置完整离线演示入口，执行 `corepack pnpm admin:build` 与 `corepack pnpm admin:desk-fixture` 即可基于临时 **PGlite**、模拟身份与本地发布目标启动完整工作台，方便快速体验界面与回归验收而不触碰任何生产数据。
