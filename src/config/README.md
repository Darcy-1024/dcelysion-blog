# 配置文件说明

本目录包含 DcElysion 博客的所有配置模块、共享校验契约（`contracts/`）以及受管 JSON 清单（`manifests/`）。业务代码优先通过 `src/config/index.ts`（`@/config`）统一导入。

## 目录结构

```text
src/config/
├── index.ts                  # 配置统一导出入口
├── pageRegistry.ts           # 受管页面开关、路由守卫、导航过滤与 Sitemap 单一真相源
├── fabConfig.ts              # 统一 FAB 悬浮控制配置（关闭即零 DOM）
├── brand.ts                  # 站点品牌与元信息常量
├── seals.ts                  # 电子印章（白文/朱文）配置与解析
├── externalSources.ts        # Bangumi / VNDB / Bilibili / MAL 外源账号与展示配置
├── manifest-adapters.ts      # 将受管 JSON 清单适配为运行时配置对象
├── FooterConfig.html         # 自定义页脚 HTML 片段
├── contracts/                # 前台与 admin/ 共享的配置校验与合并契约
│   ├── album-reference.ts    # 相册引用校验
│   ├── desk.ts               # 后台站点设置工作台（含 now 等 14 分区）契约
│   ├── external-snapshot.ts  # 外源离线快照契约
│   ├── manifests.ts          # 音乐、相册、媒体分发与站点设置清单校验
│   └── merge.ts              # 对象递归合并、数组整体替换规则
├── manifests/                # 受管 JSON 清单（可由独立管理后台编辑发布）
│   ├── gallery.json          # 相册与壁纸清单
│   ├── media-distribution.json # 公开媒体双源分发快照
│   ├── music.json            # 歌单与封面色板清单
│   └── settings.json         # 站点设置覆盖值（含媒体选路策略、此刻等）
├── siteConfig.ts             # 站点基础配置（标题、主题色、导航模式、沉浸阅读、页开关等）
├── navBarConfig.ts           # 导航栏与 LinkPresets 链接预设
├── sidebarConfig.ts          # 左侧/右侧/移动端侧边栏组件编排
├── profileConfig.ts          # 个人资料与社交链接
├── backgroundWallpaper.ts    # 背景壁纸（横幅/全屏/覆盖、图片与桌面/移动端视频）
├── displaySettingsConfig.ts  # 显示设置面板开关与默认项
├── fontConfig.ts             # 全局与标题字体、字重及本地子集化配置
├── coverImageConfig.ts       # 文章封面图与随机封面配置
├── expressiveCodeConfig.ts   # Expressive Code 代码高亮与折叠配置
├── mermaidConfig.ts          # Mermaid 图表渲染配置
├── plantumlConfig.ts         # PlantUML 图表渲染配置
├── dynamicConfig.ts          # 动态页标题、分页与评论配置
├── galleryConfig.ts          # 相册元数据、远端资源根地址与瀑布流列宽
├── musicConfig.ts            # 音乐播放器与歌单适配配置
├── friendsConfig.ts          # 友链列表与申请信息
├── circleConfig.ts           # 朋友圈聚合页配置
├── booknavConfig.ts          # 书签导航页配置
├── announcementConfig.ts     # 公告栏配置
├── commentConfig.ts          # 评论系统配置（Waline / Twikoo / Artalk / Giscus / Disqus）
├── analyticsConfig.ts        # 统计分析配置（Umami / Google Analytics / Clarity / 51la）
├── effectsConfig.ts          # 樱花等视觉特效配置
├── pioConfig.ts              # Spine 与 Live2D 看板娘配置
├── licenseConfig.ts          # 版权协议配置
├── sponsorConfig.ts          # 赞赏配置
└── README.md                 # 本文件
```

## 使用方式

```typescript
// 推荐：从统一入口导入
import { siteConfig, profileConfig } from "@/config";

// 或按需直接导入单个模块
import { isRouteEnabled } from "@/config/pageRegistry";
```

## 核心架构约定

1. **单一真相源与共享契约**：
   - 受管页面的开关、路由守卫（重定向 `/404/`）、导航栏 `pageKey` 过滤、Sitemap 过滤与 FAB 路由解析统一由 `pageRegistry.ts` 派生，不在页面或 `astro.config.mjs` 中分散维护开关。
   - `contracts/` 中的 schema 与合并规则（对象递归合并、数组整体替换）由博客构建与 `admin/` 独立后台共用；`manifests/*.json` 由 `manifest-adapters.ts` 转换为运行时配置。
2. **字体与标题排版**：
   - 关于页正文与普通文章共用 `fontConfig.selected`、字号、行高及中文断行规则。
   - `fontConfig.articleTitleFont` 与 `articleTitleWeight` 控制文章与关于页各级标题（默认霞鹜文楷 Regular 400），横幅标题通过 `articleBannerTitleWeight` 单独使用 Medium 500；留空字体字段则回退全局字体。本地字体随完整构建生成 WOFF2 子集，修改字体配置后需重启开发服务器。
3. **导航栏与沉浸阅读**：
   - `siteConfig.navbar.navbarMode` 支持 `static`、`fixed`、`dynamic`。设为 `fixed` 时，以触摸为主输入的设备在普通文章页保留固定导航，其余设备自动下滑隐藏、上滑显示。
   - `siteConfig.post.immersiveReading` 控制文章页沉浸阅读开关、默认状态与目录位置；访问者手动切换后的选择保存在浏览器中。
4. **显示设置面板环境变量**：
   - `displaySettingsConfig.ts` 支持部署平台环境变量 `PUBLIC_DISPLAY_SETTINGS`（`true/1/on/yes` 或 `false/0/off/no`）覆盖，环境变量优先级高于配置文件。
5. **外源离线快照**：
   - Bangumi / VNDB / Bilibili / MAL 账号和展示配置集中在 `externalSources.ts`，仅由离线同步链路（`pnpm sync:external` 或后台同步接口）拉取，不在 `.astro` 页面构建或渲染期直连外部 API。
6. **相册与预览映射**：
   - 相册在构建期从 `public/gallery/<album-id>/` 扫描本地副本（显式配置 `photos` 数组时以数组为准）；设置 `galleryConfig.assetBaseUrl` 与 `assetVersioning: "content-hash"` 后映射为带哈希的远端长缓存 URL，`urls.txt` 中的第三方外链保持原样。
   - 执行 `pnpm gallery-previews` 可生成最大宽度 1200px 的 AVIF 预览（暂存于已忽略的 `.gallery-previews/`，映射写入 `src/constants/gallery-previews.json`）。该命令不属于 `pnpm build`，部署前须先上传并验证对应 R2 对象。
