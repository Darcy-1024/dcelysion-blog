export const postColophonTypes = [
	"original",
	"repost",
	"translation",
	"collab",
	"notes",
] as const;
export const postAiUsages = [
	"none",
	"proofreading",
	"assisted",
	"substantial",
] as const;
export const postContentKinds = [
	"essay",
	"review",
	"tutorial",
	"record",
] as const;
export const postWritingStatuses = ["ongoing", "completed"] as const;

export type PostColophonType = (typeof postColophonTypes)[number];
export type PostAiUsage = (typeof postAiUsages)[number];
export type PostContentKind = (typeof postContentKinds)[number];
export type PostWritingStatus = (typeof postWritingStatuses)[number];

export type PostColophonConfig = {
	show?: boolean;
	type?: PostColophonType;
	label?: string;
	location?: string;
	note?: string;
	stamp?: string;
	stampImage?: string;
	stampImageDark?: string;
};

type Colophon = boolean | PostColophonConfig | undefined;

export function getExplicitCreationType(
	colophon: Colophon,
): PostColophonType | undefined {
	return typeof colophon === "object" ? colophon?.type : undefined;
}

export function resolveOutdatedNotice({
	outdated,
	outdatedThreshold,
	globalDays,
	enabled,
}: {
	outdated?: boolean;
	outdatedThreshold?: number;
	globalDays: number;
	enabled: boolean;
}): { show: boolean; threshold: number } {
	if (enabled) {
		if (outdated === true) return { show: true, threshold: 0 };
		if (typeof outdatedThreshold === "number")
			return { show: true, threshold: outdatedThreshold };
		if (outdated !== false && globalDays > 0)
			return { show: true, threshold: globalDays };
	}
	return { show: false, threshold: 0 };
}

export function isSafeSealImageUrl(value?: string): value is string {
	if (!value || /[\s\\\p{Cc}]/u.test(value)) return false;
	if (value.startsWith("/")) return !value.startsWith("//");
	if (!/^https:\/\/[^/]/iu.test(value)) return false;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && !url.username && !url.password;
	} catch {
		return false;
	}
}

export function resolveColophonDisplay({
	colophon,
	siteColophon,
	typeLabels,
	typeStamps,
}: {
	colophon: Colophon;
	siteColophon?: {
		enable?: boolean;
		defaultStamp?: string;
		defaultStampImage?: string;
		defaultStampImageDark?: string;
	};
	typeLabels: Record<PostColophonType, string>;
	typeStamps: Record<PostColophonType, string>;
}): {
	show: boolean;
	creationType?: PostColophonType;
	typeLabel?: string;
	stampText: string;
	stampImage?: string;
	stampImageDark?: string;
} {
	const config = typeof colophon === "object" ? colophon : undefined;
	const creationType = getExplicitCreationType(colophon);
	const customStampImage = [config?.stampImage?.trim()].find(
		isSafeSealImageUrl,
	);
	const stampImage =
		customStampImage ??
		[siteColophon?.defaultStampImage?.trim()].find(isSafeSealImageUrl);
	const stampImageDark = customStampImage
		? [config?.stampImageDark?.trim()].find(isSafeSealImageUrl)
		: [
				config?.stampImageDark?.trim(),
				siteColophon?.defaultStampImageDark?.trim(),
			].find(isSafeSealImageUrl);
	return {
		show:
			siteColophon?.enable !== false &&
			colophon !== false &&
			config?.show !== false,
		creationType,
		typeLabel:
			config?.label?.trim() ||
			(creationType ? typeLabels[creationType] : undefined),
		stampText:
			config?.stamp?.trim() ||
			siteColophon?.defaultStamp?.trim() ||
			(creationType ? typeStamps[creationType] : "东方未晞"),
		stampImage,
		stampImageDark,
	};
}

export function shouldShowSpoilerNotice({
	encrypted,
	spoiler,
}: {
	encrypted: boolean;
	spoiler?: boolean;
}): boolean {
	return !encrypted && spoiler === true;
}

export const encryptedCreationMetadata = {
	summary: undefined,
	colophon: undefined,
	aiUsage: undefined,
	contentKind: undefined,
	spoiler: undefined,
	writingStatus: undefined,
	related: undefined,
};
