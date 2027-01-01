# 配置文件说明

这里提供博客的默认配置、受管清单与前台和管理后台共用的校验契约。业务组件优先通过 [`index.ts`](index.ts)（`@/config`）导入运行时配置。

| 想修改什么 | 入口 |
| --- | --- |
| 站点地址、标题、主题与页面开关 | [`siteConfig.ts`](siteConfig.ts)、[`brand.ts`](brand.ts) |
| 导航、侧边栏与浮动按钮 | [`navBarConfig.ts`](navBarConfig.ts)、[`sidebarConfig.ts`](sidebarConfig.ts)、[`fabConfig.ts`](fabConfig.ts) |
| 壁纸、显示设置和排版 | [`backgroundWallpaper.ts`](backgroundWallpaper.ts)、[`displaySettingsConfig.ts`](displaySettingsConfig.ts)、[`fontConfig.ts`](fontConfig.ts) |
| 相册、歌单、媒体分发和站点设置 | [`manifests/`](manifests/) 保存后台可管理的 JSON，[`manifest-adapters.ts`](manifest-adapters.ts) 将清单转换为运行时配置。 |
| 评论、统计和外部收藏 | [`commentConfig.ts`](commentConfig.ts)、[`analyticsConfig.ts`](analyticsConfig.ts)、[`externalSources.ts`](externalSources.ts) |

## 扩展规则

- 新增受管页面时，在 [`pageRegistry.ts`](pageRegistry.ts) 登记页面，复用从该处派生的路由守卫、导航 `pageKey` 过滤、Sitemap 和 FAB 页面解析。新增悬浮操作由 [`fabConfig.ts`](fabConfig.ts) 声明，关闭后不渲染对应控件。
- 调整共享字段时，从 [`contracts/`](contracts/) 更新校验和默认值，并追踪前台和 [管理后台](../../admin/README.md) 的读取方。覆写统一使用 [`merge.ts`](contracts/merge.ts)，对象递归合并，数组整体替换。
- Bangumi、VNDB、Bilibili 和 MAL 由 `corepack pnpm sync:external` 或后台同步接口生成离线快照。构建和页面渲染读取本地快照与封面。

## 使用要点

- `siteConfig.navbar.navbarMode` 支持 `static`、`fixed` 和 `dynamic`。在普通文章页，`fixed` 模式对主要使用触摸的设备保留固定导航，其他设备下滑隐藏、上滑显示。`siteConfig.post.immersiveReading` 设置沉浸阅读开关、默认状态和目录位置。访问者的手动选择保存在浏览器。
- `PUBLIC_DISPLAY_SETTINGS` 优先于显示设置面板的配置。支持 `true/1/on/yes/enable/enabled` 与 `false/0/off/no/disable/disabled`，未设置或无法识别时使用配置值。
- 文章与关于页共用正文字体和排版规则。`fontConfig.articleTitleFont` 和 `articleTitleWeight` 控制标题，默认使用霞鹜文楷 400。横幅文章标题可用 `articleBannerTitleWeight` 独立设置，默认为 500。留空字体字段会回退全局字体。本地字体随完整构建生成 WOFF2 子集，改字体后需重启开发服务器。
- 相册使用显式配置的 `photos` 或在构建时扫描 `public/gallery/<album-id>/`。配置 `assetBaseUrl` 与 `assetVersioning: "content-hash"` 时，本地副本映射到远端带哈希的长缓存 URL，`urls.txt` 中的第三方外链保留原样。`corepack pnpm gallery-previews` 单独生成最大宽度 1200px 的 AVIF 预览与 [预览映射](../constants/gallery-previews.json)。发布前需上传并验证对应 R2 对象，详见 [媒体约定](../../docs/agent-reference/media.md)。

其他维护入口见 [文档索引](../../docs/README.md)。
