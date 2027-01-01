# 腾讯云 COS 与 CDN 媒体运维

本文记录媒体国内分路的 CDN、COS、同步和验收。前台选路与素材维护见 [媒体与 R2 约定](../../docs/agent-reference/media.md)。

## 入口、缓存与访问规则

- `https://media-tx.dcelysion.cn` 按 2026-12-31 迁移记录使用 **腾讯云传统 CDN（仅中国境内加速，`CNAME media-tx.dcelysion.cn.cdn.dnsv1.com`）+ 上海私有 COS 桶 `dcelysion-media-1451808296`（`ap-shanghai`）**。COS 对象沿用 `/media/objects/...` 路径并设置一年不可变缓存，CDN 配置分片回源（`RangeOriginPull`）、关闭压缩、`Access-Control-Allow-Origin: *`、`Timing-Allow-Origin: *` 与 **250 GiB 月流量封顶（超限返回 `404`，前端可回退 R2）**。COS 桶允许 CDN 服务角色（`CDN_QCSRole`）私有回源，公网直接访问桶返回 `403`。Referer 白名单允许 `blog.dcelysion.cn`、`blog.elysion.moe`、`workers.dev`、`localhost` 及空 Referer。
- 前端快照 `src/config/manifests/media-distribution.json` 省略 `capacityUrl`，前台按照 CDN 响应处理来源失败。
- **2027-01-01 自动同步接入记录**。`dc-public-media-sync.timer` 与 `refresh-public-media.py` 已通过 `cos-client.py`（纯 stdlib COS V5 签名）切至上海内网 `dcelysion-media-1451808296.cos-internal.ap-shanghai.tencentcos.cn`（`169.254.0.47`，凭据存 `/etc/dcelysion/cos-sync.env`，最小权限 CAM 子账号 `dcelysion-cos-media-sync` 仅限读写 `media/objects/*`）。`public_r2_plan.py` 启用 ETag 缓存复用、`sync-public-media.py` 与 `register-public-media.py` 启用 12 并发，单文件临时中转传完即删，私有索引维护于 `/opt/dcelysion-media-stage3/operator/all-public-20261012/distribution-index.json`，公网 `distribution-v1.json` 已移除 `capacityUrl`，`tencentOverrides` 只保留在私有索引。旧服务、限速账本及迁移回执见 [媒体边缘服务历史](../../docs/archive/deployment/media-edge.md)。

## 同步与快照更新

以下是仓库脚本的运行约定，部署后才生效。登记依赖 Python 断言，使用普通 `python3` 运行。部署前保留旧脚本和私有索引，先用同一份输入执行登记的 `--check-only`（不访问网络、不换索引），核对条目、字节预算、已核准音乐地址和 FLAC 覆写。安装到 `operator/public-sync` 时，`public-r2-plan.py`、`sync-public-media.py`、`cos-client.py` 分别命名为 `public_r2_plan.py`、`sync_public_media.py`、`cos_client.py`；其余脚本保持原名，成套更新。

[`dc-public-media-sync.service`](dc-public-media-sync.service) 运行协调器，协调器用单个排他锁避免重入。仓库中的 [`dc-public-media-sync.timer`](dc-public-media-sync.timer) 配置为系统启动后 15 分钟、上次 service 结束后 30 分钟触发，每次附加最多 5 分钟随机延迟。可用 `systemctl cat dc-public-media-sync.timer` 查看线上 unit 文件，并用 `systemctl list-timers dc-public-media-sync.timer` 核对实际安排的下次触发时间。数据目录中的候选输入和发布产物按以下顺序维护。

| 顺序 | 仓库脚本 | 输入和产物 |
| --- | --- | --- |
| 1 | [public-r2-plan.py](public-r2-plan.py) | 枚举四个自有公开桶，跳过测试前缀与 `tracks/seektable-v1/` 中转前缀，生成 `scheduled-plan.json` |
| 2 | [sync-public-media.py](sync-public-media.py) | 输入计划，以 `--cos-env`、`--index`、`--receipts`、`--registered-music` 指定模式和文件。定时任务启用 `--s3-source`，将对象临时中转至 COS，写入 `receipts.json` |
| 3 | [sync-published-site-media.py](sync-published-site-media.py) | 携带 `--cos-env`，更新可信站内图片的 `local-plan.json` |
| 4 | [register-public-media.py](register-public-media.py) | 携带 `--cos-env`、`--index`、`--receipts`、`--local-plan`、`--report`、`--manifest-out`、`--registered-music`，发布 R2 公开清单，更新本地 `public-manifest.json` 和 `scheduled-registration.json` |

审核时保留完整登记参数和同一份输入，追加 `--check-only`。该模式读取本地 COS 配置和候选文件，输出 `snapshot`、`entries`、`retained`、`privateBytes`、`publicBytes`，到此停止。

- 定时入口 `refresh-public-media.py` 缺少 COS 配置或私有索引时直接停止，不回落到已退役的本地副本。同步和登记都传入 `--registered-music`：四桶照常盘点，但音乐桶按当前私有索引中的完整 R2 地址限定，含歌词、律动；新地址须单独核准。ETag 盘点缓存原子替换，损坏时重新盘点。
- 已有 COS 回执按 URL 游标每轮巡检至多 32 个，另重查上一轮失败项。HEAD 核对长度、MIME 和可用的 SHA-256 元数据，历史对象允许缺少 SHA 头。缺失或不符时，仅用字节指纹与登记记录相同的来源修复原路径；缺失的升级版不能用原轨覆盖。新上传后再核对元数据。并发下载共享临时磁盘预留，COS 模式至少留 64 MiB；单个文件无法容纳则记录失败；协调器停止后续登记。
- 站内图优先用同一可信发布版本的 `/__route/public-media.json`，仅 404 时回退到旧站点地图、HTML 和动态抓取。格式或版本错误停止，不以爬取掩盖。私有索引 `aliasRevisions` 按登记顺序保留最近三个不同版本的公开别名，旧地址回到站内原路径，不删除媒体或历史记录。公开清单仍限 4 MiB，私有索引限 6 MiB，当前和保留条目合计最多 5,000 个。
- 同 URL 内容变化不再自动推断为 FLAC 升级。只有已登记的 `tencentOverrides` 能沿用既有升级版；可选 `r2Indexed` 仅继承与腾讯内容寻址路径和指纹一致的已审核映射。公开清单不含私有覆盖表、修订顺序、旧版条目或本机路径。
- COS 模式以成功发布报告和索引匹配为增量前提，不匹配会重新验收。新增、变化和探针对象检查 COS 与 CDN HEAD，音视频对比首尾 Range，按 MIME 和大小抽样 GET。先完成交付检查并发布 R2 清单，再原子替换私有索引，最后写报告。交付失败时继续使用既有公网清单。公网 PUT 已成功而本地索引或报告未完成时，核对公网快照并重跑，保留已经发布的对象路径。
- 确认公开登记报告和脱敏清单一致后，使用 `corepack pnpm exec tsx scripts/media-snapshot.ts <已核对的公开JSON文件> <服务器发布文件SHA256>` 更新构建兜底。命令仅使用本地元数据，检查在用原轨和 ALAC 地址，保留构建端点与探针。无参数执行可单独验证构建快照，`pnpm build` 在 prepare 阶段执行同一检查。后台固定候选使用独立的版本标识。离线兜底仅指清单可用，音频仍需可访问的来源。
- 本地运行 `python3 -B deploy/tencent/test-public-sync.py` 和 `python3 -B deploy/tencent/test-cos-sync.py` 可用合成数据验证同步、登记、巡检和失败恢复。Windows 使用 `py -3`。

## 验收

交付回执记录快照、对象数、字节数、HEAD 检查与 GET 样本。人工验收核对两个博客 Origin 的 CORS/TAO、CDN 压缩设置、内容指纹与不可变缓存头，音视频核对 `206`、`Content-Range` 和拖动播放。相册核对图片 MIME、大小、实际展示和原图。检查 CDN 拒绝时新请求的 R2 回退。清单校验与线上浏览器播放分别记录。
