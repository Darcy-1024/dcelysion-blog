# DcElysion 管理后台

默认入口为独立的 Svelte 5 + TypeScript 工作台，由 Node.js API 和 PostgreSQL 提供服务。生产入口在后台站点根地址，前台 Astro / Swup 静态包不包含后台。使用现有 Waline 管理账号登录，可启用 TOTP 并查看、撤销本人的活跃会话。

## 工作台入口

| 导航 | 日常操作 |
| --- | --- |
| 内容 | 编辑和预览文章、管理私稿、从公开动态带入素材、立即发布或定时发布、撤回已公开文章并保留私稿。原生动态工作台支持多图整理、EXIF 时间、B 站卡片、私密／归档／定时／撤回、动态转文章草稿及移动端离线编辑。评论可审核、回复和管理。 |
| 资源 | 管理壁纸与音乐，按用途组织和上传媒体。 |
| 运营 | 访问分析有总览、内容分析、来源与友链、访客与互动四个视图，默认北京时间近七天，也可从文章浏览量进入单篇。发布记录提供任务详情、失败重试、定时计划及整站回退。 |
| 管理 | 站点设置有 14 个分区，按本人私稿保存。用户管理通过 Waline 提供用户状态和关联评论等信息。 |

顶栏有命令面板（`Ctrl / Cmd + K`）和任务中心。打开任务中心或切回标签页时会刷新任务，读取失败时保留上次列表并可重试。定时计划单独读取，失败时显示错误。

动态工作台仅在 IndexedDB 写入完成后显示“仅保存在本机”。浏览器存储不可用时，可复制正文或存为服务器草稿。退出会清理本机草稿。断网后保存可按原请求及版本重试，发布回执丢失时按请求 ID 核对受理情况。重连不会自动公开内容。

兼容入口为 `?legacy=1#overview`，旧动态编辑为 `?legacy=1#dynamic`。移除参数即可返回默认工作台。切换前请保存，已受理的后台写入会继续。使用默认入口操作原生动态工作台、完整站点设置及访问分析。

## 本地开发与迁移

从仓库根目录运行。Node.js 和固定的 pnpm 版本见 [package.json](../package.json)。

1. 运行 `corepack pnpm install`，准备用于本地测试的独立 PostgreSQL 与 Waline。
2. 参照 [本地环境示例](.env.example) 将变量注入后台进程。设置 `ADMIN_ORIGIN`、`ADMIN_CONTENT_ROOT`、服务端 `ADMIN_WALINE_URL` 和数字 `ADMIN_OWNER_WALINE_ID`。`ADMIN_REQUIRE_TOTP=1` 开启二步验证，默认关闭。仅回环 HTTP 开发使用 `ADMIN_ALLOW_INSECURE_LOCAL=1`。
3. 用迁移角色设置 `ADMIN_MIGRATION_DATABASE_URL`，运行 `corepack pnpm admin:migrate`。迁移按文件名顺序执行 [后台 SQL](server/migrations/)。迁移完成后移除该变量，为服务分别设置受限的 `ADMIN_DATABASE_URL` 和只读的 `ADMIN_WALINE_DATABASE_URL`。
4. 运行 `corepack pnpm admin:dev`。需要验证构建后的客户端时，先运行 `corepack pnpm admin:build`，在已配置的服务环境中设 `NODE_ENV=production` 后运行 `corepack pnpm admin:start`。

关键变量缺失时，后台可显示未配置页面，登录及相应接口返回 503。正式服务配置见 [腾讯环境模板](../deploy/tencent/admin-unified.env.example) 和 [发布与运维](docs/publishing.md)。凭据仅从服务端环境传入。

## 隔离体验与验证

```powershell
corepack pnpm admin:build
corepack pnpm admin:desk-fixture
```

打开终端打印的回环地址。测试用户名和密码均为 `preview`，验证码为 `123456`。该入口使用临时库、隔离通知和本地发布目标。重启可能丢失内容，请使用测试稿。普通 fixture 样页适合检查受保护访问。需要合成访问统计与离线博客构建时，可在启动前设置 `ADMIN_DESK_PHASE3=1`。该模式下先发布到临时目标，再查看终端打印的隔离前台地址。相关复现记录见 [第三阶段 QA](../docs/archive/admin/PHASE3-QA.md#本机复现)。

- `corepack pnpm admin:check` 检查后台 TypeScript 和 Svelte。
- `corepack pnpm admin:test` 运行后台测试，使用临时目录及 PGlite 等隔离依赖。
- `corepack pnpm admin:build` 构建工作台客户端。
- 涉及后台音乐上传时，按[发布与运维](docs/publishing.md#独立后台上线检查)验证 FLAC 跳转索引。

### 可选的上线核验

后台使用操作方挂载的只读 `ADMIN_VERIFIED_MOUNT` 读取同一提交的 `verification.json` 与 `dist/`。新版报告（`reportVersion: 2`）要求四个主页来源和两个博客首页的 HTML 检查都通过，旧版无版本号的两来源报告仍可读取。启用新版报告前先更新后台读取端。目录契约、状态解释和更新方式见[发布与运维的上线核验](docs/publishing.md#可选的上线核验)。

## 相关文档

- [架构与数据边界](docs/architecture.md)
- [发布、预览、回退与运维](docs/publishing.md)
- [独立后台历史记录](../docs/archive/admin/legacy-stages.md)
