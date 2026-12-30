import type { CoverPaletteRecord } from "../utils/color/palette";

export type { CoverPaletteRecord } from "../utils/color/palette";

// 音乐播放器配置
export type MusicPlayerConfig = {
	// 使用方式：'meting' 或 'local'
	mode?: "meting" | "local"; // "meting" 使用 Meting API，"local" 使用本地音乐列表

	// 默认音量 (0-1)
	volume?: number;

	// 播放模式：'list'=列表循环, 'one'=单曲循环, 'random'=随机播放
	playMode?: "list" | "one" | "random";

	// 是否显示歌词
	showLyrics?: boolean;

	// 是否启用底部悬浮歌词（PC端为三行歌词，移动端为一行歌词，播放时显示允许手动关闭，重新播放后会再次展示）
	showFloatingLyrics?: boolean;

	// 是否在导航栏显示音乐播放器
	showInNavbar?: boolean;

	// 是否在侧边栏显示音乐播放器组件
	showInSidebar?: boolean;

	// 非「我的歌单」页面（侧栏、导航栏、移动端抽屉等）仅展示并循环前 N 首曲目；不填或 <= 0 表示全部
	widgetTrackLimit?: number;

	// Meting API 配置
	meting?: {
		// Meting API 地址
		api?: string;

		// 音乐平台：netease=网易云音乐, tencent=QQ音乐, kugou=酷狗音乐, xiami=虾米音乐, baidu=百度音乐
		server?: "netease" | "tencent" | "kugou" | "xiami" | "baidu";

		// 类型：song=单曲, playlist=歌单, album=专辑, search=搜索, artist=艺术家
		type?: "song" | "playlist" | "album" | "search" | "artist";

		// 歌单/专辑/单曲 ID 或搜索关键词
		id?: string;

		// 认证 token（可选）
		auth?: string;

		// 备用 API 配置（当主 API 失败时使用）
		fallbackApis?: string[];
	};

	// 本地音乐配置（当 mode 为 'local' 时使用）
	local?: {
		coverPalettes?: Record<string, CoverPaletteRecord>;
		playlist?: Array<{
			id?: string;
			name: string; // 歌曲名称
			artist: string; // 艺术家
			url: string; // 音乐文件路径（支持 public 相对路径或完整 HTTPS URL）
			alacUrl?: string;
			cover?: string; // 封面图片路径（支持 public 相对路径或完整 HTTPS URL）
			lrc?: string; // 歌词内容或文件路径，支持 LRC 格式
		}>;
	};
};
