import {
	resolveWalineEmoji,
	WALINE_EMOJI_PACKS,
	type WalineEmojiItem,
	type WalineEmojiPack,
} from "../../src/utils/waline-emoji";

export interface UnicodeEmojiEntry {
	char: string;
	label: string;
	keywords: string;
}

export interface UnicodeEmojiGroup {
	id: string;
	label: string;
	icon: string;
	items: readonly UnicodeEmojiEntry[];
}

export type PickerSelection =
	| { kind: "unicode"; value: string; label: string }
	| { kind: "waline"; value: string; emoji: WalineEmojiItem };

function entry(char: string, label: string, extra = ""): UnicodeEmojiEntry {
	return {
		char,
		label,
		keywords: `${label} ${extra} ${char}`.toLowerCase(),
	};
}

export const DEFAULT_FREQUENT_EMOJIS: readonly UnicodeEmojiEntry[] = [
	entry("✨", "闪光", "sparkles star 星星"),
	entry("🌿", "绿叶", "herb leaf 植物"),
	entry("📷", "相机", "camera photo 拍照"),
	entry("🎮", "游戏手柄", "game controller acg"),
	entry("☕", "咖啡", "coffee tea 饮品"),
	entry("🌙", "弯月", "moon night 晚安 月亮"),
	entry("🎵", "音符", "music song 音乐"),
	entry("🍜", "拉面", "ramen noodle 美食"),
	entry("📝", "备忘录", "memo note 记录"),
	entry("🎉", "庆祝", "party tada 撒花"),
	entry("🌸", "樱花", "sakura blossom 花"),
	entry("🔥", "火焰", "fire hot 热门"),
	entry("🥲", "笑着流泪", "smiling tear 破防"),
	entry("🙌", "举起双手", "raised hands 万岁"),
	entry("❤️", "红心", "heart love 喜欢"),
	entry("👍", "点赞", "thumbs up good 棒"),
	entry("😂", "笑哭", "joy laugh 哈哈"),
	entry("🥳", "派对脸", "party celebrate 开心"),
	entry("🥹", "感动", "holding back tears 委屈"),
	entry("🫠", "融化", "melting 摆烂 社死"),
	entry("🫶", "比心", "heart hands 爱心"),
	entry("🫡", "敬礼", "salute 收到"),
	entry("🤯", "震惊", "exploding head 震撼"),
	entry("💫", "流星", "dizzy star 闪耀"),
];

export const UNICODE_EMOJI_GROUPS: readonly UnicodeEmojiGroup[] = [
	{
		id: "smileys",
		label: "表情",
		icon: "😀",
		items: [
			entry("😀", "露齿笑", "grinning happy smile"),
			entry("😃", "大笑", "smiley happy"),
			entry("😄", "眯眼笑", "smile happy"),
			entry("😁", "嘻嘻", "grin"),
			entry("😆", "哈哈", "laughing xd"),
			entry("😅", "苦笑", "sweat smile 尴尬"),
			entry("🤣", "笑得满地打滚", "rofl laugh 爆笑"),
			entry("😂", "笑哭", "joy tears laugh"),
			entry("🙂", "微笑", "slightly smiling"),
			entry("🙃", "倒脸", "upside down 无语"),
			entry("🫠", "融化", "melting 化了"),
			entry("😉", "眨眼", "wink"),
			entry("😊", "害羞笑", "blush smile 开心"),
			entry("😇", "天使笑", "innocent angel"),
			entry("🥰", "满眼爱心", "smiling hearts 幸福"),
			entry("😍", "花痴", "heart eyes 喜欢"),
			entry("🤩", "星星眼", "star struck 崇拜"),
			entry("😘", "飞吻", "kiss heart"),
			entry("😗", "亲亲", "kissing"),
			entry("😚", "害羞亲亲", "kissing closed eyes"),
			entry("😋", "美味", "yum delicious 馋"),
			entry("😛", "吐舌", "stuck out tongue 调皮"),
			entry("😜", "单眼吐舌", "wink tongue 搞怪"),
			entry("🤪", "滑稽", "zany crazy 疯"),
			entry("😝", "眯眼吐舌", "squinting tongue"),
			entry("🤑", "发财", "money mouth 钱"),
			entry("🤗", "抱抱", "hugging hug"),
			entry("🤭", "捂嘴笑", "hand over mouth 偷笑"),
			entry("🫢", "捂嘴惊讶", "open eyes hand"),
			entry("🤫", "嘘", "shushing quiet 安静"),
			entry("🤔", "思考", "thinking hmm 疑问"),
			entry("🫡", "敬礼", "saluting respect"),
			entry("🤐", "闭嘴", "zipper mouth"),
			entry("🤨", "挑眉", "raised eyebrow 怀疑"),
			entry("😐", "面无表情", "neutral 无语"),
			entry("😑", "无语", "expressionless"),
			entry("😶", "沉默", "no mouth"),
			entry("🫥", "虚线脸", "dotted line 隐身"),
			entry("😏", "得意", "smirk 坏笑"),
			entry("😒", "不爽", "unamused 嫌弃"),
			entry("🙄", "翻白眼", "rolling eyes"),
			entry("😬", "龇牙咧嘴", "grimacing 尴尬"),
			entry("😮‍💨", "叹气", "exhaling sigh"),
			entry("😌", "安心", "relieved 惬意"),
			entry("😔", "失落", "pensive 难过"),
			entry("😪", "困", "sleepy"),
			entry("🤤", "流口水", "drooling 馋"),
			entry("😴", "睡觉", "sleeping zzz 晚安"),
			entry("😷", "口罩", "mask sick"),
			entry("🤒", "发烧", "thermometer sick"),
			entry("🤕", "受伤", "head bandage"),
			entry("🤢", "恶心", "nauseated"),
			entry("🤮", "呕吐", "vomiting"),
			entry("🤧", "打喷嚏", "sneezing 感冒"),
			entry("🥵", "热晕", "hot face"),
			entry("🥶", "冻僵", "cold face 冷"),
			entry("🥴", "醉了", "woozy 晕"),
			entry("😵", "晕头转向", "dizzy"),
			entry("🤯", "脑洞炸裂", "exploding head 震惊"),
			entry("🤠", "牛仔", "cowboy"),
			entry("🥳", "派对", "partying celebrate"),
			entry("🥸", "伪装", "disguised"),
			entry("😎", "墨镜酷", "sunglasses cool"),
			entry("🤓", "书呆子", "nerd glasses"),
			entry("🧐", "单片眼镜", "monocle 端详"),
			entry("😕", "困惑", "confused"),
			entry("🫤", "撇嘴", "diagonal mouth"),
			entry("😟", "担心", "worried"),
			entry("🙁", "微丧", "slightly frowning"),
			entry("😮", "惊讶", "open mouth 哇"),
			entry("😯", "吃惊", "hushed"),
			entry("😲", "震惊", "astonished"),
			entry("😳", "脸红", "flushed 害羞"),
			entry("🥺", "恳求", "pleading 委屈 可怜"),
			entry("🥹", "强忍泪水", "holding back tears 感动"),
			entry("😦", "呆住", "frowning open mouth"),
			entry("😨", "害怕", "fearful"),
			entry("😰", "冷汗", "anxious sweat"),
			entry("😥", "松口气流汗", "sad relieved"),
			entry("😢", "哭泣", "cry tear"),
			entry("😭", "大哭", "sob crying 破防"),
			entry("😱", "惊恐", "scream"),
			entry("😖", "纠结", "confounded"),
			entry("😣", "忍耐", "persevere"),
			entry("😞", "失望", "disappointed"),
			entry("😓", "流汗", "downcast sweat"),
			entry("😩", "疲惫", "weary 累"),
			entry("😫", "崩溃", "tired"),
			entry("🥱", "打哈欠", "yawning 困"),
			entry("😤", "傲娇哼", "triumph huff 气"),
			entry("😡", "愤怒", "rage angry"),
			entry("😠", "生气", "angry"),
			entry("🤬", "暴怒", "cursing"),
			entry("😈", "小恶魔笑", "smiling imp"),
			entry("💀", "骷髅", "skull 社死 无语"),
			entry("🤡", "小丑", "clown 竟是我自己"),
			entry("👻", "幽灵", "ghost 可爱"),
			entry("👽", "外星人", "alien"),
			entry("🤖", "机器人", "robot ai"),
		],
	},
	{
		id: "gestures",
		label: "手势",
		icon: "🫶",
		items: [
			entry("👋", "挥手", "wave hello bye"),
			entry("🤚", "举手", "raised back of hand"),
			entry("✋", "停", "raised hand stop"),
			entry("👌", "OK", "ok hand 没问题"),
			entry("🤌", "捏手指", "pinched fingers"),
			entry("🤏", "一点点", "pinching hand"),
			entry("✌️", "耶", "victory peace 剪刀手"),
			entry("🤞", "祈祷好运", "crossed fingers luck"),
			entry("🫰", "小比心", "hand index thumb heart"),
			entry("🤟", "爱你手势", "love you gesture"),
			entry("🤘", "摇滚", "sign of horns rock"),
			entry("🤙", "打电话", "call me 666"),
			entry("👈", "指左", "point left"),
			entry("👉", "指右", "point right"),
			entry("👆", "指上", "point up"),
			entry("👇", "指下", "point down"),
			entry("☝️", "第一", "index pointing up"),
			entry("👍", "点赞", "thumbs up good"),
			entry("👎", "踩", "thumbs down bad"),
			entry("✊", "握拳", "raised fist 加油"),
			entry("👊", "碰拳", "oncoming fist"),
			entry("👏", "鼓掌", "clap applause"),
			entry("🙌", "举起双手", "raising hands 万岁"),
			entry("🫶", "双手比心", "heart hands love"),
			entry("👐", "摊手", "open hands"),
			entry("🤝", "握手", "handshake 合作"),
			entry("🙏", "拜托祈祷", "pray thanks 感谢"),
			entry("✍️", "写作", "writing hand"),
			entry("💪", "加油肌肉", "muscle strong"),
			entry("🫂", "拥抱", "people hugging"),
			entry("👀", "围观", "eyes look 吃瓜"),
			entry("🧠", "大脑", "brain think"),
		],
	},
	{
		id: "nature",
		label: "自然",
		icon: "🌸",
		items: [
			entry("🐱", "小猫", "cat meow 喵"),
			entry("🐶", "小狗", "dog puppy 汪"),
			entry("🐰", "兔子", "rabbit bunny"),
			entry("🦊", "狐狸", "fox"),
			entry("🐻", "小熊", "bear"),
			entry("🐼", "熊猫", "panda"),
			entry("🐨", "考拉", "koala"),
			entry("🐯", "老虎", "tiger"),
			entry("🐸", "青蛙", "frog"),
			entry("🐧", "企鹅", "penguin"),
			entry("🐦", "小鸟", "bird"),
			entry("🦆", "鸭子", "duck"),
			entry("🦉", "猫头鹰", "owl 夜猫子"),
			entry("🦋", "蝴蝶", "butterfly"),
			entry("🐳", "鲸鱼", "whale"),
			entry("🐬", "海豚", "dolphin"),
			entry("🐙", "章鱼", "octopus"),
			entry("🐾", "爪印", "paw prints"),
			entry("🌸", "樱花", "cherry blossom sakura"),
			entry("🌹", "玫瑰", "rose"),
			entry("🌺", "芙蓉", "hibiscus"),
			entry("🌻", "向日葵", "sunflower"),
			entry("🌷", "郁金香", "tulip"),
			entry("🌼", "小花", "blossom"),
			entry("💐", "花束", "bouquet"),
			entry("🌿", "绿叶", "herb leaf"),
			entry("🍀", "四叶草", "four leaf clover 幸运"),
			entry("🍁", "枫叶", "maple leaf 秋天"),
			entry("🍂", "落叶", "fallen leaf"),
			entry("🌲", "松树", "evergreen tree"),
			entry("🌴", "椰子树", "palm tree 海边"),
			entry("🌵", "仙人掌", "cactus"),
			entry("☀️", "太阳", "sun sunny 晴天"),
			entry("🌤️", "多云转晴", "sun behind small cloud"),
			entry("⛅", "多云", "partly sunny"),
			entry("☁️", "云朵", "cloud"),
			entry("🌧️", "下雨", "rain"),
			entry("⛈️", "雷阵雨", "thunderstorm"),
			entry("🌩️", "闪电", "lightning"),
			entry("❄️", "雪花", "snowflake winter 冬天"),
			entry("☃️", "雪人", "snowman"),
			entry("🌈", "彩虹", "rainbow"),
			entry("🌊", "海浪", "ocean wave"),
			entry("⛰️", "高山", "mountain"),
			entry("🌅", "日出", "sunrise"),
			entry("🌇", "日落", "sunset 夕阳"),
			entry("🌃", "夜景", "night stars"),
			entry("🌙", "弯月", "crescent moon"),
			entry("🌕", "满月", "full moon"),
			entry("⭐", "星星", "star"),
			entry("🌟", "闪亮星星", "glowing star"),
			entry("🌠", "流星", "shooting star"),
		],
	},
	{
		id: "food",
		label: "美食",
		icon: "🍜",
		items: [
			entry("☕", "咖啡", "coffee"),
			entry("🍵", "抹茶热茶", "tea matcha"),
			entry("🧋", "奶茶", "bubble tea boba"),
			entry("🧃", "果汁", "juice box"),
			entry("🥤", "冷饮", "cup straw"),
			entry("🍺", "啤酒", "beer"),
			entry("🍻", "干杯", "cheers beers"),
			entry("🥂", "香槟干杯", "clinking glasses"),
			entry("🍷", "红酒", "wine"),
			entry("🍸", "鸡尾酒", "cocktail"),
			entry("🍰", "草莓蛋糕", "shortcake cake 甜点"),
			entry("🎂", "生日蛋糕", "birthday cake"),
			entry("🧁", "纸杯蛋糕", "cupcake"),
			entry("🍮", "布丁", "custard pudding"),
			entry("🍩", "甜甜圈", "donut"),
			entry("🍪", "曲奇", "cookie"),
			entry("🍫", "巧克力", "chocolate"),
			entry("🍦", "冰淇淋", "ice cream"),
			entry("🍧", "刨冰", "shaved ice"),
			entry("🍡", "三色团子", "dango 日式"),
			entry("🍜", "拉面", "ramen noodle"),
			entry("🍣", "寿司", "sushi"),
			entry("🍱", "便当", "bento"),
			entry("🍛", "咖喱饭", "curry rice"),
			entry("🍚", "米饭", "rice"),
			entry("🍙", "饭团", "onigiri"),
			entry("🥟", "饺子", "dumpling"),
			entry("🍲", "火锅", "hotpot stew"),
			entry("🍢", "关东煮", "oden"),
			entry("🍔", "汉堡", "burger"),
			entry("🍟", "薯条", "fries"),
			entry("🍕", "披萨", "pizza"),
			entry("🌭", "热狗", "hotdog"),
			entry("🥪", "三明治", "sandwich"),
			entry("🌮", "塔可", "taco"),
			entry("🥩", "牛排", "steak meat"),
			entry("🍗", "炸鸡腿", "poultry leg"),
			entry("🍤", "天妇罗炸虾", "fried shrimp"),
			entry("🍓", "草莓", "strawberry"),
			entry("🍑", "桃子", "peach"),
			entry("🍒", "樱桃", "cherries"),
			entry("🍉", "西瓜", "watermelon 吃瓜"),
			entry("🍊", "橘子", "tangerine"),
			entry("🍋", "柠檬", "lemon 酸了"),
			entry("🍇", "葡萄", "grapes"),
			entry("🥭", "芒果", "mango"),
			entry("🍎", "苹果", "apple"),
			entry("🥑", "牛油果", "avocado"),
		],
	},
	{
		id: "life",
		label: "生活",
		icon: "📷",
		items: [
			entry("🏠", "家", "house home"),
			entry("🛋️", "沙发", "couch 宅家"),
			entry("🛏️", "床", "bed 躺平"),
			entry("💻", "笔记本电脑", "laptop code 写代码"),
			entry("🖥️", "台式机", "desktop computer"),
			entry("⌨️", "键盘", "keyboard"),
			entry("📱", "手机", "phone mobile"),
			entry("📷", "相机", "camera 摄影"),
			entry("📸", "闪光拍照", "camera flash"),
			entry("🎥", "摄像机", "movie camera"),
			entry("🎧", "耳机", "headphones 听歌"),
			entry("💿", "CD光盘", "cd disc 专辑"),
			entry("📀", "黑胶DVD", "dvd vinyl"),
			entry("📚", "书籍", "books reading 阅读"),
			entry("📖", "翻开的书", "open book"),
			entry("📝", "笔记", "memo writing"),
			entry("✏️", "铅笔", "pencil"),
			entry("🖋️", "钢笔", "fountain pen"),
			entry("📅", "日历", "calendar"),
			entry("⏰", "闹钟", "alarm clock"),
			entry("⌛", "沙漏", "hourglass"),
			entry("💡", "灵感灯泡", "bulb idea"),
			entry("🔋", "电量", "battery"),
			entry("🕯️", "蜡烛", "candle"),
			entry("🛍️", "购物袋", "shopping bags"),
			entry("🎁", "礼物", "gift present"),
			entry("🎈", "气球", "balloon"),
			entry("🎀", "蝴蝶结", "ribbon"),
			entry("✈️", "飞机", "airplane travel 旅行"),
			entry("🚆", "高铁火车", "train"),
			entry("🚇", "地铁", "metro subway"),
			entry("🚗", "汽车", "car"),
			entry("🚲", "自行车", "bicycle"),
			entry("⛺", "露营", "tent camping"),
			entry("🏖️", "海滩", "beach"),
			entry("🗺️", "地图", "world map"),
			entry("🎫", "门票", "ticket 电影票"),
			entry("🎡", "摩天轮", "ferris wheel"),
			entry("🏯", "日式城堡", "japanese castle"),
			entry("🗼", "东京塔", "tokyo tower"),
		],
	},
	{
		id: "acg",
		label: "游戏/ACG",
		icon: "🎮",
		items: [
			entry("🎮", "游戏手柄", "video game controller"),
			entry("🕹️", "街机摇杆", "joystick"),
			entry("🎲", "骰子", "dice 跑团"),
			entry("🃏", "卡牌", "joker card"),
			entry("🀄", "麻将", "mahjong"),
			entry("🧩", "拼图", "puzzle"),
			entry("🎯", "靶心", "bullseye target"),
			entry("🏆", "奖杯", "trophy 成就"),
			entry("🥇", "金牌", "first place"),
			entry("🎖️", "勋章", "medal"),
			entry("⚔️", "双剑", "crossed swords 战斗"),
			entry("🛡️", "盾牌", "shield"),
			entry("🏹", "弓箭", "bow arrow"),
			entry("🪄", "魔法棒", "magic wand"),
			entry("🔮", "水晶球", "crystal ball 占卜"),
			entry("💎", "宝石", "gem diamond 原石"),
			entry("👑", "皇冠", "crown 王者"),
			entry("🎭", "戏剧面具", "performing arts"),
			entry("🎨", "调色盘", "palette art 画画"),
			entry("🎬", "场记板", "clapper movie 番剧"),
			entry("📺", "电视", "tv anime 追番"),
			entry("📽️", "放映机", "film projector"),
			entry("🎞️", "胶片", "film frames"),
			entry("🎤", "麦克风", "microphone 唱歌"),
			entry("🎵", "音符", "musical note"),
			entry("🎶", "旋律", "notes music"),
			entry("🎸", "吉他", "guitar 乐队"),
			entry("🎹", "钢琴", "piano"),
			entry("🎻", "小提琴", "violin"),
			entry("🥁", "架子鼓", "drum"),
			entry("✨", "闪耀", "sparkles"),
			entry("💫", "星光", "dizzy"),
			entry("⚡", "闪电", "zap energy"),
			entry("🔥", "燃起来", "fire"),
			entry("💥", "爆炸", "boom"),
			entry("🌌", "银河星空", "milky way"),
			entry("🚀", "火箭", "rocket"),
			entry("🛸", "飞碟", "ufo"),
		],
	},
	{
		id: "symbols",
		label: "符号",
		icon: "❤️",
		items: [
			entry("❤️", "红心", "red heart love"),
			entry("🩷", "粉心", "pink heart"),
			entry("🧡", "橙心", "orange heart"),
			entry("💛", "黄心", "yellow heart"),
			entry("💚", "绿心", "green heart"),
			entry("🩵", "浅蓝心", "light blue heart"),
			entry("💙", "蓝心", "blue heart"),
			entry("💜", "紫心", "purple heart"),
			entry("🖤", "黑心", "black heart"),
			entry("🤍", "白心", "white heart"),
			entry("💔", "心碎", "broken heart"),
			entry("❤️‍🔥", "燃烧的心", "heart on fire"),
			entry("💖", "闪亮爱心", "sparkling heart"),
			entry("💗", "跳动爱心", "growing heart"),
			entry("💓", "心动", "beating heart"),
			entry("💞", "双心", "revolving hearts"),
			entry("💕", "两颗心", "two hearts"),
			entry("💘", "一箭穿心", "cupid heart"),
			entry("💯", "满分", "100 hundred"),
			entry("💢", "怒筋", "anger symbol"),
			entry("💬", "对话气泡", "speech balloon"),
			entry("💭", "思考气泡", "thought balloon"),
			entry("💤", "睡眠zzz", "zzz sleep"),
			entry("🎵", "音符", "music"),
			entry("📌", "图钉", "pushpin 置顶"),
			entry("📍", "定位", "round pushpin 地点"),
			entry("🚩", "旗帜", "flag"),
			entry("✅", "完成勾选", "check mark ok"),
			entry("❌", "叉号", "cross mark no"),
			entry("⭕", "圆圈", "circle"),
			entry("❗", "感叹号", "exclamation"),
			entry("❓", "问号", "question"),
			entry("‼️", "双感叹号", "double exclamation"),
			entry("⁉️", "感叹问号", "exclamation question"),
			entry("⚠️", "警告", "warning"),
			entry("🔔", "铃铛通知", "bell"),
			entry("🔒", "锁", "lock private"),
			entry("🔓", "解锁", "unlock"),
			entry("🔗", "链接", "link"),
			entry("🏷️", "标签", "label tag"),
			entry("⬆️", "向上", "arrow up"),
			entry("⬇️", "向下", "arrow down"),
			entry("⬅️", "向左", "arrow left"),
			entry("➡️", "向右", "arrow right"),
			entry("🔄", "刷新循环", "repeat refresh"),
			entry("➕", "加号", "plus"),
			entry("➖", "减号", "minus"),
			entry("♾️", "无限", "infinity"),
		],
	},
];

export const ALL_WALINE_PACKS: readonly WalineEmojiPack[] = WALINE_EMOJI_PACKS;

export interface StickerTabSection {
	label: string;
	items: readonly WalineEmojiItem[];
}

export interface StickerTabGroup {
	id: string;
	name: string;
	iconUrl: string;
	sections: readonly StickerTabSection[];
}

const bmojiPack = WALINE_EMOJI_PACKS.find((p) => p.id === "bmoji")!;
const bilibiliPack = WALINE_EMOJI_PACKS.find((p) => p.id === "bilibili")!;
const weiboPack = WALINE_EMOJI_PACKS.find((p) => p.id === "weibo")!;

export const STICKER_TABS: readonly StickerTabGroup[] = [
	{
		id: "bili",
		name: "B站",
		iconUrl: bilibiliPack.iconUrl,
		sections: [
			{ label: "小黄脸", items: bmojiPack.items },
			{ label: "小电视", items: bilibiliPack.items },
		],
	},
	{
		id: "weibo",
		name: "微博",
		iconUrl: weiboPack.iconUrl,
		sections: [{ label: "", items: weiboPack.items }],
	},
];

const ALL_UNICODE_MAP = new Map<string, UnicodeEmojiEntry>();
for (const item of DEFAULT_FREQUENT_EMOJIS) {
	ALL_UNICODE_MAP.set(item.char, item);
}
for (const group of UNICODE_EMOJI_GROUPS) {
	for (const item of group.items) {
		if (!ALL_UNICODE_MAP.has(item.char)) {
			ALL_UNICODE_MAP.set(item.char, item);
		}
	}
}

export const ALL_UNICODE_EMOJIS: readonly UnicodeEmojiEntry[] = [
	...ALL_UNICODE_MAP.values(),
];

const RECENT_STORAGE_KEY = "dcelysion.admin.recent-emojis.v1";
const MAX_RECENT = 24;

export function loadRecentEmojis(): PickerSelection[] {
	if (typeof window === "undefined") return [];
	try {
		const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const result: PickerSelection[] = [];
		const seen = new Set<string>();
		for (const item of parsed) {
			if (typeof item !== "string" || !item || seen.has(item)) continue;
			seen.add(item);
			const waline = resolveWalineEmoji(item);
			if (waline) {
				result.push({ kind: "waline", value: waline.code, emoji: waline });
			} else {
				const found = ALL_UNICODE_MAP.get(item);
				result.push({
					kind: "unicode",
					value: item,
					label: found?.label ?? item,
				});
			}
			if (result.length >= MAX_RECENT) break;
		}
		return result;
	} catch {
		return [];
	}
}

export function recordRecentEmoji(value: string): PickerSelection[] {
	const current = loadRecentEmojis().map((item) => item.value);
	const nextValues = [value, ...current.filter((item) => item !== value)].slice(
		0,
		MAX_RECENT,
	);
	if (typeof window !== "undefined") {
		try {
			window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(nextValues));
		} catch {
			// Ignore storage quota / privacy mode failures
		}
	}
	return loadRecentEmojis();
}

export function searchStudioEmojis(rawQuery: string): {
	unicode: UnicodeEmojiEntry[];
	waline: WalineEmojiItem[];
} {
	const tokens = rawQuery
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean);
	if (!tokens.length) return { unicode: [], waline: [] };

	const matchesAll = (haystack: string) =>
		tokens.every((token) => haystack.includes(token));

	const unicode = ALL_UNICODE_EMOJIS.filter((item) =>
		matchesAll(item.keywords),
	);
	const waline: WalineEmojiItem[] = [];
	for (const pack of ALL_WALINE_PACKS) {
		for (const item of pack.items) {
			if (matchesAll(item.keywords)) waline.push(item);
		}
	}
	return { unicode, waline };
}
