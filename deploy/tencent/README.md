# 腾讯云服务运维

在本机通过 `ssh dcelysion-tencent` 连接服务器。以下路径以仓库配置和安装脚本为准，变更前先核对服务器实际配置。备案前私有预览、Twikoo 迁移、早期部署和验收回执见[腾讯云部署历史](../../docs/archive/deployment/tencent-history.md)。

## 服务与安装路径

| 服务 | 仓库入口 | 服务器路径与用途 |
| --- | --- | --- |
| 独立管理后台 | `admin-unified.env.example`、`nginx-admin-access.conf`、[后台运维](../../admin/README.md) | `dc-admin-formal`，状态根目录 `/opt/dcelysion-admin-stage2/`，公网入口受 Access 保护 |
| 后台公开内容同步 | `sync-admin-content.py`、`dc-admin-content-sync.{service,timer}` | 同步脚本及状态在 `/opt/dcelysion-admin-stage2/operator/content-sync/`，快照位于 `repository/src/content` |
| Waline 评论与账号 | `compose.yaml`、`Dockerfile.waline-reset`、`nginx-comments-public.conf`、[覆盖层](waline-overlay/README.md) | 服务根目录 `/opt/dcelysion/`，Waline 和找回密码分别监听 `127.0.0.1:8360`、`127.0.0.1:8362`，公网入口 `https://comments.dcelysion.cn` |
| Waline 管理资源与品牌 | `install-waline-brand.sh`、[品牌样式](waline-brand-v5/README.md) | 静态文件在 `/srv/dcelysion/admin-assets/`，通过版本化路径注入管理页 |
| Umami 统计 | `umami-provision.py`、`nginx-umami.conf`、`umami-public-stats.{service,timer}` | 服务根目录 `/opt/dcelysion-umami/`，`dc-umami` 监听 `127.0.0.1:18300`，公网采集域 `stats.dcelysion.cn` |
| 数据库备份 | `backup.sh`、`offsite-backup.sh`、`umami-backup.py` | Waline 与 Umami 分别备份到各自根目录下的 `backups/`，异地副本在私有 R2 桶 `dcelysion-db-backups` |
| 媒体国内分路 | `dc-public-media-sync.{service,timer}`、[媒体分发运维](media-routing.md) | 腾讯云服务器负责增量中转与索引维护，腾讯云 CDN 从私有 COS 回源 |
| 主站临时托管 | [临时托管状态](../../docs/agent-reference/deploy.md#临时托管状态) | |

Waline Compose 文件安装为 `/opt/dcelysion/compose.yaml`，数据库使用该目录下的 `data/postgres/`。数据库、JWT 和 SMTP 环境变量由同目录 `.env` 提供，权限 0600。Nginx 的 Waline 公网站点为 `/etc/nginx/sites-available/dcelysion-comments-public`，Umami 站点为同目录的 `dcelysion-umami`，均从 `sites-enabled/` 启用。systemd 自定义 unit 安装至 `/etc/systemd/system/`。更新 unit 后执行 `sudo systemctl daemon-reload`，更新 Nginx 后先执行 `sudo nginx -t` 再平滑重载。

`admin-release.py` 是旧式静态站发布辅助程序，安装路径为 `/usr/local/libexec/dcelysion-admin-release`。后台容器发布及回退参见[后台运维](../../admin/README.md)。

## 常用检查

```bash
cd /opt/dcelysion
sudo docker compose ps
sudo docker compose config --quiet
sudo docker ps --filter name=dc-admin-formal --filter name=dc-umami
sudo nginx -t
systemctl list-timers dc-admin-content-sync.timer dc-public-media-sync.timer dcelysion-backup.timer dc-umami-backup.timer umami-public-stats.timer
```

`docker compose config --quiet` 可校验配置，避免输出展开后的密钥。检查容器或服务异常时先读对应日志，区分容器运行状态、应用就绪与公网入口响应。

## 后台公开内容自动同步

后台以 `ADMIN_CONTENT_ROOT=/app/repository` 读取独立只读快照，宿主挂载根在 `/opt/dcelysion-admin-stage2/repository`。`dc-admin-content-sync.timer` 约每 5 分钟检查主博客 `/__route/version.json`，启动约 2 分钟后也会检查，最多延后 15 秒。来源是由 GitHub Actions 正式构建并已发布的主站 SHA。程序或 UI 更新与内容刷新独立，单独推送提交不会刷新后台内容。

同步器从 GitHub Git Tree 读取 `src/content` 清单，复用字节一致的文件，只下载有变化的正文和附件。下载使用 jsDelivr 的固定提交 URL，GitHub blob raw API 作为后备；文件大小和 Git blob 哈希须与官方清单一致。路径与清单检查通过后，在无网络、无数据库的隔离容器内用当前后台镜像校验。内容确有变化时短暂停止 `dc-admin-formal`，保留旧目录并替换 `repository/src/content`，保持挂载根 inode。重启后再校验健康状态、实际内容哈希和容器内文章/动态列表。切换失败恢复旧快照，保留最近三份成功切换前的备份；网络或校验失败在下个周期重试。

私有草稿数据库、媒体、配置和 Memos 发布仓库均在同步范围之外。草稿所基于的原文有变化时，后台继续提示来源冲突。文章列表刷新后读取新内容，概览库存缓存最多约 60 秒。

从仓库根目录构建校验器。隔离测试可在 Linux 上从 `deploy/tencent` 运行 `python3 test-sync-admin-content.py -v`。

```powershell
corepack pnpm exec esbuild deploy/tencent/validate-admin-content.ts --bundle --platform=node --format=cjs --outfile=.tmp/admin-content-sync/validate.cjs
```

将 `sync-admin-content.py` 和 `validate.cjs` 装入 `/opt/dcelysion-admin-stage2/operator/content-sync/`，目录及脚本权限 0700，校验器 0644。安装 unit 后先手动运行一次并确认成功，再启用 timer。

```bash
sudo systemctl start dc-admin-content-sync.service
sudo systemctl enable --now dc-admin-content-sync.timer
sudo systemctl status dc-admin-content-sync.timer dc-admin-content-sync.service
sudo journalctl -u dc-admin-content-sync.service -n 30 --no-pager
```

后台内容不更新时，先从日志检查主站 SHA、下载/限流、校验与容器状态。若目录被外部修改，先比较现有内容与备份。人工回退前执行 `sudo systemctl disable --now dc-admin-content-sync.timer` 并确认已运行的同步结束，再核对状态目录中的备份和 `current.json` 内的 manifest。保留 `pending.json` 供同步器下次启动时恢复未完成事务，避免在替换期间移动目录。

## Waline

博客默认使用 `https://comments.dcelysion.cn`，环境变量 `PUBLIC_WALINE_SERVER_URL` 可覆盖该地址。设置 `PUBLIC_COMMENT_PROVIDER=twikoo` 并重新构建发布可回退前端供应商，评论数据库须按独立恢复流程处理。公网代理限制管理接口，受保护的管理入口独立检查。公开接入及回退验收见[Waline 公网切换记录](../../docs/archive/plans/2026-10-17-waline-public-cutover.md)。

更新服务时按目标功能先核对数据库迁移、容器覆盖层和静态资源是否配套。构建上下文须保留 `.dockerignore` 与 `password-reset/package-lock.json`。昵称唯一索引迁移失败时先只读核查存量重复项；用户确认后再处理。点赞、互动邮件、头像及评论图片见[覆盖层安装与回退](waline-overlay/README.md)。

- **找回密码与注册邮件**　生产 `PASSWORD_RESET_ORIGIN` 使用可信 HTTPS 评论域名。回退镜像期间继续让旧 `/api/user/password` 返回 410，保留 `auth_version` 和已写入密码数据。注册邮件模板位于 `waline-overlay/src/locales/zh-CN.json`，修改后重建并部署 Waline。邮件验收使用授权邮箱核对实际收件。
- **互动邮件**　`waline` 与 `interaction-mail` 应使用同一镜像。部署已启用互动邮件的环境时检查 `interaction-mail` profile 及队列积压，并核对实际收件。
- **管理资源**　公网采用[品牌样式说明](waline-brand-v5/README.md)中的增量安装。版本化资源路径长期缓存，更新资产时同步变更注入路径。私有预览的 `install-admin-assets.sh`、`install-nickname-login.sh`、`install-password-reset.sh` 以历史部署场景为前提。官方输入来源与校验值见[历史记录的上游来源](../../docs/archive/deployment/tencent-history.md#上游来源)和[管理资源](../../docs/archive/deployment/tencent-history.md#waline-管理资源同源部署)。

### 登录请求审计

`install-waline-auth-audit.sh` 在现有公网评论站点配置中替换日志指令，将 `/api/token`（含尾斜杠）的请求结果记录到 `/var/log/nginx/dc-waline-auth/audit.log`。日志含请求 ID、HTTP/上游状态、限流结果和耗时，`http_accepted` 仅表示 HTTP 2xx。日志省略账号、凭据、IP、请求头和原始 URL。按系统 `logrotate.timer` 日轮转，保留 90 天，限制读取权限。

回退按安装脚本输出恢复公网站点备份、移除本次新增的 Nginx HTTP 配置，执行语法检查后平滑重载。原审计日志及轮转配置保留。

## Umami

`nginx-umami.conf` 对公网开放采集脚本 `/script.js`、采集接口 `/api/send` 和限定字段的 PV 快照 `/public-stats.json`。管理 UI 和管理 API 使用 SSH 隧道或已配置的隔离内网入口。Umami PostgreSQL 为独立容器 `dc-umami-pg`，不发布端口。

`export-umami-public-stats.mjs` 安装至 `/opt/dcelysion-umami/`，读取同目录的 `public-stats.env`，由 `umami-public-stats.timer` 每 5 分钟触发，更新 `/var/lib/umami-public-stats/public-stats.json`。快照停更时检查 `journalctl -u umami-public-stats.service -n 30 --no-pager`、快照时间、回环 API 和 Nginx 静态文件映射。历史安装与恢复示例见[Umami 自建记录](../../docs/archive/plans/2026-10-04-umami-selfhost.md)。

## 备份与恢复

| 数据 | 定时任务（北京时间） | 本地备份与 R2 目录 |
| --- | --- | --- |
| Waline | `dcelysion-backup.timer`，03:30 后最多延迟 5 分钟 | `/opt/dcelysion/backups/` → `database/` |
| Umami | `dc-umami-backup.timer`，03:45 后最多延迟 120 秒 | `/opt/dcelysion-umami/backups/` → `database/umami/` |

备份目录及凭据保持私有。Waline 的 `backup.sh` 用 `pg_dump -Fc` 导出，先检查归档目录，再由 `offsite-backup.sh` 校验本地摘要、不可覆盖上传并回读比对。Umami 独立生成和验证 dump，由其 `backup.env` 控制 R2 上传。两套服务各用 0600 的 `backup-r2.conf`。Waline 可用 `set-backup-credentials.ps1` 经 SSH 标准输入提交新凭据，`configure-backup-r2.py` 拒绝覆盖现有配置。当前脚本保留全部历史备份，需观察磁盘容量和回读耗时。媒体原件、主机密钥和系统配置分别备份，独立后台备份见[后台运维](../../admin/README.md)。

```bash
sudo systemctl start dcelysion-backup.service
sudo systemctl show dcelysion-backup.service dc-umami-backup.service -p Result -p ExecMainStatus
sudo journalctl -u dcelysion-backup.service -u dc-umami-backup.service -n 50 --no-pager
sudo /opt/dcelysion/test-offsite-restore.sh
```

Waline 恢复演练用 `test-offsite-restore.sh` 下载最新 R2 文件及摘要，校验后恢复到新的独立库，并与当前主库比较评论和计数指纹。备份后若主库有新写入，比较可能出现正常差异，需结合备份时间判断。测试库保留供核查，临时下载会清理。Umami 恢复先校验摘要，再按[恢复步骤](../../docs/archive/plans/2026-10-04-umami-selfhost.md#备份恢复与回退)恢复到新库；验证通过后按目标实例切换连接，保留原库。

异地上传失败时，以 service 最终状态、日志和回读校验为准。历史 rclone 501 曾在重试后成功；若再次出现且服务最终失败，检查对应对象、权限、网络及本地摘要后重跑该 service。
