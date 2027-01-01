# 发布与线上核验

发布权限、提交范围及报告要求见 [AGENTS.md](../../AGENTS.md#git-与发布边界)。本地构建与预览见 [构建与验证](build.md)。

## 临时托管状态

2027-01-01 记录：EdgeOne 的 GitHub 关联项目 `dcelysion-blog` 用完每月 300 分钟免费构建时长，预计 2027-01-09 重置。该项目模式无法直接上传静态产物。国内规范域 `blog.dcelysion.cn` 临时切至 `dcelysion-tencent`（`124.220.196.115`），Cloudflare DNS 使用 `A` 记录（DNS only）。Nginx 站点配置在 `/etc/nginx/sites-available/dcelysion-blog-static`，以 `/srv/dcelysion/blog-static/current` 为静态根目录，使用 Let's Encrypt 证书。验证 `/__route/*`、`/_astro/*` 的响应头，并确认规范域可索引。

- 临时期间，国内域需要人工更新。等待目标提交的 `blog-<SHA>` Release 就绪后，在 `dcelysion-tencent` 使用对应提交的 checkout 启动 `edgeone` 模式下载器。校验完整 SHA、包和清单，将得到的 `dist` 安装到新版本目录，保留上一版本，再原子替换 `current` 软链。切换后检查域名的 HTTPS、目标页面和资源，执行[双站严格核验](#部署状态核验)。报告国内域实际托管方。
- 等待额度恢复或改建支持 Upload 的项目后，先将对应提交的共享产物部署到实际 EdgeOne 目标，验证目标版本、域名绑定、TLS、响应头和关键页面。恢复原关联项目时，DNS 为 `CNAME blog.dcelysion.cn.pages.dnsoe6.com`（DNS only）。如改建项目，使用新项目已验证的绑定目标。DNS 切换完成后复验双站，保留可用腾讯静态版本直至验收通过。额度重置日期只用于安排复查，DNS 会保留人工配置直至实际切换。
- IndexNow 等待规范域返回目标版本及验证文件。手动切换慢于自动通知的等待期时，记录通知未完成，独立核对主站发布结果。

## 共享 Release

1. 以目标提交的完整 40 位 SHA 跟踪发布。推送 `master` 后，[`public-blog.yml`](../../.github/workflows/public-blog.yml) 在 GitHub Actions 完整构建一次，检查首页、公开文本、Pagefind、字体、公开探针和原始 Sites 入口。共享构建和 GitHub Pages 的手动触发都限定 `master`。
2. [`finalize-blog-release.mjs`](../../scripts/finalize-blog-release.mjs) 从构建结果筛选公开静态文件，生成固定探针、版本 JSON 和公开清单。一份共享资源与两端配置打入 `blog-public.tar.gz`，连同独立 SHA-256 文件发布为 `blog-<SHA>`。公开包排除后台、Sites 服务端入口、源码、环境文件和媒体原件。详细打包契约见 [双域博客候选打包](../../deploy/blog-routing/README.md)。
3. 平台执行 `node scripts/download-blog-release.mjs cloudflare` 或 `node scripts/download-blog-release.mjs edgeone`。下载器取 checkout 的 `git rev-parse HEAD`，最多等待 10 分钟下载包和摘要，再校验体积、路径和文件类型、公开清单、资源字节与版本。校验成功后组装该平台的 `dist`。EdgeOne 模式省略 Cloudflare `_headers`，旧版双份资源包仍可校验。

发布包与下载器共用 [`release-size.mjs`](../../scripts/release-size.mjs)。归档最多 1 GiB，展开流最多 2 GiB，其中 1 GiB = 1024 MiB。Actions 摘要列出两项占比及公开目录容量，任一占比达到 80% 或单个目录较缓存构建增长至少 10 MiB 时预警。首次运行或缓存未命中时没有增长基线。

## 平台分发

| 平台 | 分发与核验入口 |
| --- | --- |
| Cloudflare Workers | 海外域 `https://blog.elysion.moe`。默认分支下载 `cloudflare` 产物，发布命令沿用 Wrangler。在同仓库、同 SHA 的 GitHub Check Runs 中查看 `Workers Builds: dcelysion-blog`，App 为 `cloudflare-workers-and-pages`。此构建状态与 GitHub Actions 列表独立。海外入口 `X-Robots-Tag: noindex, follow` 单独验证。 |
| EdgeOne Pages | 通常承载唯一规范域 `https://blog.dcelysion.cn`。根目录 [`edgeone.json`](../../edgeone.json) 跳过依赖安装并下载 `edgeone` 产物。核对实际项目、提交、域名及发布状态。托管变更时查阅[临时托管状态](#临时托管状态)。旧域 `blog-eo.dcelysion.cn` 已退出发布目标。 |
| GitHub Pages | [`deploy.yml`](../../.github/workflows/deploy.yml) 下载 `cloudflare` 产物、添加 `.nojekyll` 后部署。工作流只读复用同一提交的 Release，无需安装依赖或重新构建。分别检查该 SHA 的 Pages 工作流、环境部署和实际站点路径。若环境 URL 有仓库路径前缀，从该前缀检查版本、页面和静态资源。 |

### 规范域收录

Google Search Console 继续使用现有的 `sitemap-index.xml`，更新随正常发布生效。IndexNow 通过仓库 Actions Variable `INDEXNOW_KEY` 配置 8–128 位字母、数字或连字符，随共享构建写入公开验证文件 `/indexnow.txt`。使用独立公开验证值，避免复用后台凭据。

变量启用时，工作流等待 `blog.dcelysion.cn` 的版本和验证文件匹配，只向 IndexNow 通知新增或渲染有变化的公开文章。首次运行或缓存缺失以当前公开文章建立基线。HTTP 200/202 表示 API 接受请求，可在 Bing Webmaster Tools 核对后续结果。通知步骤失败独立记录，共享产物发布仍以自身结果为准。

## 部署状态核验

在两个公开域运行只读严格核验，显式传本次部署的完整提交 SHA。

```powershell
node scripts/verify-blog-route.mjs --expected-sha <完整40位提交SHA>
```

- 两个博客首页须返回 HTTP 200、`text/html`，文档开头含 `<html>` 标签。每次请求超时 10 秒，首页检查最多保留 1 KiB。
- 两个域分别用四个主页 Origin `https://dcelysion.cn`、`https://home.dcelysion.cn`、`https://www.dcelysion.cn`、`https://elysion.moe` 验证 `/__route/version.json` 和 `/__route/probe-v1.bin`。检查响应头、固定探针声明及实际字节，还要求版本的 `sourceRevision` 为目标提交、`releaseId` 为 `blog-<SHA>`、`deploymentEligible: true`、`buildProvenance: github-actions`，两站 `publicTreeSha256` 一致。
- 命令输出 `reportVersion: 2`。`passed: true` 且退出码 `0` 表示严格检查通过。不匹配、网络错误或证据不足返回 `1`，参数错误返回 `2`。无参数命令和 `verifyBlogRoutes()` 用于逐项诊断，合成回归可运行 `node --test scripts/verify-blog-route.test.mjs`。

主页根据浏览器端独立比对决定选路，脚本报告只记录本次检查，未通过时不得作为启用选路的依据。浏览器 CORS、CSP、实际选路及本次改动涉及的页面、资源、交互另行验收。报告分别列出 Git 推送、各平台的构建与部署、实际公开版本和线上功能结果。

## 独立后台与相关服务

独立后台运行在 `dcelysion-tencent` 的 `dc-admin-formal` 容器，经 Access 入口访问。按 [后台文档](../../admin/README.md) 与 [腾讯云运维](../../deploy/tencent/README.md) 准备候选、保护数据库与挂载数据，按变更执行迁移。分别核对所运行的版本、服务健康和受保护接口，结合改动验证匿名响应、登录态、资源及关键操作。Memos 等邻接服务的发布与验证按实际范围单独记录。后台若读取公开主站核验报告，按[后台报告契约](../../admin/README.md#可选的上线核验) 核对读取端版本与验证证据。

## OpenAI Sites

按 [AGENTS.md](../../AGENTS.md#git-与发布边界) 确认本次 Sites 发布范围。构建产生的原始 `dist/server/index.js` 通过 `ASSETS` binding 服务静态文件。正式共享 Release 已筛掉此入口，应使用保留入口的本次构建结果和 Sites 工作流。分别记录源码同步、版本保存、正式部署和目标 URL 的页面及资源验证，列明未实测的交互。

## 故障与回退

- 共享构建未发布 Release 时，根据目标 SHA 定位 Actions 的首次失败。平台下载或校验失败时保留当前生产版本，检查 Release 的 SHA、文件及摘要，修复原因后重跑对应任务。禁止将本地构建、旧演练包或手改资格字段作为替代。
- 平台任务显示成功但线上仍旧时，结合该平台的部署记录、实际托管方、DNS、缓存响应头和版本判断。传播期间设置总时限再复测。首页、资源、探针或两个公开树仍不匹配时，报告受影响的线路和具体证据。
- 需要回退时先记录当前 SHA 和实际承载方。Cloudflare、EdgeOne 与 GitHub Pages 恢复各自保留的已校验发布，若平台没有可直接恢复的版本，就按原发布流程分发已验证的对应 SHA 共享产物。临时腾讯托管将 `current` 原子指回保留的已验证目录。回退后用回退 SHA 执行严格核验并复查目标页面和资源。后台或 Sites 的回退使用各自的版本、健康检查及数据恢复流程。
