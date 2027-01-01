# 媒体与 R2 约定

仅在修改音乐、视频、相册资源或站点域名时使用。路径以仓库根目录为基准；执行线上操作仍遵循根目录 AGENTS.md 的授权边界。

### 现行线上分发与选路总览

| 分发平面 | 入口域名 | 承载后端与策略 | 备注 |
| --- | --- | --- | --- |
| 主站国内规范域 | `https://blog.dcelysion.cn` | 常规为 EdgeOne Pages（共享 `blog-<SHA>` Release） | **2027-01-01 ~ 01-09 临时切至** `dcelysion-tencent` Nginx（`/srv/dcelysion/blog-static/current`），见 [build.md](build.md#部署状态核验) |
| 主站海外加速域 | `https://blog.elysion.moe` | Cloudflare Workers Static Assets | 带 `X-Robots-Tag: noindex, follow` |
| 媒体海外 / 默认回退源 | `music` / `wallpapers` / `gallery` / `admin-media.dcelysion.cn` | Cloudflare R2 四用途公开桶 | 始终作为默认源与回退源 |
| 媒体国内加速源 | `https://media-tx.dcelysion.cn` | 腾讯云 CDN（仅境内加速）→ 上海私有 COS `dcelysion-media-1451808296` | 2026-12-31 迁移上线；250 GiB/月封顶（超限 404，前端自动回退 R2） |
| 远端资格清单 | `https://admin-media.dcelysion.cn/media-routing/distribution-v1.json` | R2 静态 JSON（≤ 4 MiB / 5000 对象） | 启动时异步加载（10s 上限），不阻塞首播，不改策略与探针 |

### 日常创作与管理（后台重构第二阶段）

- 壁纸、音乐分别编辑现有清单。新增壁纸图片与音乐封面采用 AVIF，MP4 与音轨按各自格式核对；移除只标记清单项，回收站恢复原标识，不直接清理对象。私存不等于对访客生效。
- 新增或替换音乐封面时，须同步维护 `src/config/manifests/music.json` 顶层的 `coverPalettes`（按封面 URL 去重保存四角色 OKLCH 色板与轻量 `blurDataUrl` 预模糊纹理，供 `/music/` 全屏播放页动态主题色使用；站内其余播放器组件继续跟随博客主题色）：
  - **本地修改清单**：执行 `corepack pnpm exec tsx scripts/generate-music-palettes.ts`（按 SHA-256 指纹增量处理新封面并保留已有 `override`；需强制重算时加 `--force`）。
  - **移动端封面预览与音频律动侧车**：手机封面预览由 `corepack pnpm exec tsx scripts/generate-music-cover-previews.ts` 生成至 `public/images/external/music/<hash20>.webp`；`/music/` 60Hz 律动曲线侧车（`DCM1` v2，`motion/*.bin`）由 `corepack pnpm exec tsx scripts/generate-music-motion.ts` 生成并按需上传至音乐桶。
  - **独立后台维护**：上传或更换封面后，在音乐编辑界面点击「提取 / 重新取色」（`POST /api/configuration/music/extract-palette`），并可按需微调 `override` 或恢复自动；保存/发布时会自动保留配色并同步转换受管封面键。未预计算的外部封面由前台离屏 Canvas 自动兜底（受目标域 CORS 限制）。
- 主站构建通过 `src/utils/automatic-gallery.ts` 从未移除的壁纸图片和公开文章正文提取插图。已知内容哈希优先合并，否则按原地址合并。与既有公开相册内容一致的本地图复用其原图和预览地址，其余本地图生成宽度最多 1200px 的 WebP，正文中的资源不变。每次构建重算，最后一处公开引用消失才退出。
- `/gallery/automatic/` 与 `/gallery/automatic.json` 均为公开输出。文章草稿、加密正文、受保护地址、视频和音乐封面不能成为收录来源。后台只读已核验发行版本，见 [核验挂载](../../admin/README.md#可选的上线核验)。私有稿和加密文章不能借发布提升受管附件为公开对象。

### 后台受管媒体（第四阶段）

- 独立媒体库位于 `admin/`，支持受保护原件、图片预览、私有R2同步与固定发布依赖；配置/API/迁移/恢复详见 [后台说明](../../admin/README.md)。私有桶与公共桶必须分离，上传完成不意味着附件公开。
- 公开副本仅在明确发布确认后交付到受限公共目录/R2不可变键，核对大小、MIME和实际SHA-256，R2分发地址也须验证；媒体失败阻止引用页面推送。腾讯目录副本准备并不证明公网入口开放；第8阶段已实现本地双来源选路，必须再通过逐对象HTTP版本回执及容量许可，默认未启用腾讯。
- 回收站仅软删除/恢复，不删除服务器/R2对象；固定任务、草稿和保存回执保留引用，历史索引不完整时永久清理禁用。现有歌单/相册/壁纸URL不重写、不自动托管，也未批量迁移。
- 历史本地测试使用临时目录、PGlite与显式mock。2026-10-04 另已通过真实专用PG与四用途R2的私有同步、明确发布、公开HTTPS交付及关闭重开读取（当时尚未上线，现行线上状态以上方总览为准）。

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
- 新增或更换站点访问域时，必须同步公开媒体桶 R2 CORS 的精确 Origin。双源目标为规范域 `https://blog.dcelysion.cn` 和 Cloudflare 海外入口 `https://blog.elysion.moe`，保留 `https://dcelysion-blog.lin507793465.workers.dev`、`http://localhost:4321` 和 `http://127.0.0.1:4321`（旧入口 `https://blog-eo.dcelysion.cn` 已退役，变更时确认一并清理）。规则变化后清理对应媒体域名的 CDN 缓存；音视频验证 Range/实际播放，相册验证 HTTP 200、正确图片 MIME/长度和实际显示。

### 音乐歌词同步与命名规范

本地歌单会生成带内容哈希的完整与随身两份 JSON（随身小组件默认按 `widgetTrackLimit` 循环加载前 9 首）。普通页面先取随身歌单和对应配色，进入 `/music/` 后在同一个播放器实例中补齐列表。请求超过 15 秒视为失败，扩展失败保留已有曲目，重新选曲可重试。手机封面优先用预览图，桌面优先用原图；加载失败只尝试一次另一版本，两者都失败时隐藏坏图。

以下命令均以 `corepack pnpm exec tsx scripts/sync-music-lyrics.ts` 开头。

- `--scan` 离线统计曲目。`existingLyrics`、`instrumental` 与 `missing` 分别统计未移除的普通歌词、纯音乐标记与缺歌词曲目（逐字模式可同时统计 `wordSynced`）。
- `--dry-run [--target <lrc|words|ttml>] [--local-dir <dir>] [--source <local|netease|lrclib|kugou|amll|ttml-hub|all>] [--amll-db-dir <dir>] [--amll-db-base <url>] [--lunabeat-base <url>] [--base-lyrics-dir <dir>] [--no-probe-duration] [--limit <n>] [--track <id>] [--out-dir <dir>]`：
  - 默认行级 `.lrc` 补全跳过已移除和已有歌词的曲目；依次查本地、网易云音乐和 LRCLIB，前一来源已有高置信度匹配时跳过后续来源。本地按曲目 ID、名称、歌手加曲名或音频文件名匹配 `.lrc` 及 FLAC、MP3、WAV 内嵌同步歌词。网易云候选将相差最多 150 ms 的原文和译文写成同时间戳双行，优先采用带译文的高置信度候选。
  - `--target words` / `--target ttml` 支持将已有行级歌词升级为逐字同步 LRC 或 AMLL TTML（整合酷狗、`amll-ttml-db` 与 `ttml-hub` 候选）。
- 曲目缺少可用时长时，向 HTTPS 音频地址请求前 64 KiB。R2 的 FLAC 通过 STREAMINFO 样本数和采样率计算时长，其他格式视头部信息尝试解析。成功结果按音频 URL 缓存到输出目录的 `duration-cache.json`，失败时继续处理。完全离线检查用 `--source local --no-probe-duration`，仍可复用已有时长缓存。
- 候选、含 `summary` 的 `report.json` 与 `approved.draft.json` 默认写入 `.tmp/music-lyrics-sync`。审批草稿预填高置信度候选的 `lrc` / `upgrade-lrc` / `upgrade-ttml`、网易云纯音乐提示的 `instrumental`，其余预填 `skip`。纯音乐提示保留 `review` 状态。人工核对后在同一目录另存确认清单，再进行校验或回填。
- `--validate --approved <path>` 离线校验人工清单。清单为 `{ trackId, action, lrcFile?, ttmlFile?, url? }` 数组，也可用 `{ baselineSha256, entries }` 携带报告基线，阻止基线发生变化后误用旧清单。`action` 支持 `lrc`、`upgrade-lrc`、`upgrade-ttml`、`instrumental` 和 `skip`。校验文件后可复用人工确认的 HTTPS URL；计划上传时可加 `--upload-r2` 检查待上传条目，校验期间保持离线。
- `--apply --approved <path> [--upload-r2] [--bucket <name>] [--public-base <url>]` 按曲目 ID 回填歌词字段。没有可信 URL 的歌词文件必须显式上传，默认目标为 `dcelysion-music` / `https://music.dcelysion.cn`。人工确认纯音乐后写入 `[00:00.00]纯音乐`。

对象键按规范化 UTF-8（无 BOM、LF 换行）文件 SHA-256 的前 12 位命名：行级/逐字 LRC 为 `lyrics/<trackId>-<hash12>.lrc`（`text/plain; charset=utf-8`），TTML 为 `lyrics/<trackId>-<hash12>.ttml`（`application/ttml+xml; charset=utf-8`），均带 `public, max-age=31536000, immutable`。上传后须同步至国内 COS 桶并刷新分发清单才具备双源资格。

### 国内媒体分路迁至腾讯云 COS + CDN（2026-12-31，现行）

- 国内媒体入口 `https://media-tx.dcelysion.cn` 已从轻量服务器 `dcelysion-tencent`（`A 124.220.196.115`）切换至 **腾讯云传统 CDN（仅中国境内加速、`media` 业务类型、`CNAME media-tx.dcelysion.cn.cdn.dnsv1.com`）+ 上海私有 COS 桶 `dcelysion-media-1451808296`（`ap-shanghai`，私有读写）**，Cloudflare R2 继续保留为海外线路与免费回退源。
- COS 桶仅对腾讯云 CDN 服务角色（`CDN_QCSRole` / 私有存储桶访问）开放回源，公网直连返回 `403`；对象沿用原 `/media/objects/...` 路径并设置 `Cache-Control: public, max-age=31536000, immutable`。CDN 侧开启分片回源（`RangeOriginPull`）、关闭压缩、配置 `Access-Control-Allow-Origin: *` 与 `Timing-Allow-Origin: *`、Referer 白名单防盗链（允许 `blog.dcelysion.cn`、`blog.elysion.moe`、`workers.dev`、`localhost` 及空 Referer），以及 **250 GiB 月流量封顶（超限返回 `404`，前端自动回退 R2）**。
- 前端 [media-routing.ts](../../src/utils/media-routing.ts) 已于提交 `b4ed1b78` 放开自动模式下 `FLAC / WAV / ≥ 4 MiB` 大音频走国内线路的限制，并将 `capacityUrl` 改为可选（构建快照 [media-distribution.json](../../src/config/manifests/media-distribution.json) 移除 `capacityUrl`，省略时 `hasTencentCapacity` 恒为 `true`，不再请求轻量服务器的 `/media/capacity` 接口）。
- 存量 1,593 个公开媒体对象（20.33 GiB，含 291 首新版 SEEKTABLE FLAC 与 2 个历史非 `verified/` 路径）已通过上海内网同步至 COS 并通过探针 SHA-256、FLAC `206 Partial Content`、CORS 与防盗链验收。
- **COS 自动增量同步（2027-01-01 已切换上线）**：`dc-public-media-sync.timer` / `refresh-public-media.py` 已切换为 COS 直传模式（`--cos-env /etc/dcelysion/cos-sync.env`，使用最小权限 CAM 子账号 `dcelysion-cos-media-sync` 仅限读写 `media/objects/*`），走上海内网 `169.254.0.47`（零公网出站）12 并发增量同步全部 4 个公开桶（自动排除 `tracks/seektable-v1/` 中转前缀、保留 291 首 `tencentOverrides`），单文件临时中转、传完即删、零长期磁盘占用；`public_r2_plan.py` 启用 ETag 缓存复用后常规增量仅需 ~10 秒。旧 `dc-media-edge-stage3.service` 与 `/opt/dcelysion-media-stage3/public` 21 GiB 本地副本已停用并清理，私有索引迁至 `/opt/dcelysion-media-stage3/operator/all-public-20261012/distribution-index.json`，公网 `distribution-v1.json` 已省略 `capacityUrl`。

### 现行前台选路与全量公开媒体规则

- 显示设置与 `/music/` 右上角设置弹层共用同一 `MediaRouter` 实例并保留首次自动选路：区分「会话线路偏好（自动 / 海外线路 / 国内线路）」，面板中区分回显当前歌曲实际来源与后续偏好。
  - **可选容量许可**：仅当清单配置了 `capacityUrl` 时才校验 10 秒容量许可（拒绝或异常冷却 30 秒，手选 `tencent` 在过期或拒绝时回退 `r2` 并后台按需刷新）；当前 COS + CDN 快照已省略 `capacityUrl`，所有双源就绪媒体（含 FLAC / WAV / ≥ 4 MiB）均可在自动模式下按测速走国内线路。
  - **单域探针故障隔离**：`auto` 测速时若 R2 探针失败而腾讯探针成功，`MediaRouter` 会记录 `failedProbeOrigin`，将**该失败的 R2 Origin** 自动切向 `tencent`（不影响其他 R2 桶）。
- 正常播放时切换偏好或重新测速不打断当前歌曲。首播失败或缓冲满 10 秒仍未收到媒体元数据时，在可用范围内尝试一次已登记的同曲备用源；支持 ALAC（`audio/mp4; codecs="alac"`，如 Safari/iOS）且曲目配有 `alacUrl`（当前用于带歌词曲目）时优先兼容音轨，失败可回退到同曲原轨。耗尽可用来源后保留当前歌曲，点击播放可重试，不自动跳歌。已播出后不因缓冲超时自动换源；出错或长时间缓冲时可手动切线续播。后台上传 FLAC 时会自动用 `metaflac` 补写 `SEEKTABLE` 以优化拖拽跳转，见 [后台说明](../../admin/README.md)。
- 构建快照中的歌曲须与已验证的公开分发清单按完整 URL 匹配，保留原条目的双源地址、大小、MIME 和 SHA，不根据文件名推算备用地址。从已核对的发布元数据生成兜底，见[同步与快照更新](../../deploy/tencent/media-routing.md#同步与快照更新)。远端清单异步加载（10 秒上限），不阻塞首播；加载失败时保留构建快照，未登记歌曲只能使用原地址。
- 独立公开同步显式扫描 article/gallery/wallpaper/music 四个公开桶，包含音视频、原图/预览、`.lrc` 歌词，以及音乐桶内的 `lyrics/*.ttml`（`application/ttml+xml`）歌词与 `motion/*.bin`（`application/octet-stream`）音频律动数据；不读取 private 桶、草稿或后台原件。定时同步与登记仅复用当前索引已批准的音乐桶地址，新音乐地址另行核准。测试对象与第三方 VNDB/外链例外明确排除，不迁移第三方内容。
- 已发布静态站中的自有图片复制到 article 桶内容寻址的 `site-assets/<SHA256>/<文件名>`，原站内路径保留为与公开 revision 绑定的 aliases；不改正文和既有 R2 URL。`scripts/package-public-blog.mjs` 从可信公开产物生成 `__route/public-media.json`，不会将源文件或私有路径放入公开清单。
- 独立同步成功后核对副本 SHA/大小/MIME，原子安装索引，逐对象 HEAD、音视频首尾 Range 和各 MIME/大小代表 GET 验收成功后，发布脱敏的固定 R2 `media-routing/distribution-v1.json`。前台只加载一次有界清单；远端清单不能更改策略、容量端点或探针。原图、预览、响应式候选分别登记。
- `dc-public-media-sync.timer` 每小时检查新增公开对象，新主站 revision 触发公开图片清单同步；不会将上传的私有图片自动公开，不调用 MDX/后台一键发布。新增文件必须先完成正式公开或可信 GitHub 静态发布，才满足触发条件。前端首次接线需要 GitHub 发布，之后仅资格更新不需要 Git 提交（过渡期需确保同步到 COS）。
- R2 默认、至少 20% 测速优势、小图探针及播放来源锁定保留，EdgeOne 不作为媒体源；2026-10-12 初始盘点（152 个 R2 对象与 276 个本地媒体，47 个第三方例外）作为历史基线留档。

### 历史演进归档：第八阶段与第四阶段回执（仅供追溯）

> 以下为 2026-10 轻量服务器 `media-edge` 阶段的历史设计与第四阶段回执记录，当前线上已迁至上文 2026-12-31 COS + CDN 架构。

- 恢复上线第四阶段已正式发布：两博客域公开revision `86156d76`、同一公开树，源码enabled=true、65536探针、auto选路；腾讯服务/容量广告均开启。聚合512KiB/s、并发4、250GB响应体月预算，保留全机5Mbps及原账本。只登记两张真实图片，历史音视频保持R2；已开始加载的媒体保留原来源。见[第四阶段交接](../plans/2026-10-10-launch-stage4-handoff.md)的正式回执、浏览器限制与回退。下方320KiB/s/并发2描述是历史设计，非当前正式配置。

- 旧后台 `media-distribution.json`由固定发布工作器生成，原图/预览单独核对公开Keys、腾讯Keys及deliveryReceipts的hash/大小/MIME，不能靠替域名推测存在。与配置/正文候选和构建输入同一快照；私有、单来源、旧外链不参与。当前全量公开媒体采用上方独立流程，旧“不扫描迁移真实媒体”限制不适用于此次已授权范围；两套索引分属隔离目录，未来恢复后台发布时须设计合并。
- `settings.json.mediaRouting` 只含有限策略；代码默认 `enabled: false` / `defaultSource: "r2"`，当前线上 `settings.json` 已开启 `enabled: true`。每标签 `sessionStorage` 保存 `pending` / `ready`，Swup、前后退与刷新复用；没有定时/网络变化自动重测。存储不可用时内存降级，设置显示刷新复用受限。手动重选只影响之后未发起的加载；固定 R2 不竞速。
- 覆盖Rehype正文惰性图片、ImageWrapper/CoverImage、相册网格/原图、动态feed/图库、完整已映射srcset、Fancybox可见及邻页、BGM音频/封面/歌词文件与视频壁纸active/standby。已有src资源保持默认；lazy在构建期去除JS路径的src，noscript保留可见默认。未映射响应式转换候选保留原行为。
- 每次加载备用最多一次、不改首选；播放过的audio/video暂停后仍不自动换源，用户按现有播放控件重新加载才建立新尝试。循环、进度与换歌不触发测速；已有standby下载不因手动选择重置。
- 部署地址与公共容量端点不能在后台表单指定。腾讯服务只读公开索引；历史应用设计为全部受控媒体共享320KiB/s、并发2、250GB月响应体预算，R2同步最多64KiB/s、80GB月上传体预算。应用预算只覆盖该路径/单进程/单worker。部署、CORS/TAO、Range与子预算初始化详见[腾讯受控接入](../../deploy/tencent/media-routing.md)。恢复上线第三阶段已部署独立媒体域名、隔离服务及全机eth0出站5Mbps整形，并通过小范围真实双源验收，最终仍关闭自动切换。当前小额验收配置与限制见[第三阶段交接](../plans/2026-10-10-launch-stage3-handoff.md)，不能把主机保守观测称为腾讯400GB计费硬保护。
