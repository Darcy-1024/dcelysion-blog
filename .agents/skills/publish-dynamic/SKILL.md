---
name: publish-dynamic
description: "在本博客创建或修改动态（src/content/dynamic），处理用户正文及可选图片附件。"
---

# 发布动态

完成可验证的动态内容，遵循仓库 AGENTS.md 的 Git 与 Sites 授权边界。

## 修改既有动态

历史曾由 Memos 导出的动态（文件名 `YYYY-MM-DD-HHmmss-memos-<16位摘要>.md`）已完成原地接管，现均由原生动态工作台与本仓库统一维护；修改这类历史文件时务必保留原文件名、slug、Waline 评论路径、UTC ISO `published` 字段与 `./images/memos-image-*.avif` 路径。

## 内容约定

- 正文、标点、表情保持用户原样；图片按用户指定顺序，否则按附件顺序。不擅自润色或添加标签。
- 发布前检查正文是否有语法错误、语句不通顺或标点使用错误。发现疑似问题时，说明对应原句、问题和建议改法；注意区分错误与用户有意保留的口语、语气和风格。除非用户已明确授权修正，否则不直接改动正文；没有发现问题时也在交付结果中简要说明。
- 在 `src/content/dynamic/` 创建不冲突的 `YYYY-MM-DD-HHmmss.md`；时间取 `siteConfig.timezone`，配置不可用才回退 `Asia/Shanghai`。
- 手写动态的 `published` 保持下例无时区的墙钟格式，不擅加 `+08:00` 或 `Z`。[动态 API](../../../src/pages/api/dynamic.json.ts) 将 schema 的日期转为时间戳，[formatDynamicDate](../../../src/utils/date-utils.ts) 再按 UTC 输出月日/年月日与时分（`formatDynamicDateFull` 含秒），添加偏移会改变显示值。历史已带 `Z` 的 ISO 时间保留原值不随意改写。
- 默认公开、不置顶、不填写位置。仅按用户要求添加 `draft`、`pinned`、`location`、`topics` 或 `refs`（正文中的 `#话题` 也会自动提取）。最小 frontmatter：

```yaml
---
published: YYYY-MM-DD HH:mm:ss
---
```

- 图片使用 `![简短描述](./images/semantic-name.avif)`。有附件时阅读 [图片处理与验证](references/images.md)；纯文字任务不加载图片流程。
- B 站视频使用单行指令 `::bilibili{bvid="BV..." title="视频标题" author="UP主" cover="https://..." duration="时长" badge="角标" desc="简介" views="播放量" danmaku="弹幕数"}`（仅 `bvid`/`url` 与 `title` 必填，其余按需填写）：动态列表页渲染为视频链接卡片，动态详情页自动渲染为内嵌 B 站播放器。

## 完成标准

确认文件符合当前内容 schema、正文与要求一致、时间及可选元数据正确、没有覆盖现有文件。选择能验证本次内容的检查；纯文字动态无需仅因本 Skill 而运行图片生成流程。涉及图片时完成参考中的构建与资产验证。新写入 `src/content/dynamic/` 的 `.md` 动态会在后台「动态」列表加载时自动幂等导入 `dc_admin.dynamic_records`，无需额外手工导入。

交付文件与验证结果。若用户尚未授权提交或推送，保留本地结果并说明未提交或未推送；只有完成用户要求的发布目标需要该授权时才询问。已有本任务明确授权则按授权继续，不重复索要相同确认。只暂存任务文件，使用 Conventional Commits，并验证推送及配置的自动部署实际结果。Sites 授权与确认方式以根目录规定为准。
