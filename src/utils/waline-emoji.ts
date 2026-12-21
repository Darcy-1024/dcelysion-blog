export const WALINE_EMOJI_BASE = "https://unpkg.com/@waline/emojis@1.4.0";

export type WalineEmojiPackId = "bmoji" | "bilibili" | "weibo";

export interface WalineEmojiItem {
	/** Shortcode inserted into Markdown, e.g. `:bmoji_doge:` */
	code: string;
	/** Prefix + item name, e.g. `bmoji_doge` */
	key: string;
	packId: WalineEmojiPackId;
	/** Friendly display label (Chinese / English) */
	label: string;
	/** Additional search keywords */
	keywords: string;
	/** Direct CDN image URL */
	url: string;
}

export interface WalineEmojiPack {
	id: WalineEmojiPackId;
	name: string;
	prefix: string;
	iconUrl: string;
	items: WalineEmojiItem[];
}

type RawPackSpec = {
	id: WalineEmojiPackId;
	name: string;
	folder: string;
	prefix: string;
	icon: string;
	items: readonly string[];
};

const LABEL_MAP: Record<string, string> = {
	// Common across packs
	doge: "狗头",
	unavailble_doge: "失效狗头",
	smile: "微笑",
	silme: "微笑",
	lovely: "可爱",
	cute: "可爱",
	blush: "害羞",
	blushing: "脸红",
	grin: "呲牙",
	laugh: "大笑",
	haha: "哈哈",
	joy: "笑哭",
	smile_cry: "笑哭",
	angry: "生气",
	rage: "愤怒",
	bye: "再见",
	hammer: "敲打",
	kiss: "亲亲",
	love: "爱心",
	give_love: "比心",
	mask: "口罩",
	money: "发财",
	quiet: "嘘",
	shh: "嘘",
	sad: "难过",
	unhappy: "不开心",
	shy: "害羞",
	sick: "生病",
	ill: "生病",
	slient: "沉默",
	no_mouth: "无语",
	smirk: "坏笑",
	smirking: "奸笑",
	slap: "打脸",
	antic: "滑稽",
	comical: "滑稽",
	desire: "色",
	heart_eyes: "花痴",
	longing: "憧憬",
	no_idea: "摊手",
	look_down: "鄙视",
	clap: "鼓掌",
	applaud: "鼓掌",
	bravo: "妙啊",
	yum: "馋",
	yum1: "流口水",
	sleep: "睡觉",
	sleepy: "困",
	sleeply: "困",
	dizzy_face: "晕",
	chuckle: "偷笑",
	titter: "偷笑",
	disappointed: "失望",
	flushed: "尴尬",
	awkward: "尴尬",
	no: "不行",
	shuai: "衰",
	suprised: "惊讶",
	wow: "哇",
	wa: "哇",
	oh: "哦",
	ah: "啊",
	aaa: "啊啊啊",
	think: "思考",
	hmm: "嗯",
	um: "嗯",
	um_2: "呃",
	emm: "emm",
	vomit: "吐",
	spit: "吐血",
	spit_blodd: "吐血",
	scream: "惊恐",
	scared: "害怕",
	sob: "大哭",
	cry: "哭",
	wail: "大哭",
	face_cry: "泪目",
	sunglasses: "墨镜",
	cool: "酷",
	greddy: "贪吃",
	pick_nose: "挖鼻",
	annoyed: "白眼",
	annoyed_left: "左哼哼",
	annoyed_right: "右哼哼",
	confused: "疑惑",
	what: "疑惑",
	question_mask: "问号",
	grievance: "委屈",
	poor: "可怜",
	wink: "眨眼",
	rolling_eyes: "翻白眼",
	roll_eye: "翻白眼",
	watermalon: "吃瓜",
	crack_melon_seeds: "吃瓜",
	onlooker: "吃瓜",
	yawn: "哈欠",
	hufen: "互粉",
	husky: "二哈",
	dog_annoyed: "狗子嫌弃",
	dog_bye: "狗子再见",
	dog_consider: "狗子沉思",
	dog_cry: "狗子哭",
	dog_joy: "狗子笑哭",
	dog_laugh: "狗子大笑",
	dog_sweat: "狗子流汗",
	dog_think: "狗子思考",
	dog_yum: "狗子馋",
	cat: "喵喵",
	cat_annoyed: "猫嫌弃",
	cat_bye: "猫再见",
	cat_cry: "猫哭",
	cat_think: "猫思考",
	girl_annoyed: "女生嫌弃",
	boy: "男孩",
	girl: "女孩",
	panda: "熊猫",
	pig: "猪头",
	rabbit: "兔子",
	ultraman: "奥特曼",
	wool_group: "毛线团",
	yan: "烟",
	xi: "喜",
	soap: "肥皂",
	meng: "萌",
	jiong: "囧",
	geili: "给力",
	shenma: "神马",
	alpaca: "草泥马",
	sweat: "流汗",
	miantian: "腼腆",
	tiaokan: "调侃",
	zhoumei: "皱眉",
	crazy: "抓狂",
	thumbsup: "点赞",
	thumb_up: "点赞",
	good: "赞",
	nosebleed: "流鼻血",
	not_care: "不在乎",
	trollface: "滑稽脸",
	test: "测试",
	hot: "热",
	ok: "OK",
	not_open: "打不开",
	call: "打call",
	hei: "嘿",
	heihei: "嘿嘿",
	hehe: "呵呵",
	naughty: "调皮",
	bao_fu: "暴富",
	tibetan_fox: "藏狐",
	dudu: "嘟嘟",
	heartbeat: "心动",
	lemon: "酸了",
	insidious: "阴险",
	stagnate: "呆滞",
	oops: "哎呀",
	hem: "哼",
	hurt: "受伤",
	cold: "冷",
	palming: "捂脸",
	hard: "难",
	grimace: "鬼脸",
	shui_dao: "水到",
	koi: "锦鲤",
	fu: "福",
	drumstick: "鸡腿",
	snow: "下雪",
	cheers: "干杯",
	win: "胜利",
	strong: "强",
	thanks: "感谢",
	please: "拜托",
	hug_together: "抱抱",
	knees: "跪了",
	my_fault: "我的错",
	abandon: "放弃",
};

const RAW_PACKS: readonly RawPackSpec[] = [
	{
		id: "bmoji",
		name: "B站小黄脸",
		folder: "bmoji",
		prefix: "bmoji_",
		icon: "unavailble_doge",
		items: [
			"unavailble_doge",
			"hot",
			"silme",
			"mask",
			"doge",
			"bravo",
			"ok",
			"wow",
			"not_open",
			"onlooker",
			"comical",
			"grin",
			"call",
			"hei",
			"naughty",
			"bao_fu",
			"crack_melon_seeds",
			"smile_cry",
			"tibetan_fox",
			"blush",
			"give_love",
			"dudu",
			"oh",
			"heartbeat",
			"lemon",
			"wail",
			"blushing",
			"what",
			"haha",
			"smirking",
			"hehe",
			"titter",
			"ah",
			"um",
			"insidious",
			"jiong",
			"stagnate",
			"heihei",
			"wa",
			"cute",
			"emm",
			"good",
			"applaud",
			"um_2",
			"oops",
			"sad",
			"hem",
			"hurt",
			"cold",
			"ill",
			"scared",
			"spit",
			"palming",
			"shh",
			"hmm",
			"bye",
			"roll_eye",
			"sleeply",
			"hard",
			"cool",
			"unhappy",
			"grimace",
			"aaa",
			"angry",
			"shui_dao",
			"koi",
			"fu",
			"drumstick",
			"snow",
			"cheers",
			"love",
			"win",
			"strong",
			"thanks",
			"please",
			"thumb_up",
			"hug_together",
			"knees",
			"my_fault",
			"abandon",
		],
	},
	{
		id: "bilibili",
		name: "BiliBili",
		folder: "bilibili",
		prefix: "bb_",
		icon: "cute",
		items: [
			"doge",
			"sob",
			"heart_eyes",
			"cry",
			"sad",
			"smirk",
			"sweat",
			"antic",
			"miantian",
			"spit_blodd",
			"tiaokan",
			"zhoumei",
			"bye",
			"clap",
			"confused",
			"crazy",
			"cute",
			"money",
			"rage",
			"scared",
			"shy",
			"think",
			"vomit",
			"sleepy",
			"flushed",
			"kiss",
			"rolling_eyes",
			"thumbsup",
			"yum",
			"yum1",
			"lovely",
			"sunglasses",
			"pick_nose",
			"annoyed",
			"awkward",
			"grievance",
			"no_mouth",
			"slap",
			"slient",
			"sleep",
			"greddy",
			"chuckle",
			"nosebleed",
			"not_care",
			"trollface",
			"face_cry",
			"look_down",
			"mask",
			"dizzy_face",
			"test",
			"question_mask",
		],
	},
	{
		id: "weibo",
		name: "微博",
		folder: "weibo",
		prefix: "weibo_",
		icon: "doge",
		items: [
			"smile",
			"lovely",
			"blush",
			"grin",
			"laugh",
			"joy",
			"angry",
			"bye",
			"hammer",
			"kiss",
			"love",
			"mask",
			"money",
			"quiet",
			"rage",
			"sad",
			"shy",
			"sick",
			"slient",
			"smirk",
			"slap",
			"antic",
			"desire",
			"longing",
			"no_idea",
			"look_down",
			"clap",
			"yum",
			"sleep",
			"dizzy_face",
			"chuckle",
			"disappointed",
			"flushed",
			"heart_eyes",
			"no",
			"shuai",
			"suprised",
			"think",
			"vomit",
			"scream",
			"sleepy",
			"sob",
			"sunglasses",
			"greddy",
			"pick_nose",
			"annoyed",
			"awkward",
			"confused",
			"grievance",
			"poor",
			"wink",
			"rolling_eyes",
			"watermalon",
			"annoyed_left",
			"annoyed_right",
			"yawn",
			"hufen",
			"doge",
			"husky",
			"dog_annoyed",
			"dog_bye",
			"dog_consider",
			"dog_cry",
			"dog_joy",
			"dog_laugh",
			"dog_sweat",
			"dog_think",
			"dog_yum",
			"cat",
			"cat_annoyed",
			"cat_bye",
			"cat_cry",
			"cat_think",
			"girl_annoyed",
			"boy",
			"girl",
			"panda",
			"pig",
			"rabbit",
			"ultraman",
			"wool_group",
			"yan",
			"xi",
			"soap",
			"meng",
			"jiong",
			"geili",
			"shenma",
			"alpaca",
		],
	},
];

export const WALINE_EMOJI_PACKS: readonly WalineEmojiPack[] = RAW_PACKS.map(
	(pack) => ({
		id: pack.id,
		name: pack.name,
		prefix: pack.prefix,
		iconUrl: `${WALINE_EMOJI_BASE}/${pack.folder}/${pack.prefix}${pack.icon}.png`,
		items: pack.items.map((item) => {
			const key = `${pack.prefix}${item}`;
			const label = LABEL_MAP[item] ?? item.replaceAll("_", " ");
			return {
				code: `:${key}:`,
				key,
				packId: pack.id,
				label,
				keywords:
					`${label} ${item} ${key} ${pack.name} ${pack.id}`.toLowerCase(),
				url: `${WALINE_EMOJI_BASE}/${pack.folder}/${key}.png`,
			};
		}),
	}),
);

const EMOJI_MAP = new Map<string, WalineEmojiItem>();
for (const pack of WALINE_EMOJI_PACKS) {
	for (const item of pack.items) {
		EMOJI_MAP.set(item.key, item);
	}
}

export const WALINE_EMOJI_SHORTCODE_RE: RegExp =
	/:((?:weibo|bb|bmoji)_[a-z0-9_]+):/g;

export function resolveWalineEmoji(
	keyOrCode: string,
): WalineEmojiItem | undefined {
	const key =
		keyOrCode.startsWith(":") && keyOrCode.endsWith(":")
			? keyOrCode.slice(1, -1)
			: keyOrCode;
	return EMOJI_MAP.get(key);
}

export type WalineTextPart =
	| { type: "text"; text: string }
	| { type: "emoji"; emoji: WalineEmojiItem };

export function splitWalineEmojiText(text: string): WalineTextPart[] {
	if (!text.includes(":")) return text ? [{ type: "text", text }] : [];
	const parts: WalineTextPart[] = [];
	let lastIndex = 0;
	const re = new RegExp(WALINE_EMOJI_SHORTCODE_RE.source, "g");
	for (const match of text.matchAll(re)) {
		const index = match.index ?? 0;
		const emoji = EMOJI_MAP.get(match[1]);
		if (!emoji) continue;
		if (index > lastIndex) {
			parts.push({ type: "text", text: text.slice(lastIndex, index) });
		}
		parts.push({ type: "emoji", emoji });
		lastIndex = index + match[0].length;
	}
	if (lastIndex < text.length) {
		parts.push({ type: "text", text: text.slice(lastIndex) });
	}
	return parts;
}

export function replaceWalineEmojiWithAlt(text: string): string {
	if (!text.includes(":")) return text;
	return text.replace(WALINE_EMOJI_SHORTCODE_RE, (raw, key: string) => {
		const emoji = EMOJI_MAP.get(key);
		return emoji ? `[${emoji.label}]` : raw;
	});
}
