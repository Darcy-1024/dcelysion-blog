# 长期参考｜余弦の博客与 GitHub 项目

[余弦の博客](https://blog.cosine.ren/) · [关于](https://blog.cosine.ren/about) · [文章 RSS](https://blog.cosine.ren/rss.xml) · [个人 GitHub：yusixian](https://github.com/yusixian) · [项目组织：cosZone](https://github.com/cosZone)

**首轮核对：2026-12-15。** 这是一份按问题查找的学习索引。优先看我们已有实现的来源和差异，再看独立项目里能解决同类问题的做法。项目入选不代表本站或余弦博客正在使用它。

- **看读者实际能用什么**：以实站为准。首轮用浏览器查看了首页、滚动后的文章页和 390px 宽文章页；其余栏目按公开页面内容核对。
- **看主题如何实现**：[cosZone/astro-koharu](https://github.com/cosZone/astro-koharu) 是作者整理过的示例仓库，不是个人站的完整副本。以下关键源码链接固定到[本次核对的提交](https://github.com/cosZone/astro-koharu/tree/e91d3859f72d18a47a149507f00b77b4c2b7ad72)。旧仓库 [cos_blogs](https://github.com/yusixian/cos_blogs) 已标注弃用。
- **看还有哪些方向**：[个人项目列表](https://github.com/yusixian?tab=repositories)与[组织仓库](https://github.com/orgs/cosZone/repositories)分开看。下文选读了项目说明、部分源码和作者复盘，不把路线图当作已发布功能，也不假定所有项目都已本机运行。

## 一、本站已有对应实现

### 导航和长文阅读

[首页](https://blog.cosine.ren/)把导航叠在封面上，站名居中，进入内容区后才分出作者信息与置顶文章。[长文](https://blog.cosine.ren/post/astro-lqip-implementation)滚动后，顶栏收成悬浮胶囊，左侧目录下方还能看到文章在分类中的位置。390px 下顶栏收起文字菜单，给正文让出整行。值得学的是**依次回答“这是哪里、我读到哪、下一篇在哪”**，而不是复制配色和装饰。

| 交互 | 参考实现 | 本站落点与复查场景 |
| --- | --- | --- |
| 导航滑块 | [glide.ts](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/lib/glide.ts) 把中心与宽度分开计算；[useGlideIndicator](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/hooks/useGlideIndicator.ts) 负责跟随目标、处理布局变化。 | [glide-spring.ts](../../src/utils/glide-spring.ts) 与 [navbar-pill.ts](../../src/utils/navbar-pill.ts) 已注明来源。快速移过长短不同的菜单项，再改变窗口宽度，看滑块能否准确落位。 |
| 阅读进度和目录跟随 | [useReadingProgress](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/hooks/useReadingProgress.ts) 区分当前章节与逐帧进度；[useTocGlide](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/hooks/useTocGlide.ts) 允许当前行在可视区的一段范围内自然移动。 | [toc-utils.ts](../../src/utils/toc-utils.ts) 已有章节进度和 15%–75% 跟随区间。用多级标题、延迟加载图片和手动滚动目录检查，不让目录每滚一行就抢回位置。 |
| 长距离跳转 | [heading-scroll-lock.ts](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/lib/heading-scroll-lock.ts) 在程序滚动时暂时锁定目标标题，避免沿途章节依次闪过。 | [本站锁定逻辑](../../src/utils/heading-scroll-lock.ts) 还要适配 Swup。跨章节点击后用滚轮打断，再切页返回，检查旧锁是否释放、目录能否重新跟随。 |

### 图片占位与构建

先读作者的 [LQIP 设计复盘](https://blog.cosine.ren/post/astro-lqip-implementation)，再对照[主题生成脚本](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/scripts/generateLqips.ts)和[本站生成脚本](../../scripts/generate-lqips.ts)。主题在构建时提取图片颜色，输出轻量渐变占位；本站已有源文件哈希、算法版本和忽略目录。占位改善的是等待时的观感，不能替代原图优化。调整算法时，分别检查冷构建、无改动复建和同名换图，避免旧缓存掩盖错误。

### 友链与短动态

[友链页](https://blog.cosine.ren/friends)把关系分组、站点介绍和申请表放在一起；[碎碎念](https://blog.cosine.ren/moments)为短消息提供时间链接、搜索和独立 RSS。前者可学习如何说明推荐关系，后者适合研究如何找回旧动态。

本站[友链配置](../../src/config/friendsConfig.ts)已收录余弦的站点、文章 RSS 和 Koharu 频道。[权重脚本](../../scripts/sync-friend-weights.ts)的 `koharuMoments` 先确认频道存在，再按游标分页并按消息 ID 计数。**这是友链统计，不是本站动态的数据源。** 调整统计先核对频道可见性、游标和重复 ID；改本站[动态页](../../src/pages/dynamic/index.astro)则从自己的数据来源与路由约定出发。

## 二、按阅读与创作任务选样本

| 任务 | 样本与可借鉴做法 | 对本站的判断问题 |
| --- | --- | --- |
| 让新读者进入一个系列 | [余弦杂谈](https://blog.cosine.ren/weekly)先突出最新一期，再按年份列往期；[单期](https://blog.cosine.ren/post/weekly-36)保留独立文章地址。 | 读者能否从首页进入最新一期，再找到前一期，不必记住标签或期号？ |
| 让旧文章可检索、可判断 | [归档](https://blog.cosine.ren/archives)把写作日历与创作方式、时效提醒等筛选并列。 | 对照[归档面板](../../src/components/controls/ArchivePanel.astro)。本站已落地 `aiUsage`、`contentKind`、`writingStatus`、`outdated` 字段与 `PostColophon.astro`；没有标注的文章仍保持不自动归类。 |
| 减少写作与预览的差异 | [写作室](https://blog.cosine.ren/editor)把编辑、预览、语法和文章属性放在一起；[主题说明](https://github.com/cosZone/astro-koharu#readme)区分浏览器草稿与本地 CMS 写文件。 | 先用同一篇带代码、图片和特殊语法的文章对照预览与最终渲染。预览、保存和发布应有清楚的边界；草稿与加密正文不进入公开检索、摘要或导出。 |
| 给个人站保留兴趣入口 | [歌单](https://blog.cosine.ren/music)用短评和图片表达偏好，[追番](https://blog.cosine.ren/bangumi)单独成页。 | 对照[本站追番页](../../src/pages/bangumi.astro)。内容介绍与播放器、收藏数据分开考虑；沿用离线同步和本地封面，不在页面构建时临时拉取。 |
| 给静态博客加动态能力 | [Astro 6 迁移复盘](https://blog.cosine.ren/post/astro-6-migration)解释了为什么保留静态主站；[koharu-suite](https://github.com/cosZone/koharu-suite)提供可选的采集、存档、查询与 RSS 服务。 | 对照[公开接口讨论](https://github.com/cosZone/koharu-suite/issues/33)和[路线图](https://github.com/cosZone/koharu-suite/issues/1)：权限过滤发生在分页前还是后？服务不可用时哪些静态内容仍能读？不据此替换本站后台。 |

## 三、主题之外的 GitHub 项目

### 内容采集、整理与分发

- [Moe Copy AI](https://github.com/yusixian/moe-copy-ai) → [FE Bits 周刊存档](https://github.com/yusixian/fe-bits-weekly)：前者研究网页正文与元数据提取、人工修订和导出，后者研究如何把频道里的零散分享整理成有原稿、有出处的系列。这是推荐的学习顺序，不代表二者已自动打通。
- [BroadcastChannel](https://github.com/yusixian/BroadcastChannel) 是 [miantiao-me 原项目](https://github.com/miantiao-me/BroadcastChannel)的 fork。拿公开频道生成网页和 RSS，与 Suite 自己保存消息及修订的方式对照：只需要展示，还是还要支持历史检索与恢复？
- [Hanori · 花织](https://github.com/yusixian/hanori)把多机器人、订阅、定时提醒和插件放进同一管理端。适合参考后台如何区分消息来源、处理任务和发送目标，不作为博客运行依赖。

### 工具、交互与个人产品

- [cosine-toolbox](https://github.com/yusixian/cosine-toolbox/blob/main/src/tools/index.ts) 与 [acg-sedai](https://github.com/yusixian/acg-sedai/blob/main/src/tools/index.ts)：并排读两个工具注册表。前者收录颜色、URL、粒子等工具，后者聚焦动画世代；两者都从分类清单派生工具和路由。本站若增加专题入口，先检查能否由已有 [pageRegistry](../../src/config/pageRegistry.ts) 统一控制。
- [p5-three-lab](https://github.com/yusixian/p5-three-lab)与[图像转粒子复盘](https://blog.cosine.ren/post/dynamic-particle-system-tech-analysis)：把视觉实验与生产页面分开。评估首帧、暂停、切页销毁及减少动态效果的静态替代，再决定是否采用。
- [cosine-music](https://github.com/yusixian/cosine-music) / [配套后端](https://github.com/yusixian/cosine-music-backend)是独立音乐推荐项目。与主题的[音频控制](https://github.com/cosZone/astro-koharu/blob/e91d3859f72d18a47a149507f00b77b4c2b7ad72/src/hooks/useAudioPlayer.ts)对照，区分曲库业务、播放状态和面板显示。
- [MoePeek](https://github.com/cosZone/MoePeek) 与 [MoeKit](https://github.com/cosZone/MoeKit) 同属 cosZone。前者从选中文本回退到剪贴板快照、再到手动输入；后者把项目合入、推送与退役拆开确认。一个适合学输入失败时的替代路径，一个适合学高影响操作的分步确认。
- [Yorozuya](https://github.com/yusixian/yorozuya)从具体生活任务组织翻译、图文和录音工具，区分本地客户端与可选自托管门户。适合研究按用户目标组织功能，以及不同屏幕比例下哪些内容应并排显示。

### AI 协作、验收与发布

| 入口 | 推荐读法 |
| --- | --- |
| [案间 Anjian](https://github.com/yusixian/anjian) · [上游记录](https://github.com/yusixian/anjian/blob/main/UPSTREAM.md) | 从 Ryugi 分叉后独立演进。看如何把一条反馈定位到具体画板、文段和版本，也看如何逐项对照上游而不整包合并。 |
| [Koyori](https://github.com/yusixian/koyori) · [agent-skills](https://github.com/yusixian/agent-skills/blob/main/README.zh-CN.md) | 前者关注技能发现、来源及使用证据，后者拆分审查、简化、浏览器验收和性能分析。先区分需要哪类证据，再选检查，不把外部指令直接纳入本站。 |
| [release-kit](https://github.com/yusixian/release-kit) | 每项用户可见变更独立写说明，先校验，再预览版本计划，最后才写入。可借鉴「计划、执行、实际发布」分开报告的方式。 |
| [教程制作复盘](https://blog.cosine.ren/post/ai-assisted-tutorial-workflow) · [ai-tutorial-workflow](https://github.com/yusixian/ai-tutorial-workflow/blob/main/docs/workflow.md) | 从一段小样开始，给每句脚本稳定 ID，串起配音、逐字稿和修订。适合制作功能演示或排查讲解与录屏不同步的问题。 |

## 四、什么时候回来复查

1. 做对应功能或调研上游时，先从上面选一个问题。看[博客新文章](https://blog.cosine.ren/rss.xml)、[主题变更记录](https://github.com/cosZone/astro-koharu/blob/main/CHANGELOG.md)和相关项目的提交或发布，区分实站表现、仓库实现、未发布计划。
2. 对照本站已有实现，明确「已具备、值得试、暂不采用」及原因。保留 Astro + Svelte、Swup 生命周期、配置契约和隐私边界；参考机制不等于移植 React 组件。主题标注 [AGPL-3.0](https://github.com/cosZone/astro-koharu/blob/main/LICENSE)，实际复用前逐项核对代码与素材许可。
3. 有新判断时，在对应条目补上 **日期 · 来源链接或提交 · 变化 · 本站决定与验证场景**。不为相同结论重复记流水账，不自动拉取、安装、合并或发布。
