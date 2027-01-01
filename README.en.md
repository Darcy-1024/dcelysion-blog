<div align="center">

<img src="public/assets/brand/dcelysion-portal-v3-dark.png" alt="DcElysion" width="260" />

# DcElysion Blog

**The personal blog of 东方未晞 · Only that dazzling light, never forgotten**

My corner on the internet—where I write long-form essays and anime reviews, share vinyl unboxings, and keep track of the anime, visual novels, and photos I love.

[Visit the blog](https://blog.dcelysion.cn/) · [Homepage](https://dcelysion.cn/) · [Subscribe](https://blog.dcelysion.cn/rss/) · [Run locally](#run-locally) · [Report an issue](https://github.com/Darcy-1024/dcelysion-blog/issues)

[简体中文](README.md) · **English**

![Astro](https://img.shields.io/badge/Astro-pages-BC52EE?logo=astro&logoColor=white)
![Svelte](https://img.shields.io/badge/Svelte-components-FF3E00?logo=svelte&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-types-3178C6?logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-styles-06B6D4?logo=tailwindcss&logoColor=white)

</div>

![DcElysion blog homepage](docs/images/dcelysion/home.webp)

> [!NOTE]
> The blog itself is written in Chinese. This page introduces what lives on the site and how to run or adapt the code for your own blog.

## Site overview

| Section | What's inside |
| --- | --- |
| 📖 [Articles](https://blog.dcelysion.cn/archive/) | Deep-dive anime & VN essays, site-building notes, and personal reflections—browsable by year, category, or tag. |
| 🌸 [Timeline](https://blog.dcelysion.cn/dynamic/) | A cross between a diary and a social feed: everyday moments, unboxings, and quick thoughts. |
| 🖼️ [Gallery](https://blog.dcelysion.cn/gallery/) | Photo albums organized by theme, displayed in their natural aspect ratios. |
| 🚀 [Projects](https://blog.dcelysion.cn/projects/) | Personal works and engineering notes, including the digital seal, blog, and standalone admin dashboard. |
| 🎵 [Playlist](https://blog.dcelysion.cn/music/) | Full-screen immersive player with WebGL fluid backdrop, synced lyrics, and dual-source routing. |
| 🐾 [Footprint](https://blog.dcelysion.cn/footprint/) | Static yearly recap aggregating public posts, timeline updates, and offline ACGN snapshots. |
| 📝 [Now](https://blog.dcelysion.cn/now/) | A periodically updated "now" note with current listens, focus, and a linked photo. |
| 🎮 [Bangumi](https://blog.dcelysion.cn/bangumi/) · [VNDB](https://blog.dcelysion.cn/vndb/) | My anime and visual novel collections, organized by watch and play status. |
| 💬 [Friends](https://blog.dcelysion.cn/friends/) · [Guestbook](https://blog.dcelysion.cn/guestbook/) | Indie blogs from friends around the web, plus a guestbook to say hello. |

## Start with a few articles

Fleeting ideas, technical write-ups, and long-form reviews after finishing a memorable work all end up here. If you're visiting for the first time, these three posts give a good sense of what the blog is about:

- 🎬 **[Why Has the Silver-Haired Girl Who Never Says "Onii-chan" Remained an Unsurpassed Imouto Classic?](https://blog.dcelysion.cn/posts/yosuga-no-sora-kasugano-sora/)** — Revisiting *Yosuga no Sora* and *Haruka na Sora* to unpack Kasugano Sora's romantic tragedy of codependency, alienation, and rebirth.
- 🤔 **[Does AI Make Us Smarter, or Dumber?](https://blog.dcelysion.cn/posts/ai-smarter-or-dumber/)** — Reflections written right after building the first version of this blog with AI.
- 🎂 **[100 Days of the Blog](https://blog.dcelysion.cn/posts/博客100天纪念/)** — Looking back on how a bare-bones template slowly grew into the site you see today.

For a blog, nothing matters more than the reading experience itself. I spent a lot of time paring away distractions—refining local fonts, spacing, and chapter navigation. Turning on **Immersive Reading** tucks away the top banner, navbar, and sidebars so your eyes can stay on the text, and returns you to your exact scroll position when you exit.

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/article.webp" alt="Article page with cover, body, and table of contents" /></td>
<td width="50%"><img src="docs/images/dcelysion/reading.webp" alt="Article page in immersive reading mode" /></td>
</tr></table>

Older posts are visualized by a year-by-month writing heatmap and chronological timeline in the [Archive](https://blog.dcelysion.cn/archive/), and indexed with full-text [Search](https://blog.dcelysion.cn/search/), which previews matching excerpts right in the results so you can find a post even from half a remembered sentence.

## Timeline, gallery, and collections

Moments that don't need a multi-thousand-word essay live in the **[Timeline](https://blog.dcelysion.cn/dynamic/)** and **[Gallery](https://blog.dcelysion.cn/gallery/)**—whether it's unboxing a *Zenless Zone Zero* vinyl soundtrack, jotting down thoughts on a rainy weekend, or grouping favorite photos into themed albums. Each timeline post has its own permalink, comments, and a one-click shareable poster card. Automatic albums collect public wallpapers and illustrations from published posts, combine duplicates, and preserve source links. Private drafts and encrypted content are excluded.

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/dynamic.webp" alt="Timeline posts with images and interactions" /></td>
<td width="50%"><img src="docs/images/dcelysion/gallery.webp" alt="Gallery album covers and tags" /></td>
</tr></table>

My anime and visual novel logs live on the **[Bangumi](https://blog.dcelysion.cn/bangumi/)** and **[VNDB](https://blog.dcelysion.cn/vndb/)** pages, complete with cover walls filtered by *Plan to Watch / Watching / Completed* status.

## Music & visual presentation

I have a soft spot for audiovisual presentation. The navbar and sidebar players initially load the first nine tracks. Opening the playlist loads the full queue. Playback continues as you move between pages.

For focused listening, **[Playlist](https://blog.dcelysion.cn/music/)** offers a full-screen immersive view with cover-reactive WebGL fluid backgrounds, dynamic OKLCH accent palettes, 60Hz audio motion, word-synced / TTML bilingual lyrics, and in-place route switching between domestic and overseas media origins. If playback fails, the player stays on the current track. Press play to retry, or switch sources manually when the track has a fallback. If the full queue fails to load, use **Retry** at the top of the page. Tracks that already loaded remain playable.

![Full-screen immersive playlist view](docs/images/dcelysion/music-vinyl.webp)

In Display Settings, you can switch the homepage between list and grid layouts, adjust reading font size, toggle light or dark themes, or tune card transparency to let more of the background wallpaper shine through. On mobile screens, the homepage automatically adapts to a portrait wallpaper and a single-column feed.

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/home-light.webp" alt="Homepage in light mode" /></td>
<td width="50%"><img src="docs/images/dcelysion/settings.webp" alt="Appearance, layout, and reading font-size options in display settings" /></td>
</tr></table>

## About, Now, Projects & community

You can learn more about the person behind the screen on the **[About](https://blog.dcelysion.cn/about/)** page (featuring custom digital seals), check what I'm currently up to on **[Now](https://blog.dcelysion.cn/now/)**, browse **[Projects](https://blog.dcelysion.cn/projects/)** and **[Footprint](https://blog.dcelysion.cn/footprint/)**, or visit my standalone **[Homepage](https://dcelysion.cn/)** that shares the same visual identity and playlist. Drop by **[Friends](https://blog.dcelysion.cn/friends/)** to explore other indie blogs (with an interactive application generator and live card preview), leave a note in the **[Guestbook](https://blog.dcelysion.cn/guestbook/)** (supporting both logged-in accounts and zero-friction anonymous comments), or grab the RSS / Atom feed from the **[Subscribe](https://blog.dcelysion.cn/rss/)** page.

<table><tr>
<td width="50%"><img src="docs/images/dcelysion/now.webp" alt="Now page with a recent photo and updates" /></td>
<td width="50%"><img src="docs/images/dcelysion/projects.webp" alt="Projects portfolio cards" /></td>
</tr></table>

---

## Under the hood

- **Tailored for personal publishing**: Deeply customized from the [Firefly](https://github.com/CuteLeaf/Firefly) theme using Astro, Svelte, TypeScript, and Tailwind CSS, extended with timeline posts, photo albums, Bangumi / VNDB collections, and immersive reading mode.
- **Seamless browsing & search**: Powered by Swup for continuous in-site transitions without interrupting audio playback, paired with Pagefind for static full-text search with excerpt highlighting.
- **Self-hosted interaction & tooling**: Integrates self-hosted Waline comments and user accounts, a standalone [admin dashboard](admin/README.md) built with Svelte 5, Node.js, and PostgreSQL featuring a command palette (`Ctrl K`), task center, split-view article authoring with scheduled publishing & withdrawal, a native Dynamic Studio (multi-image organizer with EXIF timestamps, private/archived/scheduled publishing, dual-origin verification, and offline mobile PWA), 4-purpose bucketed media & wallpaper/music desks, 14-section contract-backed site settings with a Now page editor, preview & history, release history and site rollback, and four Umami analytics views covering site trends, reading completion, friend-link traffic, and interaction heatmaps.

## Run locally

Requires **Node.js ≥ 22.23.4** and Corepack. The package manager is pinned to **pnpm 11.22.0**; see [package.json](package.json) for exact versions.

```sh
git clone https://github.com/Darcy-1024/dcelysion-blog.git
cd dcelysion-blog
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

Open the local address printed by the dev server ([localhost:4321](http://localhost:4321/) by default).

| Command | Purpose |
| --- | --- |
| `corepack pnpm dev` | Start the local blog dev server |
| `corepack pnpm check` | Run Astro type and syntax checks |
| `corepack pnpm build` | Build the static site and generate Pagefind search indexes |
| `corepack pnpm preview` | Preview the production build locally |
| `corepack pnpm new-post <name>` | Scaffold a new article from template |
| `corepack pnpm admin:dev` | Start the companion admin dashboard (requires separate setup) |
| `corepack pnpm admin:build` → `corepack pnpm admin:desk-fixture` | Build and launch an isolated local admin preview with fixture data |

See [build and verification](docs/agent-reference/build.md) for build dependencies and troubleshooting.

## Make it your own

Site metadata, navigation, appearance, and feature toggles live in [`src/config/`](src/config/README.md), while Markdown articles and timeline posts live in `src/content/`.

```text
src/
├── components/     Page components, sidebars, and music player
├── config/         Site metadata, navigation, appearance, and feature toggles
├── content/        Articles and timeline posts
└── pages/          Routes and RSS / Atom feeds
admin/              Companion visual content admin dashboard
public/             Fonts, icons, and static assets
scripts/            Content creation, media processing, and build scripts
docs/               Project reference docs and screenshots
```

This repository contains my live personal site configuration. If you adapt it for your own blog, please replace the site info, personal posts, media domains, and third-party service settings, and only publish assets you have the rights to use.

See the [configuration guide](src/config/README.md), [content workflows](docs/agent-reference/workflows.md), and [media guide](docs/agent-reference/media.md) for day-to-day maintenance.

## Deploy

The default static build (`corepack pnpm build`) writes the blog to `dist/`. The repository includes these hosting configurations:

| Platform | Config | Purpose |
| --- | --- | --- |
| Vercel | [`vercel.json`](vercel.json) | Installs dependencies, builds `dist/`, and sets security and cache headers. |
| Cloudflare Workers | [`wrangler.jsonc`](wrangler.jsonc) | Serves `dist/` as static assets. |
| GitHub Pages | [`deploy.yml`](.github/workflows/deploy.yml) | Verifies the matching public release, then uploads and deploys the Pages artifact. |
| EdgeOne Pages | [`edgeone.json`](edgeone.json) | Downloads the matching verified build and sets headers for probes and assets. |

The regular release pipeline builds once on `master` through [`public-blog.yml`](.github/workflows/public-blog.yml). GitHub Pages, Cloudflare, and EdgeOne use the `blog-<SHA>` release for the full commit SHA. The release contains only public blog files. See the [deployment guide](docs/agent-reference/deploy.md) for production verification and temporary hosting changes.

### Deploy your fork

1. Replace the site settings and content, and set `site_url` in [`siteConfig.ts`](src/config/siteConfig.ts) to your public URL.
2. To build directly, install dependencies using the versions in the local setup instructions, run `corepack pnpm build`, and publish `dist/`. If you reuse the repository's deployment configuration, make these hosting changes:

   - **GitHub Pages**: Select GitHub Actions as the publishing source. In [`deploy.yml`](.github/workflows/deploy.yml), replace the download step with dependency installation and a build, keeping the artifact upload and deploy steps. Update the trigger and branch condition if you use a branch other than `master`.
   - **EdgeOne**: Replace both the placeholder install command (`node --version`) and the download command with dependency installation and a build.
   - **Cloudflare Workers**: If you copied this site's build settings, replace the download command with dependency installation and a build.

3. For a GitHub Pages project URL (`https://<user>.github.io/<repo>/`), set `base` in [`astro.config.mjs`](astro.config.mjs) to the repository path (e.g. `/my-blog`). It defaults to `/`. Ensure root-relative navigation, asset URLs, and Pagefind requests include the project path, then test direct visits and reloads after deployment. A custom domain served at the root can keep `base: "/"`.

To share a release across platforms, enable [`public-blog.yml`](.github/workflows/public-blog.yml) in your fork and change the hard-coded release URL in [`scripts/download-blog-release.mjs`](scripts/download-blog-release.mjs) to your repository. Each deploy must use the release for its exact full commit SHA.

<details>
<summary><strong>Optional build environment variables</strong></summary>

| Variable | Effect |
| --- | --- |
| `PUBLIC_SITE_LANG` | Overrides the configured site language (e.g. `en`). |
| `PUBLIC_DISPLAY_SETTINGS` | Overrides the display settings panel toggle (`true` / `false`). |
| `GITHUB_TOKEN` | Fetches repository metadata for in-article GitHub cards and reduces anonymous API rate limits. |
| `CF_WORKERS` | Enables `@astrojs/cloudflare` for builds that need the adapter. Regular static hosting can leave it unset. |

</details>

The admin dashboard deploys separately. See the [admin guide](admin/README.md) for startup, the isolated preview, and production configuration.

## Documentation and contributing

- The [documentation index](docs/README.md) links to architecture, build, content, media, and deployment guides.
- The [contribution guide](CONTRIBUTING.md) explains how to submit changes, select checks, and report validation results.

## Credits & assets

Thanks to [CuteLeaf / Firefly](https://github.com/CuteLeaf/Firefly) for the theme foundation, and to [saicaca / Fuwari](https://github.com/saicaca/fuwari) upon which Firefly is built. Thanks also to [Astro](https://astro.build/), [Svelte](https://svelte.dev/), [Tailwind CSS](https://tailwindcss.com/), [Swup](https://swup.js.org/), [Pagefind](https://pagefind.app/), and the broader open-source community.

The site is typeset with [MiSans](https://hyperos.mi.com/font/faq) and [LXGW WenKai](https://github.com/lxgw/LxgwWenKai). Articles, images, music, fonts, and other third-party assets belong to their respective owners—please follow their licenses when reusing code. Firefly-related artwork belongs to *Honkai: Star Rail* and its rights holders.

Code is licensed under [LICENSE](LICENSE), retaining the original copyright notices:

- Copyright (c) 2024 saicaca
- Copyright (c) 2025 CuteLeaf

The [upstream Firefly documentation archive](docs/archive/upstream/) preserves the theme guides in Traditional Chinese, Japanese, and Korean. The [Chinese README](README.md) is the main introduction to DcElysion.
