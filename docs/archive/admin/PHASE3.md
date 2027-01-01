# 第三阶段 · 站点设置与访问分析

> [!NOTE]
> **已归档（Archived / Superseded）**：本阶段成果已合入 `master`。当前站点设置已扩展为 **14 个分区**（新增 `now / 此刻`）、受管页面开关已含 `music` 与 `footprint`、数据库迁移已演进至 `011_post_lifecycle.sql`。现行说明请以 [admin/README.md](../../../admin/README.md) 为准。

2026-12-14，接续[第二阶段](PHASE2.md)。唯一开发工作树为 `wip/admin-phase2`，起点是 `4826c1a0` 加工作树内全部第二阶段成果，不是干净 HEAD。未改主目录、提交、推送、部署或访问生产。无需新增数据库迁移。

## 操作与数据边界

- 默认工作台“更多”进入站点设置或访问分析；兼容入口和本地隔离启动见 [README](../../../admin/README.md)。两页使用第二阶段登录、二步验证、会话撤销和手机壳层。新接口受原有会话、同源写入和禁止缓存规则保护。
- `SiteDesk.svelte` 从 `GET /api/settings/defaults` 和本人最近一份未冻结的 settings 稿加载。表单停输约 700 ms 后自动私存；友链弹窗先“保存站点”才应用。重复请求沿用原请求号，保存中再改将继续保存。版本或来源冲突时暂停，先复制所需输入再从当前配置新建，旧私稿不删除。
- 私稿由 `EditorSession` 写入原 drafts 与 draft_saves。桌面/手机预览和发布都固定版本、基准与依赖，受保护预览通过 `preview-assets.ts` 在鉴权后内联同一任务的样式和图片，不改发布产物，不放宽 Cookie、sandbox 或跨域策略；禁用脚本和外站资源，**不是**在线服务实测。核对分区摘要、完整差异、目标与附件后一次确认；结果看任务回执和发布记录。推送、安装、实际在线核验分别判断。附件可能先于站点公开，安装失败不代表文件已撤回。
- 原有发布器只允许写 `src/config/manifests/settings.json`，版本仍是 1。顶层原字段与 mediaRouting 保留；其余配置在可选 `desk` 下，由 `src/config/contracts/{manifests,desk,merge}.ts` 及 `admin/shared/configuration.ts` 共同校验。对象递归合并、数组整组替换，未改分区保留原值、页面只写必要开关。不接收任意脚本、文件路径、服务端身份或密钥。
- 以下均为**发布并构建新版本后**生效，私存及恢复不会改变公开站点。链接默认仅允许站内根路径或无凭据 HTTPS，排除私有入口和危险协议；短文本上限 500 字，名称非空。图标、公开头像、默认封面可选文章图片，需本人所有、用途匹配；私稿用媒体标记，预览用受保护地址，发布用固定交付结果，不能保存临时预览地址。

## 设置字段、读取方和校验

| 分区 | 写入字段（除注明外均在 desk） | 读取方、约束与生效方式 |
| --- | --- | --- |
| 基本 | 顶层 title、subtitle、description、keywords、navbarTitle；icon、startDate | manifest-adapters → siteConfig、Layout、导航与建站统计；原文本/关键词契约，表单站名与导航标题必填，ISO 日期。恢复时顶层五项回到建稿基准，图标和日期撤销覆写。 |
| 公开资料 | profile.avatar/name/bio/links，链接 name/url/icon/showName | profileConfig → 公开作者卡、页脚；最多 24 项，图标限离线预设，另允许格式受限的 mailto。与 Waline 登录资料无关。 |
| 定时公告 | announcement.enabled/title/content/url/label/start/end | announcementConfig、sidebarConfig、Announcement；正文最多 3000 字，跳转可空。北京时间到分钟，开始含、结束不含，空端不限。需同时开启侧栏公告。首屏、Swup 重入、回到可见与下一时间边界重算，离开清理计时器；访客主动关闭不自动重开。静态预览不运行计时器。 |
| 友链 | friends[].title/siteurl/imgurl/desc/feed/tags/enabled/weight/fixedWeight/automaticWeight | friendsConfig、friends 页面和离线同步；最多 300 站，归一化网址去重，站点、头像、Feed 为 HTTPS，头像/Feed 可空，最多 20 个标签，整数权重 0–10 亿。下述权重规则不受分析影响。 |
| 导航 | navigation[].name/url/enabled/children | navBarConfig、nav-menu-utils → 桌面和手机导航；至多 40 个一级、每组 40 个子链接，分组可用 #，顺序即数组顺序，隐藏无可用子项的分组。 |
| 页面 | pages.{series,friends,circle,guestbook,dynamic,projects,gallery,booknav,bilibili,bangumi,vndb,mal} | pageRegistry → page-toggle-utils、导航、受管页面及子路由守卫、Sitemap。布尔值，构建环境显式 PUBLIC_PAGES_* 优先；未提供的打赏页不开放。 |
| 外观 | appearance.hue/mode/layout/mobileLayout/border/followTheme/wallpaper/banner/bannerTitle/sakura | siteConfig、Layout、backgroundWallpaper、effectsConfig；色相 0–359，系统/浅/深，列表/网格，横幅/全屏/覆盖/纯色。访客已有显示偏好优先。 |
| 侧栏 | sidebar[].type/enabled | sidebarConfig 与 SideBar；资料、动态、公告、音乐、分类、标签、统计、站点信息、日历各一次，按数组排列。保留文章页显隐条件，移动端不重复放音乐。 |
| 阅读 | reading.toc/immersive/related/minutes/outdated | siteConfig、fabConfig、sidebarConfig 和文章页；目录、沉浸、相关文章、预计分钟为开关，更新后提醒 0–3650 天；0 仅按原单篇约定，单篇显式配置优先。 |
| 评论 | comments | commentConfig → 前台组件与动态评论守卫；关闭使用 none，不删历史。逐条审核仍走管理接口；全站审核、通知、敏感词策略未接通，明确显示未读取，不写 Waline 或切换服务地址。 |
| 页脚 | footer.copyright/registration/url/links | Footer，版权为空使用公开昵称，年份自动生成，备案链接可空，名称与网址对最多 20 个。 |
| 订阅与分享 | sharing.rss/mode/share/cover | Layout、Footer、profileConfig、rss.astro、RSS/Atom、文章分享；关闭 RSS 隐藏默认入口并保留空源；全文/摘要同时控制两种源，Atom 独立保留；默认 OG 封面不覆盖单篇图。 |
| 历史 | 不新增公开字段 | GET /api/drafts/:id/history，限本人 settings 稿，最近 30 次修订与创建基准；对比后另存私稿，不重写历史。恢复默认仅改当前分区。 |

### 友链与外部读取

- 显示与编辑按有效权重降序。沿用 `scripts/sync-friend-weights.ts` 的文章和动态计分、原站点探测策略及前台快照；后台可用 `ADMIN_FRIEND_WEIGHTS_FILE` 挂载同一份只读快照，未挂载明确显示基准权重。不在后台重新猜分，快照不同步时两端自动排序可能不同。固定优先于远端，远端 0 有效。拖动或上下移优先使用整数间隙，仅在冲突处调整相邻权重；可撤销上次操作，取消固定则恢复自动及原基准。
- `ADMIN_FRIEND_PROBE=1` 才开放 POST /api/settings/inspect；默认关闭。显式检查或辅助补全，服务端只返回状态和解析出的标题、说明、头像、Feed，仅填空白，保存仍须手动确认。不执行站点脚本。限 HTTPS 默认端口、每跳核验公网 DNS 并固定连接、最多 5 次跳转、6 秒、512 KiB、每进程并发 2 和每分钟 12 次。未实际访问外站。

## 数据契约与口径

`GET /api/insights` 返回 report（原汇总分项）、detail（只读明细）、eventsFrom。旧 /api/analytics 保留。浏览器不能指定数据库、站点或 SQL。汇总对照 [Umami 3.4 统计实现](https://github.com/umami-software/umami/blob/v3.4.0/src/queries/sql/getWebsiteStats.ts)，明细对照[同版表结构](https://github.com/umami-software/umami/blob/v3.4.0/prisma/schema.prisma)，前台见[追踪器配置](https://docs.umami.is/docs/tracker-configuration)。没有将样例当作真实接口成功。

1. 服务端沿用 ADMIN_UMAMI_SOURCE、ENDPOINT、WEBSITE_ID、API_KEY 对应的只读 stats、pageviews、metrics；Cloud 历史站点和自建站点不拼接。自建源另可设 `ADMIN_UMAMI_READ_URL`，须独立最小权限账号，仅允许读取同站 website_event、session、event_data；连接默认只读，池上限 2、语句 8 秒、查询聚合结果超过 5 万行拒绝截断展示。仅 HTTP 时提供汇总及排行，不拿前十名冒充全量占比。60 秒缓存，HTTP 短时失败可标记陈旧并沿用十分钟内同筛选快照；未配置、读取失败、部分返回、陈旧和读到 0 分开。
2. 默认近 7 天；今日/昨日逐小时，近 7/30 天和自定义（含首尾、最长 90 天）逐日。Asia/Shanghai 本地零点，今日截至当前分钟，历史日截止次日零点前 1 ms，上期平移同样日历天数并对齐时刻。明细最早 PV 是观测边界而非建站日，之前不补画零线，跨边界提示不完整；上期不全不显示增幅。
3. 总览 PV 为 event_type=1 的浏览记录；访客按区间 session_id 去重，访问次数按 visit_id 去重。分桶分别去重，不能累加成区间人数。分类按文章 PV 汇总，标签可多属；同篇同标签只算一次。文章列表显示近七天已关联 PV。使用第二阶段公开 slug，排除草稿及受保护内容；有核验索引时只取已核验条目，无索引时仅呈现有浏览、阅读或首发证据的条目，不能证明当前在线。
4. 可选 `ADMIN_UMAMI_PUBLICATIONS_FILE` 为操作员只读 JSON，如 `{"example":{"firstPublishedAt":"2026-12-10T10:00:00+08:00","paths":["/posts/old/"]}}`。旧地址及编码形式并入稳定标识，有歧义拒绝归属。不以文件日期或第一次访问猜首发。新文章为区间内首发；长尾为开始前超过 30 天首发且区间有 PV。首日、首周为首次公开起 [0,24h)、[0,168h)，截至查询终点，首周未满单列；首发无时区或覆盖不足不计算窗口。
5. 来源按每条 PV 的来源主机归属，优先匹配启用友链，其余为直接或站内、搜索、社交、其他。分母为全区间全部 PV，单篇分母仅该文章 PV；渠道变化对齐上期。友链以主机归并，来访是来源 PV，送出是目标主机 dc-friend 点击，不重复发通用出站事件。单站趋势和两种排序均不写配置。
6. 热力图是北京时间星期 × 小时的 PV；设备、国家/地区、浏览器取 Umami 访客排行，系统按 session_id 去重。互动仅在 `ADMIN_UMAMI_EVENTS_FROM` 指定了带时区的实际全量采集起点、且覆盖整个筛选时段时计算。未知不是零。不要为填充旧报表而回填起点。
7. 生产构建、正式 HTTPS 域名且非嵌入、非后台/测试/预览地址才启动。只加载一次 Umami，由原追踪器负责 PV；自定义事件接入 page-lifecycle/Swup，地址去查询和片段，来源只保留 origin。dc-read 离开时一次结算；正文末尾标记进入视口算完成，分母为有效结算条数，平均有效秒数为总秒数除以条数，仅计可见且聚焦时间，连续无操作 60 秒后暂停。事件丢失、短访问和浏览器拦截均会影响结果。
8. dc-search 仅在搜索可用后记录，短时间同词同状态合并；原始输入不上传，仅允许公开分类/标签、至多 30 字，排除连续五个数字及异常字符，其余仅带有无结果标记。榜单再过滤且至少两次，搜索总数可高于展示之和。dc-music 记录实际播放；dc-wallpaper-view 记录壁纸查看，dc-wallpaper-download 为下载点击；dc-rss 为入口点击，均不等于下载完成或订阅成功。

## 验证与交付边界

- [Sol 隔离回归](PHASE3-REGRESSION.md)：39 项（含受保护预览资源隔离），另有友链元数据离线检查；含样例口径、别名和首发窗口、图标权限、回退与 Swup。区间样例 6 PV、3 名访客、4 次访问；文章 4 PV，2 次阅读共 90 秒，1 次到达末尾，即 50% 与 45 秒；示例友链 2 次来访、2 次送出。
- 主模型复核：37 个涉及配置与后台的文件通过限定 Biome 检查（仓库 schema 2.6.3 与本机 CLI 2.6.8 的版本提示仍在），Git 差异空白检查通过；按服务端候选打包入口用 esbuild 内存构建，0 警告，不写部署目录。工作树复用依赖，pnpm 自动安装检查曾拒绝跨目录联接；未重装，复现请用下文的进程级设置。
- [Sol 工作台与前台实测](PHASE3-QA.md)：构建、隔离目标、截图和未测项以该记录为准。第二阶段旧进程不作为本次证据。
- 未连接正式 Umami、Waline、Memos、外站探测、对象存储或线上目标；未发真实通知、评论、统计事件。真实凭据、只读授权、快照和首发账本、部署版本、容器预览与真实采集接收仍需在具备授权的环境核对。未做 Git 提交/推送、主站双源、独立后台、Memos 或 Sites 部署。
