# 脚本索引

从仓库根目录执行。已注册命令以 [package.json](../package.json) 为准，Windows 可在 `pnpm` 前加 `corepack`。构建参数和验证组合见[构建与验证参考](../docs/agent-reference/build.md)。

## 内容与检查

| 入口 | 职责与影响 |
| --- | --- |
| `pnpm new-post` · `pnpm new-dynamic` | 创建本地内容文件。动态附件和发布要求见[动态发布技能](../.agents/skills/publish-dynamic/SKILL.md)。 |
| `pnpm check:docs` | [工程文档校验](check-docs.mjs)全程离线。现行文档链接或锚点失效、根 README 运行时版本声明缺失或不符时，检查失败。归档链接失效及文档引用未注册的 pnpm 脚本时，提示警告。 |
| `pnpm check:links --offline --strict` | [博客内容链接检查](check-links.ts)覆盖站内链接与 Wiki Link。省略 `--offline` 时可探测外链和友链。 |
| `pnpm check:privacy` · `pnpm check-fonts` | 分别核对既有构建产物的公开边界和字体体积。 |
| `pnpm test:unit` | 运行源码和脚本的单元测试。[验证要求](../docs/agent-reference/build.md#验证要求)列出其他测试入口。 |
| [本地歌词时间轴复检](../docs/agent-reference/media.md#本地歌词时间轴复检) | 使用已生成的本地对齐锚点，通过播放器的解析和渲染转换对比修复前后。可指定曲目增量复检，候选仅写入 `.tmp/`。 |
| `pnpm lint` · `pnpm format` | 写入整个 `src/` 与 `scripts/`。局部只读检查用 `pnpm exec biome check <相关文件>`。 |
| [quarantine-bad-posts.mjs](quarantine-bad-posts.mjs) | 会移动文章文件，未经明确要求不得运行。 |

## 数据同步与资源生成

| 入口 | 职责与影响 |
| --- | --- |
| `pnpm sync:external` · `pnpm sync:circle` · `pnpm sync:friend-weights` | 请求外源 API 或公开站点并生成数据与快照。见[构建与外源依赖](../docs/agent-reference/build.md#构建生成文件与外部依赖)及[友链维护](../docs/agent-reference/workflows.md#新增或维护友链含朋友圈订阅源)中的输出范围。 |
| `pnpm export:home-sync` | 将主页所需的配置和选路契约导出为 JSON，默认写入标准输出，指定 `--output` 时写入该文件。 |
| `pnpm lqips` · `pnpm github-cards` · `pnpm gallery-previews` | 更新图片占位、GitHub 卡片或相册预览。命令可写入受版本控制的 JSON，GitHub 卡片刷新可联网。相册预览的上传与验收见[媒体约定](../docs/agent-reference/media.md)。 |
| 音乐配色、封面、律动侧车与歌词工具 | 执行前按[媒体约定](../docs/agent-reference/media.md)核对源文件、网络访问、输出及上传范围。 |

## 构建、发布与运维

| 入口 | 职责与影响 |
| --- | --- |
| `pnpm build` | [构建编排](build/index.ts)验证媒体快照、生成资源、执行 Astro 构建、建立搜索索引并校验产物。可改写生成缓存与受版本控制的 JSON。 |
| [prepare-sites-dist.ts](prepare-sites-dist.ts) | 生成 Sites 静态服务入口。Sites 授权和验证见[发布与线上核验](../docs/agent-reference/deploy.md#openai-sites)。 |
| [finalize-blog-release.mjs](finalize-blog-release.mjs) · [package-public-blog.mjs](package-public-blog.mjs) · [download-blog-release.mjs](download-blog-release.mjs) | 筛选公开产物、打包或从 GitHub 下载同提交的共享 Release。打包和下载组装会写入产物目录，正式发布使用云端共享包。见[共享 Release](../docs/agent-reference/deploy.md#共享-release)。 |
| [verify-blog-route.mjs](verify-blog-route.mjs) · [indexnow.mjs](indexnow.mjs) | 前者对公开双站发起只读请求，正式验收须传完整 SHA。后者在规范域版本匹配后可向外部服务提交收录通知。见[部署状态核验](../docs/agent-reference/deploy.md#部署状态核验)与[规范域收录](../docs/agent-reference/deploy.md#规范域收录)。 |
| [prepare-admin-candidate.mjs](prepare-admin-candidate.mjs) | 生成后台候选目录。数据库迁移、部署和恢复入口见[独立后台发布与运维](../admin/docs/publishing.md)。 |
| 腾讯云公开媒体同步 | 可更新对象存储及公开清单，按 [COS 与 CDN 媒体运维](../deploy/tencent/media-routing.md)选择对应方案。 |
