# 构建与验证参考

仅在任务涉及构建、依赖、生成资源或验证选择时阅读相关小节。路径以仓库根目录为基准；命令以当前 package.json 为准。

## 7. 构建、生成文件与外部依赖

使用 `package.json` 的 `engines.node` 指定的 Node.js 版本范围和 `packageManager` 固定的 pnpm 版本；`pnpm-workspace.yaml` 固定本地 store 并显式许可依赖构建脚本，`preinstall` 会拒绝其他包管理器。

```bash
pnpm dev                # Astro 开发服务器
pnpm check              # Astro 诊断
pnpm type-check         # TypeScript --noEmit --isolatedDeclarations
pnpm check:privacy      # 检查 dist 加密与隐私脱敏边界
pnpm check:links        # 离线/在线链接检查（CI 使用 --offline --strict）
pnpm check-fonts        # 检查现有构建产物的 WOFF2 体积
pnpm test:unit          # Node.js 单元测试（src/ 与 scripts/）
pnpm test:code-groups   # Playwright 代码组回归测试（端口 4336）
pnpm test:e2e           # Playwright 全站 E2E 测试
pnpm test:e2e:core      # 核心交互与搜索 E2E 测试
pnpm format             # Biome 格式化并写入 src 与 scripts
pnpm lint               # Biome 检查、格式化并写入 src 与 scripts
pnpm lqips              # 重新生成 src/constants/lqips.json
pnpm gallery-previews   # 生成最大宽度 1200px 的 AVIF 相册预览和映射
pnpm github-cards       # 重新生成 src/constants/github-card-data.json
pnpm sync:external      # 离线同步 Bangumi/VNDB/Bilibili/MAL 快照
pnpm sync:circle        # 刷新朋友圈离线快照 src/data/external/circle.json
pnpm sync:friend-weights # 核算友链权重
pnpm export:home-sync   # 导出个人主页同步数据
pnpm build              # prepare(媒体快照/GitHub卡片/LQIP) -> compile(Astro) -> optimize(Pio/字体/内联压缩) -> pagefind -> validate(字体/隐私) -> prepare-sites -> finalize-release
pnpm preview            # 预览 dist
pnpm new-post <name>    # 新建文章
pnpm new-dynamic ...    # 新建动态（别名 pnpm new-d）
pnpm admin:dev          # 启动独立后台开发服务（其余 admin:check/test/build/migrate/desk-fixture 见 admin/README.md）
```

构建注意事项：

- `pnpm-workspace.yaml` 把 pnpm store 放在仓库内，因此 `astro.config.mjs` 必须继续从 Vite watcher 排除 `**/.pnpm-store/**`；否则 Windows 启动时会遍历数万个依赖缓存文件。依赖安装或升级后应重启开发服务器，而不是依赖 store 文件的热更新。Cloudflare adapter 也只在设置 `CF_WORKERS` 时动态加载，普通 `pnpm dev` 和静态构建不应提前初始化 Wrangler/Miniflare。
- `pnpm build` 在 `prepare` 阶段先运行 `scripts/media-snapshot.ts` 校验 `src/config/manifests/media-distribution.json`（核对 `build-<sha>` 内容签名、探针条目存在性及 2 MiB 体积上限），签名不符或超限时阻断构建；更新快照的方法见 [同步与快照更新](../../deploy/tencent/media-routing.md#同步与快照更新)。
- `pnpm build` 会更新受版本控制的 `src/constants/lqips.json`，也可用 `pnpm lqips` 单独生成；脚本用图片内容 SHA-256 和处理算法版本检查缓存，同路径替换图片会自动重算。指纹及对应渐变保存在已忽略的 `cache/build/lqip-meta.json`，命中时直接恢复生成结果，不要求仓库中的生成 JSON 已同步。首次运行、清除此缓存或算法版本变化后重算；修改 `processImage` 时须递增 `LQIP_CACHE_VERSION`。处理失败保留旧渐变，但不把新图片指纹标记为成功。前端 JSON 结构不变。提交前检查生成差异，并保留此前任务外改动。
- `pnpm build` 会先更新 `src/constants/github-card-data.json`，只收集非草稿正文中的 GitHub 卡片，忽略代码示例与 HTML 注释。成功结果有效期为 24 小时，刷新元数据保存在已忽略的 `cache/build/github-card-meta.json`；`pnpm github-cards --refresh` 可强制刷新。瞬时 DNS/连接/超时、HTTP 429 和 5xx 会短暂等待后重试一次，仍失败时保留已有缓存。提交前检查差异是否合理。
- `pnpm gallery-previews` 是独立的媒体维护命令，不属于普通 `pnpm build`。它为已配置相册的本地图片生成最大宽度 1200px、不会放大的 AVIF 预览，把待上传文件写入已忽略的 `.gallery-previews/`，并更新受版本控制的 `src/constants/gallery-previews.json`。部署引用新映射的 HTML 前必须先上传并验证映射中的全部 R2 对象。
- `pnpm format` 与 `pnpm lint` 都带有 `--write`，且作用于整个 `src/` 和 `scripts/`。已有无关改动或只需验证少量文件时，优先使用 `pnpm exec biome check <相关文件>` 做限定范围的只读检查；不要为验证而改写任务外文件。Code quality 从 package.json 读取 Biome 固定版本并核对 biome.json 的 Schema，运行 `pnpm exec biome ci ./src --reporter=github --max-diagnostics=none` 可在本地复现完整诊断。
- `pnpm sync:external` 同步已启用且已配置账号的外源；`pnpm sync:external bangumi vndb` 指定来源，`--out <dir>` 指定输出根目录。账号和展示规则在 `src/config/externalSources.ts`；可选 API 地址覆盖为 `BANGUMI_API_URL`、`VNDB_API_URL`、`BILIBILI_API_URL`、`MAL_API_URL`，凭证 `VNDB_API_TOKEN`、`MAL_CLIENT_ID` 只供同步端读取。检查 `src/data/external/<source>.json` 与 `public/images/external/<source>/` 后一起交付；封面随静态站点打包，不进入双源库存。后台仅在配置 `ADMIN_EXTERNAL_SYNC_DIR` 后提供 owner 手动同步接口。
- `scripts/prune-pio-assets.ts` 在 Astro 构建后从 `dist/` 移除未启用的 Pio/Live2D 产物：Live2D 关闭时移除 `dist/pio/models/live2d` 及孤立的 `Live2DWidget` chunk；Spine 关闭时移除 `dist/pio/models/spine` 和 `dist/pio/static`；两者都关闭时移除整个 `dist/pio`，都启用时不裁剪。Live2D 关闭时 Vite 的 chunk 警告阈值为 700 KiB，用于容纳随后被删除的已知孤立 chunk，启用时仍使用默认 500 KiB。不要手工修改其输出。
- 字体子集脚本在 Astro 构建后扫描 `dist/**/*.html` 与 `dist/**/*.json`，输出到 `dist/_astro/fonts`。音乐播放页主体和本地歌单的字符交给全局正文字体；仅用于文章标题的字体无需收录这些曲目字符。MiSans 保留静态内容的首屏子集，其余原字体字符生成互不重叠的 `unicode-range` 分片，仅在昵称、评论、远程歌单等文字实际使用时下载；新增动态文字无需重建字体。分享海报在 Canvas 测量和导出前按正文、标题及作者文字显式等待字体加载。其他本地字体仍按构建内容生成子集。
- `scripts/check-fonts.ts` 在字体产物生成或从缓存恢复后执行，也可对现有产物运行 `pnpm check-fonts`。它定位 `dist/client` 或 `dist`，按输出 `@font-face` 关联哈希文件，每个 WOFF2 只计实际磁盘字节一次。MiSans、LXGW WenKai 各有预算，KaTeX、JetBrains Mono、Zen Maru Gothic 与 Inter 纳入总量。任一必需字体族缺失、没有非空产物、存在未归属文件或超限均失败。
- 默认上限依次为 **14.5 / 0.94 / 16 MiB**（1 MiB = 1,048,576 字节），基于现有产物 12,788,392 / 828,504 / 14,208,824 字节留约 19% 余量。可用正数 `FONT_BUDGET_MISANS_MIB`、`FONT_BUDGET_WENKAI_MIB`、`FONT_BUDGET_TOTAL_MIB` 分别覆盖；超限日志给出实际、上限及超出字节。调整预算前先核对构建产物，不用上调阈值掩盖重复字体。
- 独立后台的 `pnpm admin:build` / `admin:dev` 由 `admin/build/assets.ts` 自动生成 MiSans WOFF2 分片和后台专用 WebP 品牌图到忽略目录 `cache/admin-assets/`，再由 Vite 输出带哈希的资源。常用界面字符合并成一个分片，其余原字体字符全部保留并按 `unicode-range` 按需下载，因此新评论和新标题不需要重新构建字体。保留可变字重与 `font-display: swap`；不手改缓存或 `admin/dist/`。后台资源变更运行 `pnpm admin:check`、`pnpm admin:build` 和相关后台检查即可，不触发公开博客构建。
- `scripts/minify-inline-scripts.ts` 会在字体处理后压缩 `dist/` 中的内联脚本。
- Pagefind 只在完整构建后生成，因此开发服务器中的搜索可用性与生产预览不同。
- `scripts/prepare-sites-dist.ts` 在构建末尾生成 `dist/server/index.js`，供 OpenAI Sites 使用 `ASSETS` binding 托管静态产物；不要手工修改该生成文件。
- `src/constants/icons-data.json` 受版本控制，由 `src/components/common/Icon.svelte` 使用且被 Biome 排除；当前构建没有对应的生成脚本。
- 前台 Svelte 图标通过 `@iconify/svelte/offline`（配合类型声明）加载本地精简集合，独立后台 `admin/client/` 通过 `@iconify/svelte/dist/offline-functions` 与 `@iconify/svelte/dist/OfflineIcon.svelte` 注册和渲染本地图标；补图标时从已安装的集合提取，不加入运行时 Iconify API 请求。
- GitHub 卡片、外源同步和 OG 字体流程可能访问外部服务。普通构建不请求 VNDB API，外源页面只消费本地快照：缺失走不可用状态，损坏直接报告文件路径和原因。
- `scripts/quarantine-bad-posts.mjs` 会移动文件且不是常规构建步骤，未经明确要求不要运行。

### 加密与公开文本

- 文章未填 `encrypted` 时，从是否填写非空 `password` 推导状态。以下 frontmatter 阻断构建：`encrypted: true` 缺少有效密码、显式填写了空字符串或全空白密码、`encrypted: false` 同时有非空密码、非空 `passwordHint` 没有有效密码。公开文章应省略密码字段；错误仅指出字段和原因。旧文未填密码时归一为空字符串且不加密。
- `/llms.txt` 与 `/llms-full.txt` 都在构建期预渲染，并显式排除草稿和加密文章，与开发/生产模式无关。索引列出固定页、由 `pageRegistry` 与页面开关决定的导航、全文入口及完整公开文章清单。标题与正文仍公开、但不想汇入全文的文章可用 `llmExclude: true`；它仍出现在索引。
- 全文保留可读 Markdown，移除顶层 MDX/Markdown 模块语句和成对的 `<llm-exclude>...</llm-exclude>` 区段。两种围栏代码和行内代码中的标签示例原样保留；未闭合的排除区段报告文章 ID 并阻断构建。此标签只影响全文导出，不会隐藏网站文章中的内容。
- 公开 Release 的根文件白名单精确包含 `llms.txt` 与 `llms-full.txt`；`public-blog.yml` 在发布前检查两者存在且非空。


## 10. 验证要求

按受影响的执行路径选择验证；下表列出各类变更的起点。已有检查覆盖同一风险时无需重复，纯文档任务不触发应用构建。

| 变更类型 | 建议验证起点 |
| --- | --- |
| 文档或纯配置注释 | 检查差异和引用路径 |
| TypeScript/组件逻辑 | `pnpm check` + `pnpm type-check` |
| 路由、内容 schema、Markdown 插件或页面生成逻辑 | `pnpm check` + `pnpm type-check` + `pnpm build` |
| 图片、字体、搜索索引或其他参与生成流程的资源 | 完整 `pnpm build`，并检查 LQIP、缓存和 `dist/` 差异 |
| 不参与生成流程的静态资源 | 检查引用路径；按影响范围决定是否需要完整构建 |
| 仅样式、间距或颜色微调 | 用 `pnpm dev` 或 `pnpm preview` 检查受影响页面和相关主题/尺寸；涉及构建期行为时再加 `pnpm build` |
| 组件逻辑、交互、Swup 生命周期 | `pnpm check` + `pnpm type-check`，并用 `pnpm dev` 或 `pnpm preview` 验证受影响组合；涉及构建期行为时再加 `pnpm build` |
| 搜索、字体子集、RSS、OG、部署产物 | 必须完整 `pnpm build`，必要时检查 `dist/` |

- `pnpm test:unit` 用 Node.js 测试运行器执行 `src/` 和 `scripts/` 下的现有单测，适用于已有用例覆盖的逻辑和构建脚本。
- `pnpm admin:test` 用 Node.js 测试运行器执行 `admin/tests/*.test.ts`，用于独立后台逻辑和服务接口。
- `pnpm test:e2e` 用 Playwright 针对本地 `dist/` 预览执行 `tests/e2e/`，用于 Swup、搜索和音乐等浏览器交互。使用包含本次改动的构建产物。
- `pnpm check:links --offline --strict` 离线检查站内链接；`pnpm test:e2e:core` 运行全部搜索用例和标记为 `@core` 的关键交互。PR 在 Node 22 构建后运行这两项；主仓库推送到 master 时在 Node 24 检查链接，并下载同一提交的共享 Release 运行浏览器测试，不另建生产包。

用局部脚本解析或转换 `.astro` 文件前，先查看 `node_modules/astro/package.json` 确认已安装的 Astro 声明了哪个编译器依赖，再从 Astro 的模块上下文解析该依赖。当前使用 `@astrojs/compiler-rs`，可在 ESM 脚本中从 `node:module` 导入 `createRequire`，并用 `createRequire(import.meta.resolve('astro')).resolve('@astrojs/compiler-rs')` 定位入口，避免误用 `@astrojs/compiler`。检查 AST 时，先查看 `parse()` 实际返回的节点类型及结构，再编写断言。

若某项验证因外部 API、网络或缺少部署变量无法执行，应明确记录未验证项和原因，不要把环境失败描述为代码通过。

## 本地预览启动与故障处理

适用于 Astro 开发服务器、构建预览和独立页面样式预览。按以下顺序执行：

1. **检查端口与已有服务**：启动前确认目标端口及所属进程；已有服务属于本任务且响应内容正确时直接复用。端口被占用时先辨认进程，不盲目重复启动，也不批量终止 Node 进程。只停止已确认属于本任务的失效服务；其他任务的服务保留，必要时选择空闲端口。
2. **保持服务持续运行**：优先使用可持续运行、可读取日志的终端或工具会话，记录会话标识、工作目录和实际监听地址。不要假设启动命令退出后其后台子进程仍会存活。仅供本机查看时绑定 `127.0.0.1`；需要后台启动时隐藏窗口并保留标准输出与错误日志。
3. **确认就绪后再打开**：等待 ready，并以有超时的请求检查实际目标页面及本次改动涉及的关键 CSS/JS/图片。确认状态码、内容类型和内容符合预期，避免将兜底 HTML 的 `200` 当作资源加载成功。探测本机地址时绕过代理，例如 `curl.exe --noproxy "*" --max-time 5 <URL>`。就绪检查设置总时限，不无限轮询。
4. **打开已验证的地址**：检查通过后再打开浏览器，优先复用对应预览标签页；端口变更时提供新地址，避免反复打开旧地址。HTTP 检查通过只证明服务可访问，视觉和交互验收仍以实际浏览器结果为准。让用户继续查看时保留服务，任务结束不再需要时清理本任务进程。

失败时先分类，再选择下一步：

- `EADDRINUSE`：端口已被占用；核对进程归属和响应，不直接重试同一启动命令。
- 已监听但请求超时：保留服务日志和请求错误，分别检查进程是否响应、代理和沙箱访问边界。监听成功不等于 HTTP 服务可用，也不能仅凭一次超时断言是浏览器或沙箱缺陷。
- Astro 开发监听保留源码热更新，跳过 `.tmp/` 和 `astro.config.mjs` 中列出的历史测试副本、源码快照与发布包；不是排除整个 `cache/`。临时预览副本放在 `.tmp/`，不要把开发源码放在这些已排除的目录中。首次页面请求还可能在编译模块：查阅同一次启动日志，以有总时限的实际页面及资源响应区分冷编译与服务无响应，不反复重启。
- 服务退出或连接被拒绝：读取退出码与日志，检查启动错误和进程生命周期；不要只重新打开浏览器。
- 具体证据指向沙箱限制时，仅对已授权的预览启动或检查申请必要的沙箱外执行，并复测；不为预览全局关闭沙箱或更改防火墙。审批拒绝时说明阻碍，不绕过限制。
- 页面能访问但资源或样式错误：检查资源路径、响应内容和缓存，确认预览使用本次修改的文件；不要把服务重启当作所有样式问题的解决办法。

同一方法失败且没有新证据时，不重复尝试；交付时区分“进程已启动”“HTTP 已验证”“浏览器已验收”，并注明尚未完成的部分。

## 部署状态核验

- 仅 master 的共享构建跨运行复用 Astro 转换图片和字体子集。图片缓存只保留与本次公开输出一致的转换结果；字体通过 `BLOG_FONT_SUBSET_CACHE=1` 开启，缓存位于 `cache/build/font-subsets/`。每次仍扫描页面字符、重写字体引用并校验公开产物。源图、转换参数或字体子集输入变化时重新生成受影响的产物；冷缓存也能构建。两类缓存都不以提交 SHA 作为唯一标识，未变化的产物集不会为每次提交重复保存。
- `.github/workflows/public-blog.yml` 在 GitHub 云端完整构建一次；成功后 `scripts/finalize-blog-release.mjs` 筛选公开文件、生成固定探针及提交/公开树摘要。正式压缩包只保存一份共同静态资源及两端配置，下载器校验完整清单后按目标平台生成 dist，EdgeOne 不复制 Cloudflare 专用 `_headers`，旧版双份资源包仍可校验。归档和下载共用 `scripts/release-size.mjs`，限制压缩包为 1 GiB（1024 MiB）、展开流为 2 GiB（2048 MiB）。任一超限都阻断对应操作。Actions 摘要列出两项占比及公开目录的文件体积。任一占比达到 80% 或单个目录相对缓存构建增长至少 10 MiB 时预警。首次运行或缓存未命中时只列绝对值。检查通过后，按完整提交发布到 `blog-<SHA>` Release，并附压缩包 SHA-256；不含后台或私有文件。本地普通构建跳过正式打包，不启动腾讯后台 builder。
- 共享构建及 PR 完整构建缓存 `cache/build/lqip-meta.json` 与 `cache/build/github-card-meta.json`，按运行系统、锁文件及生成脚本隔离，并跨提交恢复最近可用缓存；图片内容指纹和 GitHub 卡片 TTL 仍决定各条目是否可复用。依赖安装任务另外缓存 `.pnpm-store/v11`，按系统、架构、锁文件、workspace 和 package 配置隔离，仍执行 `pnpm install --frozen-lockfile`。后台生成资源单独缓存 `cache/admin-assets`，按字体、品牌图、后台源码、生成器和锁文件失效；生成器仍校验自身内容签名。不缓存整个 `cache/`、`node_modules`、源码生成 JSON 或正式发布包。
- master 推送只由 `public-blog.yml` 执行一次完整博客构建，并在发布 Release 前检查首页、Pagefind、字体、公开探针及原始 Sites 入口。`build.yml` 在 master 保留后台检查/测试/构建和 Node 22/24 类型检查；完整构建及 Astro 兼容构建矩阵仅在 PR 运行。代码组浏览器测试在 `.tmp/code-group-test` 单独构建，仅额外生成代码组草稿的测试路由，不进入公开构建。
- GitHub Pages 的 `deploy.yml` 不再安装依赖或重建博客，使用 `node scripts/download-blog-release.mjs cloudflare` 下载并校验同一提交的公开包，添加 `.nojekyll` 后沿用 Pages 上传/部署步骤。最多等待 Release 10 分钟；构建失败、包缺失或校验失败时不部署。共享发布和 Pages 手动触发仅允许 master；Pages 重跑可复用已有同提交 Release。首次引入此流程时需要让该提交的共享构建成功发布 Release。
- EdgeOne 根 `edgeone.json` 跳过依赖安装，仅运行 `scripts/download-blog-release.mjs edgeone` 下载同提交的云端包，校验压缩包、清单、版本再生成 dist；Cloudflare 默认分支的构建命令使用同一脚本的 cloudflare 模式，部署命令保留 Wrangler。Release 尚未生成时最多等待 10 分钟，失败不切换生产。两端不再分别执行 MDX 构建，以避免 EdgeOne 磁盘/内存不足及产物漂移。
- 双源发布目标：EdgeOne（国内线路）使用唯一规范域 `https://blog.dcelysion.cn`，Cloudflare（海外线路）使用加速入口 `https://blog.elysion.moe`，旧 `blog-eo.dcelysion.cn` 不再作为发布目标。Cloudflare 仅对海外域加 `X-Robots-Tag: noindex, follow`；这条收录规则需单独验收，不属于严格版本/探针检查。
- **临时切换记录（2027-01-01）**：因 EdgeOne GitHub 关联项目 `dcelysion-blog` 用完月度 300 分钟免费构建时长（将于 **2027-01-09** 重置）且不支持直接上传静态产物，规范域 `blog.dcelysion.cn` 目前已临时切至腾讯云服务器 `dcelysion-tencent`（`124.220.196.115`，Cloudflare DNS 为 `A` 记录 `DNS only`），由 `/etc/nginx/sites-available/dcelysion-blog-static` 托管 `/srv/dcelysion/blog-static/current` 静态包（使用 Let's Encrypt 证书，保留完整 `/__route/*` 与 `/_astro/*` 响应头，无 `noindex`）。
  - **临时期间发版与验收**：推送 `master` 并等待 `public-blog.yml` 发布 `blog-<SHA>` Release 后，国内主站不会自动更新，需登录 `dcelysion-tencent` 下载校验对应 Release（`edgeone` 模式，不含 Cloudflare `_headers`）解压至新目录并原子切换 `/srv/dcelysion/blog-static/current` 软链，随后照常运行 `node scripts/verify-blog-route.mjs --expected-sha <完整40位提交SHA>` 核验双站。
  - **联动影响**：`public-blog.yml` 末尾的自动 IndexNow 通知依赖 `blog.dcelysion.cn` 版本匹配，在手动更新服务器静态包之前会自动跳过；报告双站状态时请注明国内站当前由腾讯云临时静态托管承载。
  - **切回步骤**：待 EdgeOne 额度重置（或改建 `Upload` 直传项目）切回时，将 `blog.dcelysion.cn` DNS 恢复为 `CNAME blog.dcelysion.cn.pages.dnsoe6.com`（DNS only），验收通过后按需停用 `dcelysion-blog-static` 站点与清理 `/srv/dcelysion/blog-static`。
- 发布后必须核对 `/__route/version.json` 的完整提交和 `publicTreeSha256`，以及固定探针字节/头。未通过时继续禁用自动选路；旧演练包不得上传。自动发布包是公开站点内容，不得将源码、环境文件或后台包加入 Release。
- Astro 构建会生成并核验现有 `sitemap-index.xml` 和子地图。文章的 `lastmod` 使用文章页已有的更新时间，未声明更新时用发布日期；草稿、加密及标记 `noindex` 的文章不进入地图。校验要求地图包含规范首页和每篇应公开文章，并拒绝镜像地址和不匹配的日期。Google Search Console 继续使用现有地图地址，无需每次发布重新提交。
- 正式博客可在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Variables** 设置 `INDEXNOW_KEY`，填写 8–128 位字母、数字或连字符组成的随机站点验证值。它会作为公开验证文件 `/indexnow.txt` 随云端产物部署，不是后台令牌，不要复用任何凭据。未设置时跳过 IndexNow，不影响发布。发布后仅在 EdgeOne 规范域 `blog.dcelysion.cn` 的版本和验证文件匹配时，向 IndexNow 通知新增或渲染结果有变的公开文章；不发送 Cloudflare 海外入口的 URL，也不发送草稿、加密或撤下文章，不改变 Sitemap。首次运行或缓存缺失时以当前公开文章建立基线。通知错误只影响通知，不阻断部署；HTTP 200/202 表示 API 接受请求，不等于收录，后续可在 Bing Webmaster Tools 的 IndexNow 页面查看。
- 使用 `node scripts/verify-blog-route.mjs --expected-sha <完整40位提交SHA>` 做只读严格发布核验，显式指定本次发布目标。它核对 Cloudflare / EdgeOne 两站在两个首页 Origin 下的完整 `sourceRevision`、`blog-<SHA>` Release ID、`deploymentEligible: true`、`buildProvenance: github-actions`、一致的 `publicTreeSha256`，以及版本响应头、固定探针声明、实际字节和响应头。JSON 中 `passed: true` 且退出码为 `0` 才表示这些公开版本/探针检查通过；不匹配、网络错误或无法确认返回 `1`，参数错误返回 `2`。无参数命令及 `verifyBlogRoutes()` 保留逐项诊断结果，不作为发布门禁；合成用例可运行 `node --test scripts/verify-blog-route.test.mjs`。
- 上述核验不改变路由资格或生产设置，也不替代平台工作流状态、目标页面内容与功能验收；后台、Memos 和 Sites 的发布及验证应分别记录。

- 按实际发布平台、同一仓库和完整提交 SHA 核验。Cloudflare Workers 查看 [Check Runs](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference) 中的 `Workers Builds: dcelysion-blog`（App：`cloudflare-workers-and-pages`），`completed` / `success` 表示构建通过。
- GitHub Actions 为空不能据此判断 Cloudflare 部署异常；GitHub Pages 单独核对其部署工作流。
- Git 推送、平台构建、生产部署和线上验证分别报告；构建通过不能替代生产版本及线上内容核验。

## Windows 检查阻碍的处理

- 遇到 `split writable root sets`、`helper_unknown_error` 或 `setup refresh`，先判断是否在命令启动前失败。这属于 Codex 沙箱启动问题；同一错误出现后不要靠换引号、换工作目录或重复启动构建碰运气。只对已授权的具体操作走工具审批；审批拒绝时停下该操作。Windows 后端配置应结合当前官方文档和探针验证，不能通过关闭隔离来修复。
- 修改 Codex 沙箱配置后，现有任务可能仍使用启动时的配置。用新进程验证配置读取，并在应用重新加载后复测普通命令和文件修改；一次 CLI 成功不代表当前任务或浏览器已恢复。
- `corepack pnpm` 在 `corepack/v1/pnpm/...` 路径报 `ENOENT` 时，先核对 `packageManager` 固定版本及缓存位置，沙箱可能重定向缓存。仅为已授权命令临时将 `COREPACK_HOME` 指向已确认可用的缓存根目录（`v1` 的上一级），核对版本后执行并恢复原环境值。缓存不可用时可用已安装的项目工具入口做局部检查，不因缓存定位错误重装依赖或更改全局配置。
- 测试或枚举受阻时，读首次失败的操作、路径和错误码。按日志分别判断是 `mkdtemp` 无法创建临时目录、`symlink` / junction 无法创建目录链接、转换缓存初始化或 `rename` 失败，还是用例已执行后断言不符。夹具或缓存受阻时记录已通过、失败及未执行的项，保留原有用例和断言。同一权限条件下停止原样重试；仅在原授权范围内、相关执行条件变化后定向复验受影响项。
- PowerShell 中含正则、SVG、引号或多行逻辑的 JavaScript，不拼成长串 `node -e`。使用单引号 here-string 写入临时脚本再运行，或通过标准输入执行；临时脚本使用项目依赖时放在项目内的临时目录并在完成后清理。先检查语法，再运行有写入的脚本。
- `rg` 返回 1 可能只是没有匹配，需结合输出判断；Windows 文件通配优先使用 `rg -g`，不要假设 shell 会展开 `astro.config.*`。限定源码路径，避免扫描压缩资源或输出 base64 到检查日志。
- 首次需要额外 CLI 时先用 `Get-Command` 探测。没有 `gh` 时，公开仓库的只读检查可直接用 GitHub REST API；需要身份权限时使用已授权连接，不能把工具缺失当成部署失败。部署结果按上方“部署状态核验”小节判断。
- Astro 若因遥测目录权限失败，仅为该命令设置 `$env:ASTRO_TELEMETRY_DISABLED='1'`；`uv_os_get_passwd` / `ENOMEM` 需先排查沙箱身份与运行环境，不据此修改业务代码或重装依赖。开发服务器等到 ready 后再访问目标路由；同一工作区不要并发安装依赖或运行会写相同产物的构建。
- 生成步骤失败后，先确认目标文件存在再预览或读取；调用库方法前核对本项目版本是否提供该 API。历史日志按任务和错误摘录，避免整份工具输出进入上下文。
