# 独立后台发布与运维

[后台入口](../README.md) · [架构与数据边界](architecture.md) · [主站部署手册](../../docs/agent-reference/deploy.md)

## 预览、发布与撤回

保存写私稿。创建预览或发布任务时，后台固定修订、目标、远端基准和相关附件。后续写作不会改变已受理任务。正式预览使用隔离容器或私有 GitHub Actions 构建驱动，由服务端配置。构建从固定 Git 基准与选定修订组装输入，排除其他私稿、未跟踪文件和后台密钥。预览 HTML 和资产按会话及任务归属授权，页面由沙箱限制脚本、网络和表单，适用于静态排版核对。

确认发布前检查差异、目标和附件的公开副作用。服务端配置的 `ADMIN_PUBLISH_REMOTE`、`ADMIN_PUBLISH_BRANCH` 和私有 `ADMIN_EXECUTOR_STATE_ROOT` 决定可写目标。执行器通过 PostgreSQL 保存任务状态和日志，通过私有状态目录锁约束工作进程，目录须位于内容仓库之外。发布中的媒体引用和交付受服务端用途配置及公开来源约束。可选的 `ADMIN_TENCENT_SSH_HOST` 对应后台静态 release 目标。

文章和动态的定时计划、撤回和重试在发布记录查看。撤回文章会保留后台私稿，双源确认下线前原内容仍可能公开。出现部分成功时，先核对远端提交与 release 收据，再重试未完成的阶段。任务恢复遇到不一致的远端基准时停止，已推送的提交保留。

## 回退与恢复

「运营 → 发布记录」的整站回退用于已配置的静态 release 目标。它核对保留包、摘要、实际 release 树和当前基准，再切换 `current`。回退只切换该目标，已推送的 Git 提交和私稿仍保留。更改主站双源的正式版本按[主站部署手册](../../docs/agent-reference/deploy.md)执行。缺少可校验保留包的旧 release 无法通过该入口回退。

后台服务自身的回退保留上一版镜像、配置和数据库迁移前的私有备份。恢复前停止写入并确认服务版本与数据库结构相容。需要还原私有文件时，[状态备份工具](../scripts/state-backup.ts) 要求停写且输出到新目录；其文件备份需另配数据库备份与隔离恢复策略。服务切换及内容同步参见 [腾讯运维手册](../../deploy/tencent/README.md)。

## 独立后台上线检查

正式服务使用 [后台环境模板](../../deploy/tencent/admin-unified.env.example) 与 [Nginx Access 配置](../../deploy/tencent/nginx-admin-access.conf)。在已授权的部署中，使用匹配版本的后台前端/API，按 [迁移说明](../README.md#本地开发与迁移)核对数据库结构及运行权限。切换后分别核验 Access、`/api/status`、匿名私有接口的拒绝响应，以及授权测试账号实际依赖的后台模块。主站双源核验与独立后台的健康检查分别记录。

后台的 FLAC 上传保留已有跳转索引，也可用运行环境 `PATH` 上的 `metaflac` 补写并校验。涉及此能力的部署，在实际 Node 服务环境检查 `metaflac --version`，并在隔离后台上传一段无索引测试 FLAC，下载后通过 `metaflac --list --block-type=SEEKTABLE` 与试听核对跳转。工具缺失时仍保留原件，后台会提示拖动可能较慢。

## 可选的上线核验

`ADMIN_VERIFIED_MOUNT` 是操作方控制的**只读**目录，不能由客户端上传。目录下须同时有：

1. `verification.json`，按[正式部署流程](../../docs/agent-reference/deploy.md)运行 `node scripts/verify-blog-route.mjs --expected-sha <完整提交 SHA>` 成功后的原始 JSON 报告。在本地隔离验收中使用隔离数据。
2. `dist/`，与报告同一 SHA 且已校验完整性的 GitHub Actions 共享产物，包含 `__route/version.json`、实际文章页和可选的 `gallery/automatic.json`。此外，`ADMIN_CONTENT_ROOT` 中的 Git 对象库须可读取该提交。

发布方应原子替换整个目录。切换、撤回或报告不再代表当前版本时，应更新或撤下。后台复核两条线路、探针和版本契约，再核对文章标识与输出页面。新版报告（`reportVersion: 2`）要求四个主页来源和两个博客首页的 HTML 检查都通过，旧版无版本号的两来源报告仍可读取。启用新版报告前先更新后台读取端。

上线状态依赖可信挂载中的发布证据。后台处理请求时使用该缓存证据，无需重新下载或哈希整棵公开树。没有有效证据时，最多显示“已推送，等待上线”或“已部署，待核验”。缺失或不合规的相册清单显示为不可用。
