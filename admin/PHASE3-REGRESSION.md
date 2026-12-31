# 第三阶段隔离回归

> [!NOTE]
> **已归档（Archived）**：本文件记录 2026-12-14 第三阶段合并前的隔离回归结果。当前请运行 `corepack pnpm admin:test`、`corepack pnpm admin:check` 与 `corepack pnpm admin:build` 验证。

2026-12-14，Sol 在现有 wip/admin-phase2 工作树执行。回归复用第二阶段有效证据，临时服务、裸 Git 仓库、浏览器统计替身及样例数据均与正式服务隔离。

| 验证 | 结果 |
| --- | --- |
| analytics、configuration、publishing、editor、desk、media-purpose | 25 项通过。覆盖北京时间分桶、区间人数去重、真实零值与不可用、API 会话撤销、私有素材和用途限制、配置候选、发布重试及失败前后状态。 |
| site-order | 5 项通过。覆盖固定权重与恢复自动、远端零值、移位计算与撤销所用的原值、零权重和整数上限，以及定时公告按北京时间开始和到期。局部让位调整后重跑 3 项排序用例，确认上移到首位只固定移动项，远处并列的自动权重保留。站点图标以私有素材保存，其他身份获取草稿、素材和预览任务均被拒绝，匿名素材请求返回 401，所有者的受保护预览返回 200 与 no-store。发布至临时目标后配置候选使用模拟公开 URL，未包含私有路径标记。 |
| events 与 phase3-ledger | 6 项通过。覆盖前台宿主限制、URL 脱敏、好友与 RSS 判定、可见阅读时长，以及公开搜索标签的 30 字上限和连续五位 Unicode 十进制数字过滤。账本合并旧中文地址的原文及 URI 编码访问，上海时间首日 2、首周未满时 6、期满 7。账本时间缺时区的文章保留浏览量，首发指标不可用。 |
| phase3-acceptance | 系统分布改为按访客去重后，两项重跑通过。PGlite 样例近七天 6 PV、3 名访客、4 次访问，按访客去重后 Windows、iOS、Linux 各 1 人，并核对文章、友链、搜索、音乐、壁纸和 RSS，含跨日与成功零值。设置恢复为私稿，模拟发布安装失败保留现有 release，匿名不可读取历史与私有附件。 |
| 友链检查与补全 | 本地函数核对通过。siteDefaults 的 9 条友链、6 项导航及其他默认值通过 deskSchema。合成网页头部正确提取名称和简介，并将相对头像、RSS 地址解析为 HTTPS 绝对地址，跳过 javascript: 和 data:。HTTP 和 HTTPS 非默认端口在入网前均被拒绝，DNS、套接字与 fetch 拦截器记录 0 次调用。 |
| 受保护预览资源 | preview-assets 新增 1 项通过。任务内根相对 CSS 及本地图像可内联，picture 的 srcset 回退到内联图片。站外和穿越路径未带入文件内容，CSS 内混合大小写的闭合序列无法提前结束 style 元素。该改动后 publishing 3 项与站点图标权限 1 项重跑通过，匿名返回 401、所有者仍能取图，隔离发布候选无私有路径。 |

## 前台 Swup

在隔离 Astro 构建上使用独立 Chrome。将测量脚本替换为内存记录器，并拦截所有页面外联。回环 HTTP 页面未启动统计。合成 HTTPS 页面从友链到公开文章往返两次，保持同一文档，统计脚本只加载一次。三次可信点击各产生一条友链事件，两次文章离开各产生一条阅读事件且均达到正文末尾。64 个外部资源请求由浏览器拦截。浏览器检查使用短访问，所以两次有效阅读秒数为 0，前后台切换与时长由事件测试覆盖。

复现时先在第三阶段工作树用隔离构建产物运行下列命令，并把路径改为本次生成的 dist。

~~~powershell
$env:PHASE3_BROWSER_EXECUTABLE = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node --import tsx admin/tests/phase3-swup-browser.ts 'C:/path/to/isolated/dist'
~~~

该浏览器测试验证前台加载和交互事件分发。第三方脚本自动发送的真实 PV、正式 Umami 接收与数据保留依赖实际服务，当前无线上验证证据。公告日程在纯函数层核对边界，未做浏览器到点等待。
