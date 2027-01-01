# 独立后台架构与数据边界

[工作台入口与本地开发](../README.md) · [发布与运维](publishing.md)

## 客户端、API 与身份

[客户端](../client/main.ts) 默认加载 Svelte 5 工作台，通过同源 [Node.js API](../server/index.ts) 读写。兼容客户端共享权限及数据边界。后台数据、会话和所有凭据位于服务端。正式入口使用 HTTPS，由 Nginx 将页面和 API 反代到回环监听的后台。参数与环境校验在 [config.ts](../server/config.ts)。

Waline 的 `/api/token` 验证现有账号及配置要求的 TOTP。后台通过独立只读连接复核允许的管理员 ID、角色和 `auth_version`，失败时拒绝受保护的请求。后台会话使用不透明 cookie，数据库只保存令牌摘要。退出、撤销及账号版本变更能使对应会话失效。写入校验完整同源 `Origin`，私有响应禁用公共缓存。

后台数据的迁移、运行和 Waline 只读权限使用独立连接。迁移角色执行 [后台 SQL](../server/migrations/)，运行角色只获得实际需要的表与序列权限。评论写操作由服务端调用 Waline 接口。用户状态筛选需要 [Waline management-v1 overlay](../../deploy/tencent/waline-overlay/)。管理用的 Waline bearer 仅保存在进程内，与会话和账号版本绑定，后台进程重启后相应操作可能需要重新登录。回复或审核可触发 Waline 通知，结果不明时先回读核对。

`ADMIN_BLOG_ORIGIN` 用于公开内容链接。`ADMIN_COMMENT_SOURCE_ROOT` 可指向独立、只读的公开内容副本，仅用于补足未能在 `ADMIN_CONTENT_ROOT` 找到的评论来源名称。只需提供 `src/content/posts/` 和 `src/content/dynamic/`，读取失败时回退为路径。正式环境下的内容同步见 [腾讯运维手册](../../deploy/tencent/README.md#后台公开内容自动同步)。

## 内容私稿、媒体与设置

- 后台私稿在 PostgreSQL 中独立存储，仓库文章的 `draft: true` 只控制构建可见性。保存保留源码，按修订做条件更新并记录请求 ID 以支持幂等。来源有变更时保留正在编辑的输入，由操作者核对差异。发布另行校验来源与内容标识。
- 动态的本机副本和待上传图片保存在浏览器 IndexedDB。在线保存或发布使用请求 ID 和版本，回执不完整时先核对受理情况。已受理的公开和撤回任务仍等待双源核验。
- 媒体上传及保存进入受保护存储，确认发布后才交付公开副本。`ADMIN_MEDIA_DESTINATIONS` 在服务端为 `article`、`gallery`、`wallpaper`、`music` 配置目标。发布计划固定媒体用途和目标，旧记录沿其已保存的路径读取。私有本地根与公开交付目录分开。前台公开媒体路线及交付边界见[媒体约定](../../docs/agent-reference/media.md)。
- 站点设置复用前台 [配置契约](../../src/config/contracts/)，以本人私稿保存。恢复本页默认仅作用于当前分区，设置历史恢复生成新私稿。发布前核对同一份设置私稿中的全部变更、目标和附件。评论策略由服务端管理，友链外站检查默认关闭，报表不参与调序。
- 「此刻」在「站点设置」中可编辑日期、开场白和 1–12 条近况，照片可引用已公开动态的本地配图。移除引用保留附件。动态失去可见性或删除配图时，前台不显示该照片。缺省值来自 [now.ts](../../src/data/now.ts)，默认预览 `/now/`。

## 外部收藏与访问分析

站主可进入「站点设置 → 页面管理 → 外部收藏同步」。`GET /api/external-sync` 显示已启用且配置账号的来源及快照状态。设置 `ADMIN_EXTERNAL_SYNC_DIR` 后，`POST /api/external-sync/:source` 可手动刷新并返回新增、变更和移除条数。优先读取同步目录，缺失时读取内容根目录。刷新写入离线快照和封面，公开站点更新需另行纳入构建和发布。

Umami 汇总使用服务端只读 API。访问细分和事件需要自建只读数据源，未配置的能力显示缺口。历史字段口径与隔离验收见 [第三阶段记录](../../docs/archive/admin/PHASE3.md)。
