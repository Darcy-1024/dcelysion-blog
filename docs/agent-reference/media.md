# 媒体与 R2 约定

仅在修改音乐、视频、相册资源或站点域名时使用。路径以仓库根目录为基准；执行线上操作仍遵循根目录 AGENTS.md 的授权边界。

### 日常创作与管理（后台重构第二阶段）

- 壁纸、音乐分别编辑现有清单。新增壁纸图片与音乐封面采用 AVIF，MP4 与音轨按各自格式核对；移除只标记清单项，回收站恢复原标识，不直接清理对象。私存不等于对访客生效。
- 新增或替换音乐封面时，须同步维护 `src/config/manifests/music.json` 顶层的 `coverPalettes`（按封面 URL 去重保存四角色 OKLCH 色板与轻量 `blurDataUrl` 预模糊纹理，供 `/music/` 全屏播放页动态主题色使用；站内其余播放器组件继续跟随博客主题色）：
  - **本地修改清单**：执行 `corepack pnpm exec tsx scripts/generate-music-palettes.ts`（按 SHA-256 指纹增量处理新封面并保留已有 `override`；需强制重算时加 `--force`）。
  - **独立后台维护**：上传或更换封面后，在音乐编辑界面点击「提取 / 重新取色」（`POST /api/configuration/music/extract-palette`），并可按需微调 `override` 或恢复自动；保存/发布时会自动保留配色并同步转换受管封面键。未预计算的外部封面由前台离屏 Canvas 自动兜底（受目标域 CORS 限制）。
- 主站构建通过 `src/utils/automatic-gallery.ts` 从未移除的壁纸图片和公开文章正文提取插图。已知内容哈希优先合并，否则按原地址合并。与既有公开相册内容一致的本地图复用其原图和预览地址，其余本地图生成宽度最多 1200px 的 WebP，正文中的资源不变。每次构建重算，最后一处公开引用消失才退出。
- `/gallery/automatic/` 与 `/gallery/automatic.json` 均为公开输出。文章草稿、加密正文、受保护地址、视频和音乐封面不能成为收录来源。后台只读已核验发行版本，见 [核验挂载](../../admin/README.md#可选的上线核验)。私有稿和加密文章不能借发布提升受管附件为公开对象。

### 后台受管媒体（第四阶段）

- 独立媒体库位于 `admin/`，支持受保护原件、图片预览、私有R2同步与固定发布依赖；配置/API/迁移/恢复详见 [后台说明](../../admin/README.md)。私有桶与公共桶必须分离，上传完成不意味着附件公开。
- 公开副本仅在明确发布确认后交付到受限公共目录/R2不可变键，核对大小、MIME和实际SHA-256，R2分发地址也须验证；媒体失败阻止引用页面推送。腾讯目录副本准备并不证明公网入口开放；第8阶段已实现本地双来源选路，必须再通过逐对象HTTP版本回执及容量许可，默认未启用腾讯。
- 回收站仅软删除/恢复，不删除服务器/R2对象；固定任务、草稿和保存回执保留引用，历史索引不完整时永久清理禁用。现有歌单/相册/壁纸URL不重写、不自动托管，也未批量迁移。
- 历史本地测试使用临时目录、PGlite与显式mock。2026-10-04 另已通过真实专用PG与四用途R2的私有同步、明确发布、公开HTTPS交付及关闭重开读取；腾讯公网双来源仍未联调，后台尚未正式上线。

### 受管新媒体的用途分桶（2026-10-04）

- 新上传要求选择 `article/gallery/wallpaper/music`。文章默认 article，壁纸管理固定 wallpaper，音乐管理固定 music。服务端校验用途与实际文件类型。壁纸图片和歌曲封面可用经校验的原始 AVIF 或全尺寸 AVIF 派生文件，原件留在私有存储。壁纸管理允许 MP4，音乐管理支持 MP3、FLAC 和 WAV。未配置的用途不能上传，不接受客户端指定桶名或端点。
- 共用 `dcelysion-admin-private` 私有暂存桶，上传/保存均不公开。明确发布后才复制到用途目标：article→`dcelysion-admin-public`/`admin-media.dcelysion.cn`；gallery→`dcelysion-gallery`/`gallery.dcelysion.cn`；wallpaper→`dcelysion-wallpapers`/`wallpapers.dcelysion.cn`；music→`dcelysion-music`/`music.dcelysion.cn`。本轮已实际核对这四桶和域名，保留历史媒体与URL。
- 用途白名单配置为 `ADMIN_MEDIA_DESTINATIONS`，每项固定bucket、prefix、publicBase与统一publicRoot内的腾讯子目录；原图/预览继承用途。记录与发布计划保存版本和完整目的地，重试沿用记录，不随之后配置变化换桶。更改用途须新媒体ID/新版本和新的明确发布动作，没有静默搬迁接口。
- 无用途的旧记录和已固定旧计划保留原全局桶/URL兼容路径，不根据扩展名推断用途，也不批量迁移。新记录没有目的地时明确报错。
- 分发清单采用逐对象固定两源URL。腾讯edge私有索引可记录相对子目录，但公开清单不包含服务器绝对路径；腾讯回执或容量许可缺失时仍不产生双来源资格。部署配置及验证边界见[真实接入记录](../plans/2026-10-03-admin-runtime-integration.md)。

### 后台配置清单（第五阶段）

- 曲目、壁纸、相册元信息和五项站点显示设置位于 `src/config/manifests/`。壁纸使用 `gallery.json` 的 `wallpapers`，保留桌面、手机及各自的图片和视频地址。管理后台先保存私有 JSON 修订，经发布后前台才读取更新。回收站保留原文件与历史引用，未公开的移除项只留在私有草稿里。具体字段、清单契约和发布门禁见 [后台说明](../../admin/README.md)。
- 相册有显式 `photos`（包括空数组）时由数组决定内容及顺序，不重新扫描目录补回图片；没有该属性时保留旧扫描/urls.txt。既有哈希对象键和预览 URL 保持；受管新图用真实媒体库预览，Fancybox 仍读 original，移除引用不删除历史对象。

### 音乐、壁纸与相册媒体的 Cloudflare R2

- `src/config/musicConfig.ts` 的当前歌单通过 Cloudflare R2 存储桶 `dcelysion-music` 及 `https://music.dcelysion.cn` 提供音频和封面。`src/config/backgroundWallpaper.ts` 的视频壁纸使用独立存储桶 `dcelysion-wallpapers` 及 `https://wallpapers.dcelysion.cn`；对象按 `desktop/`、`mobile/` 前缀组织，可为不同终端配置独立裁剪版本和主体位置。`src/config/galleryConfig.ts` 将本地相册映射到 `dcelysion-gallery` 及 `https://gallery.dcelysion.cn`，对象按 `<album-id>/` 前缀组织。
- `public/assets/music/`、`public/assets/videos/` 和 `public/gallery/` 只作为本地工作副本、构建清单或 LQIP 来源；必须保留并提交 `public/.assetsignore`，使 Workers Static Assets 上传排除音乐/视频目录与相册媒体文件，同时保留构建生成的 `dist/gallery/**/index.html` 相册路由。该文件不等同于 `.gitignore`，暂存前仍须检查媒体二进制。
- 相册详情页瀑布流和相册列表封面优先加载 `gallery-previews.json` 登记的最大宽度 1200px 预览，点击 Fancybox 仍加载原图；顶部横幅、第三方 `urls.txt` 外链和未命中映射的图片继续使用原地址。预览对象按映射中的内容哈希键从 `.gallery-previews/` 非破坏性上传；必须先确认全部预览对象的 HTTP 状态、图片 MIME、尺寸和长度，再部署引用它们的页面，并验证 Fancybox 打开的仍是原图。
- 相册远端原图使用内容哈希文件名和版本化长缓存；新增或替换本地图片后，先非破坏性上传对应新键，再生成预览、上传映射列出的预览对象，最后构建并确认页面 URL 和浏览器显示。不要用会删除远端对象的初次同步命令；相册密码只保护页面展示，不是 R2 对象鉴权。
- R2 视频使用 H.264 + `yuv420p` MP4，写入 `video/mp4` 和版本化长缓存头，并启用 faststart；上传后必须验证自定义域名的 `206 Partial Content` Range 响应和实际播放。
- 新增或更换站点访问域时，必须同步公开媒体桶 R2 CORS 的精确 Origin。双源目标为 EdgeOne 规范域 `https://blog.dcelysion.cn` 和 Cloudflare 海外入口 `https://blog.elysion.moe`，保留 `https://dcelysion-blog.lin507793465.workers.dev`、`http://localhost:4321` 和 `http://127.0.0.1:4321`。本次仅修改仓库配置，未修改线上 R2 CORS。先添加海外域，确认新双源的媒体访问通过后，再随旧入口退役移除 `https://blog-eo.dcelysion.cn` 的 CORS 规则。规则变化后清理对应媒体域名的 CDN 缓存；音视频验证 Range/实际播放，相册验证 HTTP 200、正确图片 MIME/长度和实际显示。
- 2026-10-11 已通过官方 MCP 为 music、wallpapers、gallery、admin-public 四个公开桶添加当时的新域 `https://blog-eo.dcelysion.cn` 的 GET/HEAD 规则并回读，按四个媒体域名刷新缓存；当时的接入与播放/显示验收状态见 [阶段 A 交接](../plans/2026-10-11-blog-routing-stage-a-handoff.md)。

### 音乐歌词同步与命名规范

以下命令均以 `corepack pnpm exec tsx scripts/sync-music-lyrics.ts` 开头。

- `--scan` 离线统计曲目。`existingLyrics`、`instrumental` 与 `missing` 分别统计未移除的普通歌词、纯音乐标记与缺歌词曲目。
- `--dry-run [--local-dir <dir>] [--source <local|netease|lrclib|all>] [--no-probe-duration] [--limit <n>] [--track <id>] [--out-dir <dir>]` 跳过已移除和已有歌词的曲目。默认 `--source all`，依次查本地、网易云音乐和 LRCLIB，前一来源已有高置信度匹配时跳过后续来源。本地按曲目 ID、名称、歌手加曲名或音频文件名匹配 `.lrc` 及 FLAC、MP3、WAV 内嵌同步歌词。网易云候选将相差最多 150 ms 的原文和译文写成同时间戳双行，优先采用带译文的高置信度候选。
- 曲目缺少可用时长时，向 HTTPS 音频地址请求前 64 KiB。R2 的 FLAC 通过 STREAMINFO 样本数和采样率计算时长，其他格式视头部信息尝试解析。成功结果按音频 URL 缓存到输出目录的 `duration-cache.json`，失败时继续处理。完全离线检查用 `--source local --no-probe-duration`，仍可复用已有时长缓存。
- 候选、含 `summary` 的 `report.json` 与 `approved.draft.json` 默认写入 `.tmp/music-lyrics-sync`。审批草稿预填高置信度候选的 `lrc`、网易云纯音乐提示的 `instrumental`，其余预填 `skip`。纯音乐提示保留 `review` 状态。人工核对后在同一目录另存确认清单，再进行校验或回填。
- `--validate --approved <path>` 离线校验人工清单。清单为 `{ trackId, action, lrcFile?, url? }` 数组，也可用 `{ baselineSha256, entries }` 携带报告基线，阻止基线发生变化后误用旧清单。`action` 支持 `lrc`、`instrumental` 和 `skip`。`lrc` 需要 UTF-8 文件，路径相对于确认清单，文件经校验后可复用人工确认的 HTTPS URL。计划上传时可在校验命令加 `--upload-r2` 检查待上传条目，校验期间保持离线。
- `--apply --approved <path> [--upload-r2] [--bucket <name>] [--public-base <url>]` 按曲目 ID 回填歌词字段。没有可信 URL 的 LRC 必须显式上传，默认目标为 `dcelysion-music` / `https://music.dcelysion.cn`。人工确认纯音乐后写入 `[00:00.00]纯音乐`。

对象键为 `lyrics/<trackId>-<hash12>.lrc`，取规范化 UTF-8（无 BOM、LF 换行）文件 SHA-256 的前 12 位，报告记录完整哈希。上传使用 `text/plain; charset=utf-8` 和 `public, max-age=31536000, immutable`。公开音乐桶的 `.lrc` 对象沿用现有 `dc-public-media-sync.timer` 双源同步，完成腾讯副本与回执校验后才具备双源资格。

### 全部自有公开媒体接入（2026-10-12 新增阶段）

- 显示设置与 `/music/` 右上角设置弹层共用同一 `MediaRouter` 实例并保留首次自动选路：区分「会话线路偏好（自动 / 海外线路 / 国内线路）」与 10 秒容量许可有效期（拒绝或异常冷却 30 秒），面板中区分回显当前歌曲实际来源与后续偏好。自动模式下大体积或无损音频（FLAC、WAV 或 ≥ 4 MiB）保守优先走 `r2`；手选 `tencent` 在许可有效期内生效，过期或拒绝时实际请求回退 `r2` 但保留用户偏好并后台按需刷新许可。
- 正常播放时切换偏好或重新测速不打断当前歌曲。实际请求在尚未播出时失败，可在容量许可范围内尝试一次同曲备用源，必要时先刷新许可；已播出后不自动换源。失败后停在当前歌曲，不按定时器跳歌。点击播放可重试；`/music/` 报错时手选可用的国内或海外线路会直接重试当前双源歌曲。出错或持续缓冲超过 10 秒且存在备用源时，仍可原地切线续播。
- 构建快照中的歌曲须与已验证的公开分发清单按完整 URL 匹配，保留原条目的双源地址、大小、MIME 和 SHA，不根据文件名推算备用地址。远端清单异步加载（10 秒上限），不阻塞首播；加载失败时保留构建快照，未登记歌曲只能使用原地址。
- 独立公开同步替代此前仅两张图片的范围限制：显式扫描 article/gallery/wallpaper/music 四个公开桶，包含音视频、原图/预览、`.lrc` 歌词及 `music/motion/*.bin`（`application/octet-stream`）音频律动数据；不读取 private 桶、草稿或后台原件。测试对象与第三方 VNDB/外链例外明确排除，不迁移第三方内容。
- 已发布静态站中的自有图片复制到 article 桶内容寻址的 `site-assets/<SHA256>/<文件名>`，原站内路径保留为与公开 revision 绑定的 aliases；不改正文和既有 R2 URL。`scripts/package-public-blog.mjs` 从可信公开产物生成 `__route/public-media.json`，不会将源文件或私有路径放入公开清单。
- 独立同步成功后核对腾讯落盘 SHA/大小/MIME，原子安装服务器索引，逐对象 HEAD、音视频首尾 Range 和各 MIME/大小代表 GET 验收成功后，发布脱敏的固定 R2 `media-routing/distribution-v1.json`。前台只加载一次有界清单；远端清单不能更改策略、容量端点或探针。原图、预览、响应式候选分别登记。
- `dc-public-media-sync.timer` 每小时检查新增公开对象，新主站 revision 触发公开图片清单同步；不会将上传的私有图片自动公开，不调用 MDX/后台一键发布。新增文件必须先完成正式公开或可信 GitHub 静态发布，才满足触发条件。前端首次接线需要 GitHub 发布，之后仅资格更新不需要 Git 提交。
- 初始盘点 152 个真实 R2 对象与 276 个公开本地媒体文件；47 个本地 VNDB 等第三方素材列为例外。副本已准备，正式登记/前端发布与浏览器验收的实际状态见本地新增阶段交接，不能以准备数量宣称全部上线。R2 默认、容量许可、至少20%优势、小图探针及播放来源锁定保留，EdgeOne 不作为媒体源。

### 第八阶段：媒体双来源与会话选路（历史实现与第四阶段回执）

- 恢复上线第四阶段已正式发布：两博客域公开revision `86156d76`、同一公开树，源码enabled=true、65536探针、auto选路；腾讯服务/容量广告均开启。聚合512KiB/s、并发4、250GB响应体月预算，保留全机5Mbps及原账本。只登记两张真实图片，历史音视频保持R2；已开始加载的媒体保留原来源。见[第四阶段交接](../plans/2026-10-10-launch-stage4-handoff.md)的正式回执、浏览器限制与回退。下方320KiB/s/并发2描述是历史设计，非当前正式配置。

- 旧后台 `media-distribution.json`由固定发布工作器生成，原图/预览单独核对公开Keys、腾讯Keys及deliveryReceipts的hash/大小/MIME，不能靠替域名推测存在。与配置/正文候选和构建输入同一快照；私有、单来源、旧外链不参与。当前全量公开媒体采用上方独立流程，旧“不扫描迁移真实媒体”限制不适用于此次已授权范围；两套索引分属隔离目录，未来恢复后台发布时须设计合并。
- `settings.json.mediaRouting`只含有限策略；默认disabled/R2。每标签sessionStorage保存pending/ready，Swup、前后退与刷新复用；没有定时/网络变化自动重测。存储不可用内存降级，设置显示刷新复用受限。手动重选只影响之后未发起的加载。固定腾讯仍须本轮公共容量许可；拒绝/未知回R2，固定R2不竞速。
- 覆盖Rehype正文惰性图片、ImageWrapper/CoverImage、相册网格/原图、动态feed/图库、完整已映射srcset、Fancybox可见及邻页、BGM音频/封面/歌词文件与视频壁纸active/standby。已有src资源保持默认；lazy在构建期去除JS路径的src，noscript保留可见默认。未映射响应式转换候选保留原行为。
- 每次加载备用最多一次、不改首选；播放过的audio/video暂停后仍不自动换源，用户按现有播放控件重新加载才建立新尝试。循环、进度与换歌不触发测速；已有standby下载不因手动选择重置。
- 部署地址与公共容量端点不能在后台表单指定。腾讯服务只读公开索引；历史应用设计为全部受控媒体共享320KiB/s、并发2、250GB月响应体预算，R2同步最多64KiB/s、80GB月上传体预算。应用预算只覆盖该路径/单进程/单worker。部署、CORS/TAO、Range与子预算初始化详见[腾讯受控接入](../../deploy/tencent/media-routing.md)。恢复上线第三阶段已部署独立媒体域名、隔离服务及全机eth0出站5Mbps整形，并通过小范围真实双源验收，最终仍关闭自动切换。当前小额验收配置与限制见[第三阶段交接](../plans/2026-10-10-launch-stage3-handoff.md)，不能把主机保守观测称为腾讯400GB计费硬保护。
