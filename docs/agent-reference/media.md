# 媒体与 R2 约定

修改音乐、视频、相册或媒体访问域时查阅本文。代码和命令路径以仓库根目录为基准。腾讯云配置与同步见 [COS 与 CDN 运维](../../deploy/tencent/media-routing.md)，主站临时托管见 [部署与验收](deploy.md#临时托管状态)。

## 分发入口

| 用途 | 入口 | 行为 |
| --- | --- | --- |
| 媒体默认及海外回退源 | `music`、`wallpapers`、`gallery`、`admin-media.dcelysion.cn` | Cloudflare R2 四个公开用途桶 |
| 媒体国内加速源 | `https://media-tx.dcelysion.cn` | 腾讯云 CDN 回源私有 COS。对象不可用时按前台规则回退 R2 |
| 远端资格清单 | `https://admin-media.dcelysion.cn/media-routing/distribution-v1.json` | 公开 R2 JSON，上限为 4 MiB、5,000 个对象。前台异步校验并保留构建兜底 |

## 日常创作与管理

- 壁纸、音乐分别编辑现有清单。新增壁纸图片与音乐封面采用 AVIF，MP4 与音轨按各自格式核对；移除只标记清单项，回收站恢复原标识，不直接清理对象。私存不等于对访客生效。
- 新增或替换音乐封面时，须同步维护 `src/config/manifests/music.json` 顶层的 `coverPalettes`（按封面 URL 去重保存四角色 OKLCH 色板与轻量 `blurDataUrl` 预模糊纹理，供 `/music/` 全屏播放页动态主题色使用；站内其余播放器组件继续跟随博客主题色）：
  - **本地修改清单**：执行 `corepack pnpm exec tsx scripts/generate-music-palettes.ts`（按 SHA-256 指纹增量处理新封面并保留已有 `override`；需强制重算时加 `--force`）。
  - **移动端封面预览与音频律动侧车**：手机封面预览由 `corepack pnpm exec tsx scripts/generate-music-cover-previews.ts` 生成至 `public/images/external/music/<hash20>.webp`；`/music/` 60Hz 律动曲线侧车（`DCM1` v2，`motion/*.bin`）由 `corepack pnpm exec tsx scripts/generate-music-motion.ts` 生成并按需上传至音乐桶。
  - **独立后台维护**：上传或更换封面后，在音乐编辑界面点击「提取 / 重新取色」（`POST /api/configuration/music/extract-palette`），并可按需微调 `override` 或恢复自动；保存/发布时会自动保留配色并同步转换受管封面键。未预计算的外部封面由前台离屏 Canvas 自动兜底（受目标域 CORS 限制）。
- 主站构建通过 `src/utils/automatic-gallery.ts` 从未移除的壁纸图片和公开文章正文提取插图。已知内容哈希优先合并，否则按原地址合并。与既有公开相册内容一致的本地图复用其原图和预览地址，其余本地图生成宽度最多 1200px 的 WebP，正文中的资源不变。每次构建重算，最后一处公开引用消失才退出。
- `/gallery/automatic/` 与 `/gallery/automatic.json` 均为公开输出。文章草稿、加密正文、受保护地址、视频和音乐封面不能成为收录来源。后台只读已核验发行版本，见 [核验挂载](../../admin/README.md#可选的上线核验)。私有稿和加密文章不能借发布提升受管附件为公开对象。

## 后台受管媒体

- 独立媒体库位于 `admin/`，支持受保护原件、图片预览、私有R2同步与固定发布依赖；配置/API/迁移/恢复详见 [后台说明](../../admin/README.md)。私有桶与公共桶必须分离，上传完成不意味着附件公开。
- 公开副本仅在明确发布确认后交付到受限公共目录/R2不可变键，核对大小、MIME和实际SHA-256，R2分发地址也须验证；媒体失败阻止引用页面推送。腾讯副本通过交付校验后才进入前台双源清单，见 [同步与快照更新](../../deploy/tencent/media-routing.md#同步与快照更新)。
- 回收站仅软删除/恢复，不删除服务器/R2对象；固定任务、草稿和保存回执保留引用，历史索引不完整时永久清理禁用。现有歌单/相册/壁纸URL不重写、不自动托管，也未批量迁移。
- 后台接入回执和验收边界见 [真实接入记录](../archive/plans/2026-10-03-admin-runtime-integration.md)。

## 受管新媒体的用途分桶

- 新上传要求选择 `article/gallery/wallpaper/music`。文章默认 article，壁纸管理固定 wallpaper，音乐管理固定 music。服务端校验用途与实际文件类型。壁纸图片和歌曲封面可用经校验的原始 AVIF 或全尺寸 AVIF 派生文件，原件留在私有存储。壁纸管理允许 MP4，音乐管理支持 MP3、FLAC 和 WAV。未配置的用途不能上传，不接受客户端指定桶名或端点。
- 共用 `dcelysion-admin-private` 私有暂存桶，上传/保存均不公开。明确发布后才复制到用途目标：article→`dcelysion-admin-public`/`admin-media.dcelysion.cn`；gallery→`dcelysion-gallery`/`gallery.dcelysion.cn`；wallpaper→`dcelysion-wallpapers`/`wallpapers.dcelysion.cn`；music→`dcelysion-music`/`music.dcelysion.cn`。历史媒体地址继续保留。
- 用途白名单配置为 `ADMIN_MEDIA_DESTINATIONS`，每项固定bucket、prefix、publicBase与统一publicRoot内的腾讯子目录；原图/预览继承用途。记录与发布计划保存版本和完整目的地，重试沿用记录，不随之后配置变化换桶。更改用途须新媒体ID/新版本和新的明确发布动作，没有静默搬迁接口。
- 无用途的旧记录和已固定旧计划保留原全局桶/URL兼容路径，不根据扩展名推断用途，也不批量迁移。新记录没有目的地时明确报错。
- 公开分发清单为每个已通过交付校验的对象登记两源完整 URL。原图、预览和响应式候选分别登记。

## 后台配置清单

- 曲目、壁纸、相册元信息和五项站点显示设置位于 `src/config/manifests/`。壁纸使用 `gallery.json` 的 `wallpapers`，保留桌面、手机及各自的图片和视频地址。管理后台先保存私有 JSON 修订，经发布后前台才读取更新。回收站保留原文件与历史引用，未公开的移除项只留在私有草稿里。具体字段、清单契约和发布门禁见 [后台说明](../../admin/README.md)。
- 相册有显式 `photos`（包括空数组）时由数组决定内容及顺序，不重新扫描目录补回图片；没有该属性时保留旧扫描/urls.txt。既有哈希对象键和预览 URL 保持；受管新图用真实媒体库预览，Fancybox 仍读 original，移除引用不删除历史对象。

## 音乐、壁纸与相册媒体的 Cloudflare R2

- `src/config/musicConfig.ts` 的当前歌单通过 Cloudflare R2 存储桶 `dcelysion-music` 及 `https://music.dcelysion.cn` 提供音频和封面。`src/config/backgroundWallpaper.ts` 的视频壁纸使用独立存储桶 `dcelysion-wallpapers` 及 `https://wallpapers.dcelysion.cn`；对象按 `desktop/`、`mobile/` 前缀组织，可为不同终端配置独立裁剪版本和主体位置。`src/config/galleryConfig.ts` 将本地相册映射到 `dcelysion-gallery` 及 `https://gallery.dcelysion.cn`，对象按 `<album-id>/` 前缀组织。
- `public/assets/music/`、`public/assets/videos/` 和 `public/gallery/` 只作为本地工作副本、构建清单或 LQIP 来源；必须保留并提交 `public/.assetsignore`，使 Workers Static Assets 上传排除音乐/视频目录与相册媒体文件，同时保留构建生成的 `dist/gallery/**/index.html` 相册路由。该文件不等同于 `.gitignore`，暂存前仍须检查媒体二进制。
- 相册详情页瀑布流和相册列表封面优先加载 `gallery-previews.json` 登记的最大宽度 1200px 预览，点击 Fancybox 仍加载原图；顶部横幅、第三方 `urls.txt` 外链和未命中映射的图片继续使用原地址。预览对象按映射中的内容哈希键从 `.gallery-previews/` 非破坏性上传；必须先确认全部预览对象的 HTTP 状态、图片 MIME、尺寸和长度，再部署引用它们的页面，并验证 Fancybox 打开的仍是原图。
- 相册远端原图使用内容哈希文件名和版本化长缓存；新增或替换本地图片后，先非破坏性上传对应新键，再生成预览、上传映射列出的预览对象，最后构建并确认页面 URL 和浏览器显示。不要用会删除远端对象的初次同步命令；相册密码只保护页面展示，不是 R2 对象鉴权。
- R2 视频使用 H.264 + `yuv420p` MP4，写入 `video/mp4` 和版本化长缓存头，并启用 faststart；上传后必须验证自定义域名的 `206 Partial Content` Range 响应和实际播放。
- 新增或更换站点访问域时，必须同步公开媒体桶 R2 CORS 的精确 Origin。双源目标为规范域 `https://blog.dcelysion.cn` 和 Cloudflare 海外入口 `https://blog.elysion.moe`，保留 `https://dcelysion-blog.lin507793465.workers.dev`、`http://localhost:4321` 和 `http://127.0.0.1:4321`（旧入口 `https://blog-eo.dcelysion.cn` 已退役，变更时确认一并清理）。规则变化后清理对应媒体域名的 CDN 缓存；音视频验证 Range/实际播放，相册验证 HTTP 200、正确图片 MIME/长度和实际显示。

## 音乐歌词同步与命名规范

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

### 歌词译文精修规范

新增、补全或精修站内歌词译文时，统一按以下标准执行：

- **逐行有译、语序服从中文**：每句原文下方均应有对应译文行，避免两句译文合并挤在上一行导致下一行空白或过长折行；遇到日语长定语、跨行倒装等情况时，允许在行内或相邻两行间调整译文出现顺序，以中文自然连贯为先，不必机械死扣原序。
- **核对原文底本、修正误译错行**：对照逐字原文修正早期听写版遗留的误译或脑补内容，区分“顺应中文的有意调序”与“拼凑导致的无意错行/漏译”。
- **贴合语境与统一文风**：结合歌曲的人物口吻、情感基调与作品背景定调，避免前后文风割裂或混入突兀的成语/文言腔。
- **去翻译腔与中文呼吸感**：精简多余被动、长定语及相邻/句内重复用字，保留自然的停顿与余韵。
- **参考官方与多版译文**：优先参考官方专辑、歌词本等正式资料的官方译文（视频字幕等留意机翻可能），同时综合流传度高的经典译本与忠实原文版本，取长补短而非照搬。
- **排版与用字一致**：统一简体中文（清除繁简混用），控制单行字数，用半角空格替代生硬的逗号、句号与顿号，避免在 `/music/` 歌词区出现拆词折行；**保留原文自带且传达语气的情绪标点（如 `！`、`？`、`……`）及对话角引号 `「」`**，切勿一刀切删去感叹或疑问语气。

### 本地歌词时间轴复检

上传新歌或排查歌词与人声不同步、逐字扫亮卡顿时，可按以下「声学对齐 → 复检与去卡顿 → 原生音频听审 → 试听上线」流程检测和校对歌词。

#### 1. 本地工具链与环境

| 工具 / 模块 | 位置或入口 | 职责 |
| --- | --- | --- |
| 声学对齐 Python 环境 | `G:\lyrics-alignment\venv\Scripts\python.exe` | CUDA GPU 推理环境；离线缓存目录 `TORCH_HOME=G:\lyrics-alignment\cache\torch`、`HF_HOME=G:\lyrics-alignment\cache\hf`（纯离线运行时设 `HF_HUB_OFFLINE=1`） |
| Demucs (`htdemucs`) | 上述 venv 内调用 | 分离纯净 `vocals` 人声轨并重采样至 16 kHz 单声道，消除鼓点与厚重伴奏干扰（多语种、和声密集或强伴奏曲目必用） |
| MMS-300M (`torchaudio.pipelines.MMS_FA`) | 上述 venv 内调用 | 跨语种 CTC 强制对齐，提取逐词起止时间锚点，也可将纯文本/行级歌词升级为逐字稿 |
| SOFA（歌声专用对齐） | `G:\lyrics-alignment\repos\SOFA`（脚本 `G:\lyrics-alignment\dual_model_audit.py`） | 预置 `zh` / `ja` / `en` 歌声对齐模型，作为 MMS 之外的独立交叉验证参考 |
| 播放器同链路复检工具 | `scripts/audit-lyric-timing.ts` · `scripts/lyric-timing.ts` | 复用前台 `src/utils/media-text.ts` 的 `parseLRC → toAmllLyricLines` 解析链路，核对哈希、计算留出误差（Median / P90）并安全重写时间轴 |
| 原生多模态音频切片 | `ffmpeg` + Agent `read_file` | 切出 10–60 秒轻量 MP3 片段交给支持音频理解的模型直接听审，处理主唱/和声区分、前奏/尾声误判等声学模型盲区 |
| 本地双栏对比试听页 | 参考实现 `.tmp/lyric-listening/review-v2/server.ts`（临时目录，非受控源码） | 左右双栏同步播放对比原版与优化版，支持异常锚点跳转与逐曲决策标注 |

#### 2. 新歌歌词检测与校对步骤

1. **获取候选并核对音源版本**：先用上节 `scripts/sync-music-lyrics.ts --dry-run` 拉取本地/网易云/LRCLIB/酷狗/`amll-ttml-db` 候选，优先采用带译文的逐字稿。若歌曲为现场版、Demo 或冷门混音导致与网传专辑版时间轴明显不合，优先评估更换专辑版音频，或拉取时长精确匹配的 LRCLIB 行级歌词再用 Demucs + MMS 升级为逐字稿；纯音乐直接标记 `[00:00.00]纯音乐`。
2. **双模型声学对齐与误差评估**：
   - 先用 Demucs 提取人声轨，再用 MMS_FA 生成逐词时间锚点，有条件时用 SOFA（中/日/英）做交叉验证。注意不同模型在重复副歌、长拖音和句尾容易出现分歧，不盲信单一模型。
   - 使用下方 `scripts/audit-lyric-timing.ts` 计算留出样本误差：全曲整体偏差在 **≤ 200 ms** 且无局部明显错位时，通常可保持原版，避免过度微调引入新偏差。
3. **逐字流畅度（去卡顿）检查与准确度护栏**：
   - 排查导致扫亮卡顿或抢拍的异常：极短微词/零时长标签、词间停顿丢失导致的拖长扫亮、首词前提前高亮、行尾越界或时间戳非单调递增。
   - **准确度优先原则**：去卡顿不得以牺牲人声实际进点为代价；重写时间轴后必须校验 `parseLRC → toAmllLyricLines` 产出的原文、标点、译文、罗马音与分组签名完全一致，绝不静默改动文本。
4. **疑难段落多模态音频听审**：
   - 对模型分歧大、P90 偏高、强和声/伴唱抢拍或前奏/尾声存疑的片段，用 `ffmpeg` 切出 10–60 秒单声道 MP3 供 Agent 直接听审核对实际人声进点（**务必加 `-vn` 剥离内嵌封面**，避免音频解析异常）：

```powershell
ffmpeg -y -nostdin -v error -ss 29 -t 30 -i "<音频路径>" -vn -ar 16000 -ac 1 -b:a 64k .tmp/check_clip.mp3
```

   - 全曲疑难时可按 60 秒分段切片逐段核对；听审时重点区分主唱人声与背景和声，避免把和声或伴奏起音误当主唱进点。
5. **离线校验、上传与双源同步**：
   - 确认候选后写入审批清单，先执行 `corepack pnpm exec tsx scripts/sync-music-lyrics.ts --validate --approved <清单路径> --upload-r2` 完成离线结构与文件校验。
   - 校验通过后执行 `--apply --approved <清单路径> --upload-r2` 上传至 `dcelysion-music` 并回填 `src/config/manifests/music.json`，随后按腾讯云 COS 同步流程刷新双源分发清单。

#### 3. 离线复检脚本用法（`scripts/audit-lyric-timing.ts`）

在仓库根目录用本地对齐模型已生成的锚点运行复检。省略曲目 ID 可检查清单中的全部任务，增量复检使用新的运行名。

```powershell
node --import tsx scripts/audit-lyric-timing.ts .tmp/jobs.json review-01 track-1
```

输入是本地 JSON，顶层为 `{ "version": 1, "jobs": [...] }`。每项包含 `id`、`mode`、本地文件路径 `lyrics` 和 `audio`、对应完整 SHA-256 `lyricsSha` 和 `audioSha`、`durationMs`，以及 `mms`、`sofa`、`sofaEnds` 三组锚点。锚点结构为 `{ line, word, at, reference }`，行词下标从零起，按 `parseLRC → toAmllLyricLines` 取值，时间单位为毫秒。前两组记录词首，第三组记录明确可配对的词尾。生成清单时应先固定锚点置信度、音源身份和歌词版本，排除错配锚点需有独立依据。没有某类锚点时传空数组。

`mode` 支持 `global`（整体）、`body`（稳定主体）、`words`（逐字）、`split`（首词与句内分别拟合）、`local`（句内局部）、`segment`（按交叉参考选择行）、`drift`（漂移试算）、`observe`（仅统计）和 `control`（对照）。检测工具读取本地原件、核对哈希和锚点、按留出样本计算前后误差。模型拟合和留出统计仍可能受共同对齐误差影响。

输出写入新建的 `.tmp/lyric-timing-<运行名>/`。汇总 JSON 只有曲目 ID、诊断和误差统计。通过结构和对比检查的增强 LRC、TTML 副本保留在同一目录，原件和歌单保持原样。工具不启动模型、不联网。

## 前台选路与播放

- `settings.json.mediaRouting` 保存有限策略。当前仓库清单启用自动选路，默认 R2。双探针均成功时，腾讯线路响应时间须比 R2 短至少 20% 才成为首选。固定 R2 模式跳过竞速，EdgeOne 负责主站托管。
- `sessionStorage` 按标签页保存 `pending` / `ready`，Swup 导航、前后退和刷新复用，存储不可用时退回内存。测速由首次选路或手动重选触发。网络变化、换歌、循环和进度调整沿用已有偏好。手动重选影响尚未发起的请求，已加载的图片、视频壁纸 standby 和播放保留原来源。
- 显示设置与 `/music/` 右上角设置弹层共用同一 `MediaRouter` 实例并保留首次自动选路：区分「会话线路偏好（自动 / 海外线路 / 国内线路）」，面板中区分回显当前歌曲实际来源与后续偏好。
  - **可选容量许可**：仅当清单配置了 `capacityUrl` 时才校验 10 秒容量许可（拒绝或异常冷却 30 秒，手选 `tencent` 在过期或拒绝时回退 `r2` 并后台按需刷新）；当前 COS + CDN 快照已省略 `capacityUrl`，所有双源就绪媒体（含 FLAC / WAV / ≥ 4 MiB）均可在自动模式下按测速走国内线路。
  - **国内 CDN 短时故障**：自动模式下，30 秒内两个不同的腾讯 URL 加载失败并回退时，后续 30 秒的新请求优先走 R2。不会修改线路偏好、打断当前播放或阻止手动切换。重新测速会清空冷却。
  - **单域探针故障隔离**：`auto` 测速时若 R2 探针失败而腾讯探针成功，`MediaRouter` 会记录 `failedProbeOrigin`，将**该失败的 R2 Origin** 自动切向 `tencent`（不影响其他 R2 桶），同标签页刷新保留该结果。测速固定使用构建探针，以读完响应体为计时终点，仍须核验完整长度与 SHA-256。
- 正常播放时切换偏好或重新测速不打断当前歌曲。首播失败或缓冲满 10 秒仍未收到媒体元数据时，在可用范围内尝试一次已登记的同曲备用源；支持 ALAC（`audio/mp4; codecs="alac"`，如 Safari/iOS）且曲目配有 `alacUrl`（当前用于带歌词曲目）时优先兼容音轨，失败可回退到同曲原轨。耗尽可用来源后保留当前歌曲，点击播放可重试，不自动跳歌。已播出后不因缓冲超时自动换源；出错或长时间缓冲时可手动切线续播。后台上传 FLAC 时会自动用 `metaflac` 补写 `SEEKTABLE` 以优化拖拽跳转，见 [后台说明](../../admin/README.md)。
- 构建快照中的歌曲须与已验证的公开分发清单按完整 URL 匹配，保留原条目的双源地址、大小、MIME 和 SHA，不根据文件名推算备用地址。从已核对的发布元数据生成兜底，见[同步与快照更新](../../deploy/tencent/media-routing.md#同步与快照更新)。远端清单异步加载（10 秒上限），不阻塞首播；加载失败时保留构建快照，未登记歌曲只能使用原地址。
- 覆盖 Rehype 正文惰性图、ImageWrapper/CoverImage、相册网格和原图、动态 feed 和图库、Fancybox 可见图及邻页、BGM 音频/封面/歌词以及视频壁纸 active/standby。响应式 `srcset` 只有全组具备映射时才切换。已有 `src` 的资源保持原加载，惰性图在 `noscript` 保留原地址。
- 一次加载最多尝试一次备用源，保留首选。已播放过的音视频暂停后仍保留来源，经用户操作重载才建立新尝试。

## 公开媒体资格

- 独立公开同步显式扫描 article/gallery/wallpaper/music 四个公开桶，包含音视频、原图/预览、`.lrc` 歌词，以及音乐桶内的 `lyrics/*.ttml`（`application/ttml+xml`）歌词与 `motion/*.bin`（`application/octet-stream`）音频律动数据；不读取 private 桶、草稿或后台原件。定时同步与登记仅复用当前索引已批准的音乐桶地址，新音乐地址另行核准。测试对象与第三方 VNDB/外链例外明确排除，不迁移第三方内容。
- 已发布静态站中的自有图片复制到 article 桶内容寻址的 `site-assets/<SHA256>/<文件名>`，原站内路径保留为与公开 revision 绑定的 aliases（滚动保留最近三次不同的登记版本；更早页面仍可用原路径）；不改正文和既有 R2 URL。`scripts/package-public-blog.mjs` 从可信公开产物生成 `__route/public-media.json`，不会将源文件或私有路径放入公开清单。
- 启用媒体选路时，前台每次完整加载页面只请求一次有界远端清单，Swup 导航复用结果。远端只更新逐对象资格，策略、容量端点和测速探针取自构建。站内图别名必须匹配当前页面的可信发行版本，范围以外的旧页面仍可使用站内原路径。
- 同步任务定期检查主站发行版本。素材须先出现在可信公开产物中，新增资格由同步任务写入固定 R2 公开清单。首次接入选路需要部署前台，后续资格通过远端清单生效。见 [同步与快照更新](../../deploy/tencent/media-routing.md#同步与快照更新)。
- 旧轻量服务器方案及各阶段回执见 [媒体边缘服务历史](../archive/deployment/media-edge.md)。
