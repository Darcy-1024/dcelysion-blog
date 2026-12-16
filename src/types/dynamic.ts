export interface DynamicImagePreview {
	src: string;
	srcSet?: string;
	width: number;
	height: number;
}

export interface DynamicImage {
	alt: string;
	src: string;
	title?: string;
	preview?: DynamicImagePreview;
}

export interface DynamicAcgRelation {
	kind: "acg";
	source: "bangumi" | "vndb";
	id: string;
	title: string;
	originalTitle?: string;
	href: string;
	collectionHref?: string;
	cover?: string;
	statusText?: string;
	score?: string;
	badge?: string;
	nsfwBlur?: boolean;
}

export type DynamicRelation =
	| DynamicAcgRelation
	| {
			kind: "post";
			id: string;
			title: string;
			href: string;
			date?: string;
			summary?: string;
	  }
	| {
			kind: "gallery";
			id: string;
			title: string;
			href: string;
			cover?: string;
			photoCount?: number;
	  };

export interface DynamicEntry {
	id: string;
	published: number;
	html: string;
	images: DynamicImage[];
	searchText: string;
	topics?: string[];
	relations?: DynamicRelation[];
	/** Present only when a public local detail page was generated. */
	detailUrl?: string;
	pinned?: boolean;
	location?: string;
}
