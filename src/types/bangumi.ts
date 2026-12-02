export type UserSubjectCollectionResponse = {
	data: UserSubjectCollection[];
	total: number;
	limit: number;
	offset: number;
};

export type UserSubjectCollection = {
	subject_id: number; // 条目 ID
	type: CollectionType; // 收藏类型
	comment?: string | null; // 评价
	tags: string[]; // 标签
	subject: SlimSubject; // 条目信息
};

// 1: 想看，2: 看过，3: 在看，4: 搁置，5: 抛弃
export type CollectionType = 1 | 2 | 3 | 4 | 5;

export type SlimSubject = {
	id: number; // ID
	type: SubjectType; // 类型
	name: string; // 名称
	name_cn: string; // 中文名
	date?: string | null; // 日期 YYYY-MM-DD
	images: SubjectImages; // 图片
	score: number; // 评分
	tags: SubjectTag[]; // 标签
	nsfw?: boolean; // Bangumi API subject 自带的 NSFW 标记
};

// 1: 书籍，2: 动画，3: 音乐，4: 游戏，6: 三次元
export type SubjectType = 1 | 2 | 3 | 4 | 6;

export type SubjectTag = {
	name: string;
};

export type SubjectImages = {
	large?: string;
	common?: string;
	medium?: string;
	small?: string;
};
