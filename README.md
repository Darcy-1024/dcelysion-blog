<div align="center">

<img src="public/assets/brand/dcelysion-portal-v3-dark.png" alt="DcElysion" width="260" />

# DcElysion Blog

**东方未晞的个人博客 · 唯有那份炫目，未曾忘却**

这里是我在互联网上的一处自留地。平时会在上面写写长文与漫评，晒晒刚到的黑胶唱片，也整理自己看过的番剧、推过的视觉小说和随手拍下的照片。

[访问博客](https://blog.dcelysion.cn/) · [个人主页](https://dcelysion.cn/) · [订阅更新](https://blog.dcelysion.cn/rss/) · [本地运行与复用](#本地运行) · [反馈问题](https://github.com/Darcy-1024/dcelysion-blog/issues)

**简体中文** · [English](README.en.md)

![Astro](https://img.shields.io/badge/Astro-页面构建-BC52EE?logo=astro&logoColor=white)
![Svelte](https://img.shields.io/badge/Svelte-交互组件-FF3E00?logo=svelte&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-类型支持-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-样式系统-06B6D4?logo=tailwindcss&logoColor=white)

</div>

![DcElysion 博客首页](docs/images/dcelysion/home.webp)

## 站点导览

| 栏目 | 这里放了什么 |
| --- | --- |
| 📖 [文章](https://blog.dcelysion.cn/archive/) | 深度漫评、建站记录与日常随笔，支持按年份、分类或标签检索。 |
| 🌸 [动态](https://blog.dcelysion.cn/dynamic/) | 介于日记与朋友圈之间的日常碎片、唱片开箱与生活近况。 |
| 🖼️ [相册](https://blog.dcelysion.cn/gallery/) | 按主题收纳的摄影与画面，点进封面即可按原图比例浏览。 |
| 🚀 [项目](https://blog.dcelysion.cn/projects/) | 个人作品与工程实践清单，含「東方未晞」电子印章、博客与独立管理后台等。 |
| 🎵 [我的歌单](https://blog.dcelysion.cn/music/) | 沉浸式大封面播放视图与随身歌单，复用跨页保活的全局音乐播放器。 |
| 🐾 [年度足迹](https://blog.dcelysion.cn/footprint/) | 纯静态聚合每年的公开文章、日常动态、ACGN 离线收藏快照与站内馆藏。 |
| 📝 [此刻](https://blog.dcelysion.cn/now/) | 随手更新的近况便笺，记录最近在听的歌、琢磨的事与当下照片。 |
| 🎮 [Bangumi](https://blog.dcelysion.cn/bangumi/) · [VNDB](https://blog.dcelysion.cn/vndb/) | 我追过的动画番剧与推过的视觉小说，按观看与游玩状态归档。 |
| 💬 [友链](https://blog.dcelysion.cn/friends/) · [留言板](https://blog.dcelysion.cn/guestbook/) | 去朋友的独立小站串门，或者在留言板打声招呼。 |

## 文章，从这里读起

一些灵光一现的念头、折腾技术的记录，或是看完某部作品后不吐不快的长评，都会沉淀在这里。如果你是第一次来，不妨从这几篇读起：

- 🎬 **[《从不喊“欧尼酱”的她，为何却成为十几年来无法超越的妹系经典？》](https://blog.dcelysion.cn/posts/yosuga-no-sora-kasugano-sora/)** —— 从《缘之空》与《悠之空》回看春日野穹，聊聊她身上那场关于依存、异化与重生的浪漫主义悲剧。
- 🤔 **[《AI 会让人更聪明，还是更愚蠢？》](https://blog.dcelysion.cn/posts/ai-smarter-or-dumber/)** —— 第一次借助 AI 从零搭完博客之后，留下的一点思考。
- 🎂 **[《博客 100 天纪念》](https://blog.dcelysion.cn/posts/博客100天纪念/)** —— 一篇迟来的百日回顾，记录这个小站是怎么从最初的“毛坯房”一点点打磨成现在这样的。

对于一个博客而言，最重要的终究还是阅读本身的体验。因此我在文章排版、本地字体与章节导航上做了不少减法——开启**沉浸阅读**后，可以一键收起顶部横幅、导航栏与两侧边栏，剥离多余的视觉干扰，让视线与注意力重新回到文字本身；退出时也会稳稳回到刚才读到的位置。

有章节的文章会显示目录，短文没有小标题时会自动收起目录卡片。滚动时，右下角会显示阅读进度，停下来后恢复为返回顶部的箭头。在 iPad 等以触摸为主要输入的设备上，普通文章页的顶部导航在滚动时保持可见。

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/article.webp" alt="常规文章阅读页：封面、正文与章节目录" /></td>
<td width="50%"><img src="docs/images/dcelysion/reading.webp" alt="开启沉浸阅读后：收起横幅与侧栏，专注正文" /></td>
</tr></table>

文章末尾的「東方未晞」印章会随深浅色主题切换。落款下方可以直接点赞、分享海报，或接着阅读同系列文章。

![文章页尾的题记与后续阅读入口](docs/images/dcelysion/article-end.webp)

如果想翻看旧文，可以在 [归档](https://blog.dcelysion.cn/archive/) 页通过写作热力图按年月定位。文章有标注时，也能按创作方式、内容类型和写作状态筛选。哪怕只记得正文里的半句话，[全文搜索](https://blog.dcelysion.cn/search/) 也会高亮命中的上下文片段。从结果返回搜索页时，会恢复离开前的关键词。

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/archive.webp" alt="归档写作热力图与按年份排列的时间线" /></td>
<td width="50%"><img src="docs/images/dcelysion/search.webp" alt="全文搜索与命中片段预览" /></td>
</tr></table>

<details>
<summary>手机归档将十二个月排成两行，点亮的月份可以直接跳转到当月文章。</summary>

<img src="docs/images/dcelysion/archive-mobile.webp" width="320" alt="手机归档的月份按钮和两行文章标题" />

</details>

## 动态与相册，收纳日常的碎片

那些不足以铺陈成万字长文的转瞬即逝，都落在了这两个角落：

我会把 **[动态](https://blog.dcelysion.cn/dynamic/)** 看作“日记与朋友圈的结合体”。无论是刚收到的《绝区零》原声黑胶开箱照，还是周末碰上台风时的几句碎碎念，都可以随手记录下来。翻找旧动态时，可以按关键词、年份和话题筛选。打开动态详情页，就能按顺序看到全部配图，还可以在评论区留言，或生成海报分享。竖版配图会完整放进海报，手机横过来时，预览和操作按钮左右分开。

![图文动态与互动分享入口](docs/images/dcelysion/dynamic.webp)

**[相册](https://blog.dcelysion.cn/gallery/)** 则按主题整理了平时拍下的照片与喜欢的视觉画面。可以顺着封面和标签慢慢挑；点进其中一本后，横图与竖图会按照各自的画幅比例自然排开，手机上也能从封面顶部直接返回列表。新版还会把公开壁纸图片和公开文章的正文插图收进自动相册，合并重复图片并保留来源，不收录私有稿和加密正文。

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/gallery.webp" alt="相册列表、封面与分类标签" /></td>
<td width="50%"><img src="docs/images/dcelysion/album.webp" alt="单本相册内的自适应照片排版" /></td>
</tr></table>

## 番组与视觉小说收藏

作为一个常年浸染在二次元里的玩家与观众，我也把自己的精神食粮搬到了博客上。

看过的动画与番剧整理在 **[Bangumi 番组计划](https://blog.dcelysion.cn/bangumi/)**，推过的 Galgame 则单独收在 **[VNDB 视觉小说](https://blog.dcelysion.cn/vndb/)** 页。每一部作品都配有直观的封面墙，并按“想看 / 在看 / 看过（或已玩）”分好了状态——既是给自己留一份足迹归档，也方便路过的同好对对电波。

![VNDB 视觉小说收藏与作品封面墙](docs/images/dcelysion/vndb.webp)

## 音乐与外观：一点关于视听的执念

我对站点的音乐和视觉呈现始终有些执念。导航栏和侧栏里的播放器塞满了我平时写字或发呆时常听的曲子，在保留高音质音频与动态视频壁纸的同时，也尽量兼顾了加载速度；得益于站内的无刷新局部跳转，翻看不同页面时音乐也不会中断，可以挑一首伴着慢慢逛。

在普通页面，播放器先加载随身歌单的前 9 首。进入「我的歌单」再补齐完整列表，正在播放的歌不用从头开始。支持的浏览器还可通过系统媒体控件切歌、暂停和继续播放。

![音乐播放器与展开的歌单](docs/images/dcelysion/music.webp)

想专心听歌，可以点进 **[我的歌单](https://blog.dcelysion.cn/music/)**。播放页采用随封面变化的 WebGL 流体背景与动态主题配色，旋律线与背景流速随节奏起伏；右上角的设置弹层可以开关封面主题色与音频律动，或按需切换播放线路与重新测速，遇到卡顿时也支持原地切线续播。播放失败时会停在当前歌曲，可以点播放重试，或为有备用来源的歌曲手动换线重试。歌单支持按曲名或歌手搜索，点击曲目序号可以回到当前播放位置。

底栏可以打开歌词、切换播放模式或展开歌单。歌词按需加载，暂停时也能浏览，支持逐字同步与双语显示，点击某一句可以跳到对应位置。纯音乐会显示「纯音乐，请欣赏」。浏览器会记住上次的选择。电脑上收起面板后，封面会移到中央。手机上展开歌单时，封面缩到曲名旁，播放键和进度条留在原位。切到其他页面后，音乐会继续播放。

完整歌单加载失败时，可以在页顶点「重试」；已经加载的歌曲仍可播放。

![完整歌单加载失败时的重试按钮](docs/images/dcelysion/music-playlist-retry.webp)

![我的歌单双栏沉浸式播放视图](docs/images/dcelysion/music-vinyl.webp)

手机上，播放页固定在一屏内，封面配色延伸到屏幕上下边缘。滑动歌单或歌词时，播放控件留在原位。

<p align="center">
  <img src="docs/images/dcelysion/music-vinyl-mobile.webp" alt="手机端歌单播放页" width="320" />
  <img src="docs/images/dcelysion/music-queue-mobile.webp" alt="手机端展开完整歌单，播放控件留在原位" width="320" />
</p>

如果你对阅读界面有自己的偏好，可以在显示设置里把首页文章从单列切换为网格、调整阅读字号与深浅色主题，或是拉动卡片透明度，让底下的背景壁纸多透出来一点。到了小屏手机上，首页也会自动换用竖幅壁纸与单列卡片。

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/home-light.webp" alt="浅色模式下的博客首页" /></td>
<td width="50%"><img src="docs/images/dcelysion/settings.webp" alt="显示设置面板中的外观、布局与阅读字号选项" /></td>
</tr></table>

<p align="center"><img src="docs/images/dcelysion/mobile.webp" alt="手机端博客首页" width="320" /></p>

手机上的全屏和覆盖壁纸会延伸到视口上下边缘，全屏首屏的标题仍居中显示。

<p align="center"><img src="docs/images/dcelysion/home-fullscreen-mobile.webp" alt="手机端全屏壁纸与居中的首页标题" width="320" /></p>

## 认识我，或者留下脚印

想知道屏幕另一边是谁，可以从 **[关于页](https://blog.dcelysion.cn/about/)** 认识我。页末的署名旁有一对「東方未晞」电子印章，白文取法汉玉印，朱文是轻九叠篆，取宋元叠篆的回折笔意，重新调整了「方」字的笔势与留白。博客之外，我还搭了一个延续同套视觉风格、能换壁纸听歌的独立 **[个人主页](https://dcelysion.cn/)**，作为整张个人网络名片的门面。

![博客关于页](docs/images/dcelysion/about.webp)

关于页和导航「我的」菜单里的 **[此刻](https://blog.dcelysion.cn/now/)**，是一张偶尔换一换的近况便笺。最近在听的歌、琢磨的事，还有下一步想做什么，都记在这里。点开便笺上的照片，可以回到拍下它那天的动态。

![此刻：一张照片和最近的几件小事](docs/images/dcelysion/now.webp)

**[项目](https://blog.dcelysion.cn/projects/)** 收录了「東方未晞」电子印章、博客、独立管理后台、我的歌单和个人主页。每张卡片用一两句话介绍作品，点进详情就能看到设计过程、截图和技术细节。

在 **[年度足迹](https://blog.dcelysion.cn/footprint/)** 里，可以按月回看文章和动态，重读当年写得最长的一篇文章，也可以翻看 Bangumi、VNDB 与朋友圈的离线快照。

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/projects.webp" alt="个人作品集的双列卡片、简介与访问入口" /></td>
<td width="50%"><img src="docs/images/dcelysion/footprint.webp" alt="年度足迹回顾页：月度创作节奏、公开时间线与离线收藏快照" /></td>
</tr></table>

**[友链](https://blog.dcelysion.cn/friends/)** 里收集了许多朋友的独立小站，挑一张卡片就能去串门；如果你也维护着自己的博客，页面下方附有本站资料，并支持通过交互式申请生成器实时预览卡片效果、一键复制留言。

和某篇文章有关的想法可以直接写在文末；如果只是路过想打声招呼，或者有不知道该发在哪里的话，就来 **[留言板](https://blog.dcelysion.cn/guestbook/)** 坐坐——评论区支持注册登录与点赞互动，同时也完整保留了最低门槛的匿名留言。习惯用阅读器追更的朋友，则可以在 **[订阅页](https://blog.dcelysion.cn/rss/)** 直接复制 RSS 或 Atom 地址。

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/friends.webp" alt="友链交换资料与交互式申请生成器" /></td>
<td width="50%"><img src="docs/images/dcelysion/guestbook.webp" alt="留言板与评论互动区" /></td>
</tr></table>

---

## 幕后与技术细节

- **围绕个人表达持续打磨**：基于 [Firefly](https://github.com/CuteLeaf/Firefly) 主题深度定制，底层采用 Astro、Svelte、TypeScript 与 Tailwind CSS 构建，逐步扩展出动态、相册、Bangumi / VNDB 收藏与沉浸式阅读模式。
- **连贯的视听与浏览**：通过 Swup 实现站内局部导航，切换页面时音乐播放与阅读状态平滑衔接；配合 Pagefind 提供带命中片段预览的静态全文搜索。
- **完整的互动与管理闭环**：接入自托管的 Waline 评论与账号体系；独立的[管理后台](admin/README.md)采用 Svelte 5 + Node.js + PostgreSQL 架构，内置分组工作台、全局命令面板（`Ctrl K`）与任务中心，提供长文双栏实时写作（含自动私存、从公开动态带入素材、定时发布与公开撤回）、原生动态工作台（多图整理与 EXIF 时间提取、私密/归档/定时发布、动态转文章草稿、双源核验与移动端离线 PWA）、四用途分桶媒体与壁纸/歌单可视化管理、14 分区契约化站点设置（支持双端预览与 30 次历史回溯）、评论/用户治理、发布记录与整站回退，以及覆盖全站趋势、单篇阅读完成度、友链双向往来与互动热力图的 4 视图访问分析。

<details>
<summary>查看编辑器、站点设置和访问分析（本地隔离环境实拍）</summary>

用手机写动态时，表情面板从底部展开，选好后光标回到正文。桌面上写作时可以边编辑边看即时预览，查阅 Markdown 语法，也可以从已有的公开动态带入素材。

![文章编辑、即时预览与自动保存状态](docs/images/dcelysion/admin-editor.jpg)

在「站点设置 → 此刻」里，可以换一张公开动态里的照片，添几条近况并调整顺序。改动先存为私稿，预览满意后再发布。

![站点设置的私有保存、预览与发布](docs/images/dcelysion/admin-settings.jpg)

「站点设置 → 页面管理」里可以查看追番和游戏收藏上次同步的时间与条数。启用手动同步后，刷新会列出新增、变更和移除的数量。快照随下一次构建发布，不会直接改动线上页面。

![页面管理中的外部收藏同步](docs/images/dcelysion/admin-external.jpg)

![访问分析总览，使用隔离样例事件](docs/images/dcelysion/admin-analytics.jpg)

</details>

## 本地运行

本地开发需要 **Node.js ≥ 22.23.4** 与 Corepack；包管理器固定为 **pnpm 11.22.0**，具体依赖版本以 [package.json](package.json) 为准。

```sh
git clone https://github.com/Darcy-1024/dcelysion-blog.git
cd dcelysion-blog
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

启动后访问终端输出的本地地址（默认为 [localhost:4321](http://localhost:4321/)）。

| 常用命令 | 说明 |
| --- | --- |
| `corepack pnpm dev` | 启动博客本地开发服务器 |
| `corepack pnpm check` | 运行 Astro 类型与语法检查 |
| `corepack pnpm build` | 构建静态站点并生成 Pagefind 搜索索引等资源 |
| `corepack pnpm preview` | 在本地预览构建后的静态产物 |
| `corepack pnpm new-post <name>` | 使用模板创建一篇新文章 |
| `corepack pnpm admin:dev` | 启动配套内容管理后台（需单独配置环境） |
| `corepack pnpm admin:build` → `corepack pnpm admin:desk-fixture` | 构建后台后启动仅限本机的隔离体验，使用临时数据和本地目标 |

构建所需的外部依赖与排障方法见 [构建与验证](docs/agent-reference/build.md)。

## 换成自己的博客

站点资料、导航栏、外观与功能开关集中在 [`src/config/`](src/config/README.md)，文章与动态等 Markdown 内容放在 `src/content/`。

```text
src/
├── components/     页面组件、侧边栏与音乐播放器
├── config/         站点信息、导航、外观与功能配置
├── content/        文章与动态内容
└── pages/          页面路由与 RSS / Atom 订阅入口
admin/              配套可视化内容管理后台
public/             字体、图标等静态资源
scripts/            内容创建、媒体处理与构建辅助脚本
docs/               项目参考文档与页面截图
```

本仓库保存着我自己的线上站点配置。如果你想基于它搭建自己的博客，请先替换站点资料、个人文章与动态、媒体域名及第三方服务配置，并仅使用你有权发布的素材。

详细配置项见 [配置文件说明](src/config/README.md)，日常内容维护见 [工作流参考](docs/agent-reference/workflows.md)，音乐、相册与存储配置见 [媒体约定](docs/agent-reference/media.md)。

## 部署

默认静态构建通过 `corepack pnpm build` 将博客输出到 `dist/`。仓库包含以下托管配置：

| 平台 | 配置文件 | 用途 |
| --- | --- | --- |
| Vercel | [`vercel.json`](vercel.json) | 安装依赖并直接构建 `dist/`，配置安全响应头与静态资源缓存。 |
| Cloudflare Workers | [`wrangler.jsonc`](wrangler.jsonc) | 将 `dist/` 作为静态资源托管。 |
| GitHub Pages | [`deploy.yml`](.github/workflows/deploy.yml) | 校验同一提交的公开 Release，上传并部署 Pages artifact。 |
| EdgeOne Pages | [`edgeone.json`](edgeone.json) | 获取已校验的同一提交产物，为探针与静态资源配置响应头。 |

本站常规发布由 [`public-blog.yml`](.github/workflows/public-blog.yml) 在 `master` 上构建一次。GitHub Pages、Cloudflare 和 EdgeOne 共用对应完整提交 SHA 的 `blog-<SHA>` Release，包内仅有公开博客文件。正式部署、线上核验和临时托管切换记录见 [部署与核验手册](docs/agent-reference/deploy.md)。

### Fork 后部署自己的站点

1. 先替换站点与内容配置。在 [`siteConfig.ts`](src/config/siteConfig.ts) 将 `site_url` 改为你的公开地址。
2. 直接构建时，按本地运行的版本要求安装依赖，运行 `corepack pnpm build`，发布 `dist/`。若沿用仓库的部署配置，按平台调整：

   - **GitHub Pages**：选择 GitHub Actions 作为发布来源。修改 [`deploy.yml`](.github/workflows/deploy.yml)，用安装依赖与构建替换下载步骤，保留上传和部署步骤。使用其他分支时一并调整触发条件与分支判断。
   - **EdgeOne**：将安装命令从 `node --version` 改为安装依赖，并将构建命令从下载改为直接构建。
   - **Cloudflare Workers**：若控制台沿用了本站的下载命令，将它换成安装依赖和直接构建。

3. 发布到 GitHub Pages 的项目路径（`https://<用户>.github.io/<仓库>/`）时，还要把 [`astro.config.mjs`](astro.config.mjs) 的 `base` 从 `/` 改为仓库路径，如 `/my-blog`，检查以 `/` 开头的导航、静态资源和 Pagefind 请求是否包含子路径，并在部署后检查直接访问和刷新。使用根路径自定义域时可保留 `base: "/"`。

若选择复用共享 Release 流程，需启用 Fork 的 [`public-blog.yml`](.github/workflows/public-blog.yml)，并把 [`scripts/download-blog-release.mjs`](scripts/download-blog-release.mjs) 中写死的上游 Release 地址改为自己的仓库。部署端必须下载与自身完整提交 SHA 对应的 Release。

<details>
<summary><strong>可选构建环境变量</strong></summary>

| 变量名 | 作用 |
| --- | --- |
| `PUBLIC_SITE_LANG` | 覆盖站点语言（如 `en`），未设置时读取配置文件。 |
| `PUBLIC_DISPLAY_SETTINGS` | 覆盖显示设置面板的开关状态（`true` / `false`）。 |
| `GITHUB_TOKEN` | 用于获取文章内 GitHub 仓库卡片的元数据，减少匿名 API 限流。 |
| `CF_WORKERS` | 为需要 Cloudflare 适配器的构建启用 `@astrojs/cloudflare`。通常的静态构建无需设置。 |

</details>

配套管理后台单独部署，启动、隔离预览及生产配置见 [管理后台手册](admin/README.md)。

## 文档与贡献

- [项目文档索引](docs/README.md) 汇总架构、构建、写作、媒体与部署手册。
- [贡献指南](CONTRIBUTING.md) 说明如何提交改动、选择检查并记录验收结果。

## 致谢与素材说明

感谢 [CuteLeaf / Firefly](https://github.com/CuteLeaf/Firefly) 提供主题基础，以及它所源自的 [saicaca / Fuwari](https://github.com/saicaca/fuwari)。同时也感谢 [Astro](https://astro.build/)、[Svelte](https://svelte.dev/)、[Tailwind CSS](https://tailwindcss.com/)、[Swup](https://swup.js.org/)、[Pagefind](https://pagefind.app/) 等开源项目。

站点正文字体采用 [MiSans](https://hyperos.mi.com/font/faq) 与 [霞鹜文楷](https://github.com/lxgw/LxgwWenKai)。博客内的文章、图片、音乐、字体及其他第三方素材权利归各自权利人所有，复用代码时请遵循对应授权协议；流萤相关视觉素材归《崩坏：星穹铁道》及其权利人所有。

项目代码基于 [LICENSE](LICENSE) 开源，保留原作者版权声明：

- Copyright (c) 2024 saicaca
- Copyright (c) 2025 CuteLeaf

[English README](README.en.md) 为本页的英文版本。[上游 Firefly 文档归档](docs/archive/upstream/) 保留主题的繁体中文、日文与韩文说明。
