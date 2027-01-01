# 第三阶段浏览器与本地发布验收

> [!NOTE]
> **已归档（Archived）**：本文件记录 2026-12-14 独立工作树的隔离验收过程（当时站点设置为 13 个分区，现已扩展至 14 个分区）；文中的 `127.0.0.1` 地址与 `cache/phase3-qa/` 路径仅作历史追溯。现行运维与体验入口见 [admin/README.md](../../../admin/README.md)。

2026-12-14，Sol 在 `wip/admin-phase2` 独立工作树执行。本地后台使用测试账号、隔离数据库和合成访问样本。站点设置发布目标是本机临时 Git 仓库及静态 release；预览和发布使用当前设置候选生成的 Astro 页面。构建子进程禁用网络，浏览器运行只使用回环地址。

- 后台 `admin:check` 通过，0 错误、0 警告。最后一次友链调序修复后后台再次构建成功。日志在 `cache/phase3-qa/admin-check.log` 和 `admin-build.log`。Vite 构建曾提示依赖 Zod 的 Rollup 注解位置，成品正常生成。
- 桌面浅色 1440×1110 实拍 [站点设置](../../images/dcelysion/admin-settings.jpg) 和 [访问分析](../../images/dcelysion/admin-analytics.jpg)。手机深色图见 `cache/phase3-qa/settings-mobile-dark.png` 与 `analytics-mobile-dark.png`，390×844 视口下文档宽度为 390px。生成设置预览时只显示内联任务状态，底部操作区不再重复提示。
- 浏览器内完成测试账号密码与二步验证。默认内置浏览器不可用，按项目备用流程使用独立 Chrome 会话的 `agent-browser`；部分按钮经实际页面 DOM 触发。手机为浏览器视口验证。
- 站点设置显示 13 个分区。输入站名、关闭留言板并等待自动私存，重新加载后读回改动。将张萌萌上移时有效权重从 117 自动变为 4142 固定，排到余弦の博客之前；撤销后恢复原顺序与 117 自动。使用基准权重，环境没有挂载线上权重快照。
- 第一次隔离发布的首页标题为“第三阶段隔离验收 - fixture”；首页导航中留言板链接 0、友链链接 4。静态留言板路由给出带 `noindex` 的 `/404/` 跳转页，Chrome 进入 `/404/` 后得到 404。Sitemap 无留言板而保留友链。隔离 Astro 29 页的字体、Pagefind 和脱敏门禁通过，包含草稿、加密明文和 Pagefind 公开文章正向控制。预览桌面 iframe 1380px，切换手机后为 390px，匿名访问同一预览地址返回 401。
- 访问分析以 12 月 14 日为合成统计当日。近 7 天 6 次浏览、3 位独立访客、4 次访问；昨天北京时间单日 1／1／1。自定义 11 月 25 日早于最早浏览记录，明确没有当时数据；已覆盖的 12 月 10 日显示 0／0／0。可切换访问次数趋势与上期对照。
- 内容榜单《发布验收》4 次浏览，详情展示趋势、来源、2 次结算阅读、50.0% 完成率、45 秒平均有效阅读，缺首发记录时首日与首周显示缺值。来源视图展示友链 50.0%、直接或站内 33.3%、其他网站 16.7%；户目怀南详情显示来访 2、送出点击 2，支持来访与送出排序。访客与互动显示北京时间热力图和访客维度；样例搜索 3 次，音乐、壁纸查看、壁纸下载点击和 RSS 入口点击均为 1。搜索词榜只显示两次出现的公开标签，合成的敏感输入未进入榜单。
- 实测范围是本地隔离发布、页面渲染与合成报表。外部 Waline、Memos、Umami 及通知、真实采集端点、线上部署和真机触控未接入本轮验收。

## 发布与恢复回读

- 核心验收由 `5148` 后台及 `5147` 前台完成。第 3 版私稿的 `desk` 仅含 `pages.guestbook: false`，旧版未识别字段仍保留。确认摘要只有基本设置和页面管理，页面仅提交一次；本地 Git 写入与 release 安装均成功。核验临时前台标题、导航、禁用页守卫和 Sitemap。
- 将创建时第 1 版恢复成新私稿第 4 版。后台站名恢复为“隔离站点”，取消留言板覆写；发布任务总数保持一项，回读前台仍为发布后的标题与守卫。恢复前后首页字节的 SHA-256 均为 `fd426bb9b488f7f0d722879aff22ab90b0b8f943c7f8d073e9307281d89cac3e`。HTTP 证据见 `cache/phase3-qa/published-before-restore.json` 与 `published-after-restore.json`。
- 访问分析的“对比上期”只在上期有足够覆盖时提供。今日的覆盖区间可对比正常采集到的零值，实拍见 `cache/phase3-qa/analytics-desktop-compare.png`。验收过程中，快速切换多组日期触发了合成查询的限流；修正演示时钟后，限流窗口随实际时间前进。默认七天 README 图使用完整结果。

## 最终体验实例

- 后台为 [站点设置](http://127.0.0.1:8812/#settings) 与 [访问分析](http://127.0.0.1:8812/#analytics)，同组 [发布后的前台](http://127.0.0.1:8811/) 已完成临时 Git 写入和本地 release 安装。回读结果见 `cache/phase3-qa/published-final.json`。后台仍保留测试账号登录、二步验证与会话鉴权。
- 预览修复后，Chrome 桌面 1380px 和手机 390px 的 iframe 实际渲染了横幅、字标和文章卡片。截图见 `cache/phase3-qa/settings-preview-desktop-frame.png` 与 `settings-preview-mobile-frame.png`。独立读取预览文档确认样式表 13 份，6 张内嵌图片解码成功。文档保持 opaque sandbox，禁用脚本、联网、表单及外部资源；未登录请求返回 401。受保护静态预览使用本地样式和关键图片，部分字体、懒加载资源与脚本驱动细节可能回退。最终同组前台截图见 `cache/phase3-qa/published-home.png`。
- 当前实例使用显式 fixture 复用开关，候选 settings 与本轮已经通过 Astro、字体、Pagefind、隐私门禁的临时产物清单逐字节一致后才复用。开关仅用于验收；普通启动仍构建当前候选。此次合成测试主动触发 `RATE_LIMIT`，16 秒后新日期查询恢复为 `success`。

## 本机复现

在该工作树启动 PowerShell。此工作树的 `node_modules` 是指向现有依赖的目录联接，使用进程级变量停用 pnpm 的运行前自动安装检查。

```powershell
$env:pnpm_config_verify_deps_before_run = 'false'
corepack pnpm admin:check
corepack pnpm admin:build
$env:ADMIN_DESK_PHASE3 = '1'
corepack pnpm admin:desk-fixture
```

终端打印当次后台及隔离前台的回环端口。fixture 账号与密码均为 `preview`，二步码 `123456`。重启会创建新的隔离数据；首次有效发布后前台才有内容。
