import {
	isAlias,
	isMap,
	isNode,
	isScalar,
	isSeq,
	parseDocument,
	type Scalar,
	visit,
	type YAMLMap,
	type YAMLSeq,
} from "yaml";
import {
	postAiUsages,
	postColophonTypes,
	postContentKinds,
	postWritingStatuses,
} from "../../src/utils/post-creation-meta.js";
import { type DraftKind, isConfiguration } from "./configuration.js";

export type Metadata = {
	values: Record<string, unknown>;
	editable: string[];
	errors: string[];
};
export const fields = {
	posts: [
		"title",
		"published",
		"category",
		"tags",
		"image",
		"description",
		"draft",
	],
	dynamic: ["published", "location", "pinned", "draft", "topics", "refs"],
};
export const articleCreationOptions = {
	"colophon.type": postColophonTypes,
	contentKind: postContentKinds,
	writingStatus: postWritingStatuses,
	aiUsage: postAiUsages,
} as const;
export type ArticleCreationEnumField = keyof typeof articleCreationOptions;

const optionalArticleFields = [
	"sourceDynamics",
	...Object.keys(articleCreationOptions),
	"spoiler",
	"outdated",
	"outdatedThreshold",
];
const booleanFields = new Set(["draft", "pinned", "spoiler", "outdated"]);
const colophonTextFields = [
	"label",
	"location",
	"note",
	"stamp",
	"stampImage",
	"stampImageDark",
	"secondaryStampImage",
	"secondaryStampImageDark",
];

function isCreationEnumField(field: string): field is ArticleCreationEnumField {
	return Object.hasOwn(articleCreationOptions, field);
}

function validEnum(options: readonly string[], value: unknown): boolean {
	return typeof value === "string" && options.includes(value);
}

function validThreshold(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function findPair<K, V>(map: YAMLMap<K, V>, key: string) {
	return map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
}

function lineStart(yaml: string, offset: number): number {
	return yaml.lastIndexOf("\n", offset - 1) + 1;
}

function lineEnd(yaml: string, offset: number): number {
	const newline = yaml.indexOf("\n", offset);
	return newline === -1 ? yaml.length : newline + 1;
}

function lineKey(
	key: unknown,
	yaml: string,
): key is { range: [number, number, number] } {
	if (
		!isScalar(key) ||
		typeof key.value !== "string" ||
		!key.range ||
		key.tag ||
		key.anchor ||
		key.value === "<<" ||
		!/^ *$/u.test(yaml.slice(lineStart(yaml, key.range[0]), key.range[0]))
	)
		return false;
	return (
		/^:/u.test(yaml.slice(key.range[1])) &&
		!yaml.slice(key.range[0], key.range[1]).includes("\n")
	);
}

function editableColophon(map: YAMLMap, yaml: string): boolean {
	const parent = findPair(map, "colophon");
	if (!parent) return true;
	const childMap = parent.value;
	if (
		!isMap(childMap) ||
		childMap.flow ||
		childMap.tag ||
		!lineKey(parent.key, yaml)
	)
		return false;
	if (
		!/^:[ \t]*(?:#[^\r\n]*)?\r?\n$/u.test(
			yaml.slice(parent.key.range[1], lineEnd(yaml, parent.key.range[1])),
		)
	)
		return false;
	return childMap.items.every(({ key, value }) => {
		if (
			!lineKey(key, yaml) ||
			!isScalar(value) ||
			!value.range ||
			!simple(value)
		)
			return false;
		return (
			/^:[ \t]*$/u.test(yaml.slice(key.range[1], value.range[0])) &&
			!yaml.slice(value.range[0], value.range[1]).includes("\n")
		);
	});
}
function validPublished(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}(?:[ Tt]\d{1,2}:\d{2}:\d{2}(?:\.\d+)?(?:[ \t]*(?:Z|[+-]\d{1,2}(?::?\d{2})?))?)?$/u.test(
			value,
		)
	)
		return false;
	const date = new Date(value);
	const calendar = new Date(`${value.slice(0, 10)}T00:00:00Z`);
	return (
		Number.isFinite(date.getTime()) &&
		Number.isFinite(calendar.getTime()) &&
		calendar.toISOString().slice(0, 10) === value.slice(0, 10)
	);
}
export function frontmatter(source: string) {
	const opening = /^(?:\uFEFF)?---[ \t]*\r?\n/u.exec(source);
	if (!opening) return null;
	const rest = source.slice(opening[0].length);
	const closing = /^---[ \t]*(?:\r?\n|$)/mu.exec(rest);
	if (!closing) return null;
	return {
		start: opening[0].length,
		end: opening[0].length + closing.index,
		yaml: rest.slice(0, closing.index),
		bodyStart: opening[0].length + closing.index + closing[0].length,
	};
}
function parse(source: string) {
	const fm = frontmatter(source);
	if (!fm) throw new Error("缺少完整 frontmatter 分隔符；请在源码中修复");
	const doc = parseDocument(fm.yaml, {
		keepSourceTokens: true,
		prettyErrors: false,
		logLevel: "silent",
		uniqueKeys: true,
	});
	if (
		doc.errors.length ||
		doc.warnings.length ||
		!isMap(doc.contents) ||
		doc.contents.flow
	)
		throw new Error("YAML 无法可靠解析为普通映射；表单已禁用，源码仍可保存");
	let references = false;
	visit(doc, (_key, node) => {
		if (
			isAlias(node) ||
			(node && typeof node === "object" && "anchor" in node && node.anchor)
		)
			references = true;
	});
	if (
		references ||
		doc.contents.items.some(
			(item) =>
				!isScalar(item.key) ||
				typeof item.key.value !== "string" ||
				item.key.value === "<<",
		)
	)
		throw new Error("YAML 引用或复杂键仅支持源码编辑");
	return { fm, map: doc.contents };
}
// Do not copy passwords into metadata or list responses.
export function needsPrivateMedia(source: string): boolean {
	const { map } = parse(source);
	const encrypted: unknown = map.get("encrypted", true);
	const password: unknown = map.get("password", true);
	return (
		(map.has("encrypted") &&
			(!isScalar(encrypted) || encrypted.value !== false)) ||
		(map.has("password") && (!isScalar(password) || password.value !== ""))
	);
}
function simple(node: unknown): boolean {
	if (isScalar(node))
		return (
			!node.anchor &&
			!node.tag &&
			!!node.range &&
			node.range[1] > node.range[0] &&
			node.type !== "BLOCK_LITERAL" &&
			node.type !== "BLOCK_FOLDED"
		);
	return (
		isSeq(node) &&
		node.flow === true &&
		!node.anchor &&
		!node.tag &&
		!node.comment &&
		node.items.every((item) => isScalar(item) && !item.comment && simple(item))
	);
}

const optionalStringArrays = new Set(["sourceDynamics", "topics", "refs"]);

function editableStringArray(
	node: unknown,
	key: unknown,
	yaml: string,
): node is YAMLSeq<Scalar<string> & { range: [number, number, number] }> {
	if (
		!lineKey(key, yaml) ||
		!isSeq(node) ||
		!node.range ||
		node.anchor ||
		node.tag
	)
		return false;
	if (
		!node.items.every(
			(item): item is Scalar<string> & { range: [number, number, number] } =>
				isScalar(item) &&
				typeof item.value === "string" &&
				!!item.range &&
				simple(item) &&
				!/[\r\n]/u.test(yaml.slice(item.range[0], item.range[1])) &&
				!/[\r\n]/u.test(item.value),
		)
	)
		return false;
	if (node.flow) {
		return (
			/^:[ \t]*$/u.test(yaml.slice(key.range[1], node.range[0])) &&
			!yaml.slice(node.range[0], node.range[1]).includes("\n")
		);
	}
	return (
		/^:[ \t]*(?:#[^\r\n]*)?\r?\n$/u.test(
			yaml.slice(key.range[1], lineEnd(yaml, key.range[1])),
		) &&
		node.items.every((item) => {
			const start = item.range[0];
			return /^ *- +$/u.test(yaml.slice(lineStart(yaml, start), start));
		})
	);
}
export function inspect(source: string, kind: DraftKind): Metadata {
	if (isConfiguration(kind)) return { values: {}, editable: [], errors: [] };
	try {
		const { fm, map } = parse(source);
		const values: Record<string, unknown> = {};
		const editable: string[] = [];
		const editableFields =
			kind === "posts"
				? [...fields.posts, ...optionalArticleFields]
				: fields.dynamic;
		const colophon = map.get("colophon", true);
		for (const field of editableFields) {
			if (field === "colophon.type") {
				const type = isMap(colophon) ? colophon.get("type", true) : undefined;
				if (isScalar(type)) values[field] = type.value;
				if (editableColophon(map, fm.yaml)) editable.push(field);
				continue;
			}
			const pair = findPair(map, field);
			const node = pair?.value;
			if (!pair) {
				editable.push(field);
				continue;
			}
			if (isScalar(node)) values[field] = node.value;
			else if (isSeq(node) && node.items.every(isScalar))
				values[field] = node.items.map((item) =>
					isScalar(item) ? item.value : null,
				);
			if (optionalStringArrays.has(field)) {
				if (editableStringArray(node, pair.key, fm.yaml)) editable.push(field);
				continue;
			}
			const range = isNode(node) ? node.range : null;
			if (
				simple(node) &&
				range &&
				(!optionalArticleFields.includes(field) ||
					(lineKey(pair.key, fm.yaml) &&
						/^:[ \t]*$/u.test(fm.yaml.slice(pair.key.range[1], range[0])))) &&
				!(
					typeof values[field] === "string" &&
					/[\r\n]/u.test(values[field] as string)
				) &&
				!(
					Array.isArray(values[field]) &&
					(values[field] as unknown[]).some(
						(value) => typeof value === "string" && /[\r\n]/u.test(value),
					)
				) &&
				!fm.yaml.slice(range[0], range[1]).includes("\n")
			)
				editable.push(field);
		}
		const errors: string[] = [];
		if (kind === "posts" && typeof values.title !== "string")
			errors.push("title 需要文字");
		for (const name of kind === "posts"
			? ["published", "updated"]
			: ["published"]) {
			const date = map.get(name, true);
			if (name === "updated" && date === undefined) continue;
			if (
				!isScalar(date) ||
				date.type !== "PLAIN" ||
				!validPublished(date.value)
			)
				errors.push(`${name} 需要无引号的有效日期，时间须含秒`);
		}
		for (const name of ["draft", "pinned"]) {
			const value = map.get(name);
			if (value !== undefined && typeof value !== "boolean")
				errors.push(`${name} 需要布尔值`);
		}
		for (const name of kind === "posts"
			? [
					"title",
					"image",
					"description",
					"lang",
					"author",
					"sourceLink",
					"licenseName",
					"licenseUrl",
					"password",
					"passwordHint",
					"series",
					"prevTitle",
					"prevSlug",
					"nextTitle",
					"nextSlug",
				]
			: ["location"]) {
			const value = map.get(name);
			if (value !== undefined && typeof value !== "string")
				errors.push(`${name} 需要文字`);
		}
		if (kind === "dynamic") {
			for (const name of ["topics", "refs"]) {
				const list = map.get(name, true);
				if (
					map.has(name) &&
					(!isSeq(list) ||
						!list.items.every(
							(item) =>
								isScalar(item) &&
								typeof item.value === "string" &&
								!/[\r\n]/u.test(item.value),
						))
				)
					errors.push(`${name} 需要无换行的文字数组`);
			}
		}
		if (kind === "posts") {
			const category = map.get("category");
			if (category != null && typeof category !== "string")
				errors.push("category 需要文字或 null");
			for (const name of ["tags", "related", "sourceDynamics"]) {
				const list = map.get(name, true);
				if (
					map.has(name) &&
					(!isSeq(list) ||
						!list.items.every(
							(item) => isScalar(item) && typeof item.value === "string",
						))
				)
					errors.push(`${name} 需要文字数组`);
			}
			for (const name of [
				"comment",
				"typography",
				"spoiler",
				"outdated",
				"recommend",
			])
				if (map.has(name) && typeof map.get(name) !== "boolean")
					errors.push(`${name} 需要布尔值`);
			if (
				map.has("outdatedThreshold") &&
				!validThreshold(map.get("outdatedThreshold"))
			)
				errors.push("outdatedThreshold 需要非负整数");
			if (isMap(colophon)) {
				if (colophon.has("show") && typeof colophon.get("show") !== "boolean")
					errors.push("colophon.show 需要布尔值");
				if (
					colophon.has("stampPair") &&
					typeof colophon.get("stampPair") !== "boolean"
				)
					errors.push("colophon.stampPair 需要布尔值");
				for (const name of colophonTextFields) {
					if (colophon.has(name) && typeof colophon.get(name) !== "string")
						errors.push(`colophon.${name} 需要文字`);
				}
			} else if (
				map.has("colophon") &&
				(!isScalar(colophon) || typeof colophon.value !== "boolean")
			) {
				errors.push("colophon 需要布尔值或映射");
			}
			for (const field of Object.keys(articleCreationOptions)) {
				if (!isCreationEnumField(field)) continue;
				const owner = field === "colophon.type" ? colophon : map;
				const key = field === "colophon.type" ? "type" : field;
				if (
					isMap(owner) &&
					owner.has(key) &&
					!validEnum(articleCreationOptions[field], owner.get(key))
				)
					errors.push(`${field} 需要有效选项`);
			}
			if (
				map.get("seriesOrder") !== undefined &&
				typeof map.get("seriesOrder") !== "number"
			)
				errors.push("seriesOrder 需要数字");
		}
		return { values, editable, errors };
	} catch (cause) {
		return {
			values: {},
			editable: [],
			errors: [cause instanceof Error ? cause.message : "YAML 无效"],
		};
	}
}
export function patchField(
	source: string,
	kind: DraftKind,
	field: string,
	value: unknown,
): string {
	if (isConfiguration(kind)) throw new Error("配置需要结构化表单");
	const info = inspect(source, kind);
	if (!info.editable.includes(field)) throw new Error("该字段仅支持源码编辑");
	const clear =
		(optionalArticleFields.includes(field) ||
			optionalStringArrays.has(field)) &&
		(value === undefined ||
			(optionalStringArrays.has(field)
				? Array.isArray(value) && value.length === 0
				: value === ""));
	if (!clear && !validFieldValue(field, value))
		throw new Error("字段值类型无效");
	const nextValue = clear ? undefined : value;
	if (JSON.stringify(info.values[field]) === JSON.stringify(nextValue))
		return source;
	const { fm, map } = parse(source);
	const newline = source.slice(0, fm.start).endsWith("\r\n") ? "\r\n" : "\n";
	const replace = (start: number, end: number, text: string) =>
		source.slice(0, fm.start + start) + text + source.slice(fm.start + end);
	const nested = field === "colophon.type";
	const parent = nested ? findPair(map, "colophon") : undefined;
	const childMap = parent?.value;
	const pair = nested
		? isMap(childMap)
			? findPair(childMap, "type")
			: undefined
		: findPair(map, field);
	const serialized =
		field === "published" && validPublished(nextValue)
			? nextValue
			: JSON.stringify(nextValue);
	if (!pair) {
		if (serialized === undefined) return source;
		if (!nested)
			return replace(
				fm.yaml.length,
				fm.yaml.length,
				`${field}: ${serialized}${newline}`,
			);
		if (!parent)
			return replace(
				fm.yaml.length,
				fm.yaml.length,
				`colophon:${newline}  type: ${serialized}${newline}`,
			);
		const firstKey = isMap(childMap) ? childMap.items[0]?.key : undefined;
		if (!lineKey(firstKey, fm.yaml) || !lineKey(parent.key, fm.yaml))
			throw new Error("该字段仅支持源码编辑");
		const indent = fm.yaml.slice(
			lineStart(fm.yaml, firstKey.range[0]),
			firstKey.range[0],
		);
		const insertAt = lineEnd(fm.yaml, parent.key.range[1]);
		return replace(
			insertAt,
			insertAt,
			`${indent}type: ${serialized}${newline}`,
		);
	}
	const node = pair.value;
	const range = isNode(node) ? node.range : null;
	if (!range) throw new Error("该字段仅支持源码编辑");
	if (
		optionalStringArrays.has(field) &&
		editableStringArray(node, pair.key, fm.yaml) &&
		!node.flow &&
		lineKey(pair.key, fm.yaml)
	) {
		const keyEnd = pair.key.range[1];
		let cursor = lineEnd(fm.yaml, keyEnd);
		const keySuffix = fm.yaml.slice(keyEnd + 1, cursor);
		const comments: string[] = [];
		for (const item of node.items) {
			const [valueStart, valueEnd] = item.range;
			const itemStart = lineStart(fm.yaml, valueStart);
			const itemEnd = lineEnd(fm.yaml, valueEnd);
			comments.push(fm.yaml.slice(cursor, itemStart));
			const comment = fm.yaml.slice(valueEnd, itemEnd).trimStart();
			if (comment.startsWith("#")) {
				const indent =
					/^ */u.exec(fm.yaml.slice(itemStart, valueStart))?.[0] ?? "";
				comments.push(indent + comment);
			}
			cursor = itemEnd;
		}
		if (serialized !== undefined)
			return replace(
				keyEnd,
				cursor,
				`: ${serialized}${keySuffix}${comments.join("")}`,
			);
		const keyStart = lineStart(fm.yaml, pair.key.range[0]);
		const keyComment = keySuffix.trimStart();
		if (keyComment.startsWith("#"))
			comments.unshift(fm.yaml.slice(keyStart, pair.key.range[0]) + keyComment);
		return replace(keyStart, cursor, comments.join(""));
	}
	if (serialized !== undefined) return replace(range[0], range[1], serialized);
	if (!lineKey(pair.key, fm.yaml)) throw new Error("该字段仅支持源码编辑");
	const start = lineStart(fm.yaml, pair.key.range[0]);
	const end = lineEnd(fm.yaml, range[1]);
	const indent = fm.yaml.slice(start, pair.key.range[0]);
	const comment = fm.yaml.slice(range[1], end).trimStart();
	const retainedComment = comment.startsWith("#") ? indent + comment : "";
	const deleted = replace(start, end, retainedComment);
	if (
		!parent ||
		!isMap(childMap) ||
		childMap.items.length !== 1 ||
		!lineKey(parent.key, fm.yaml)
	)
		return deleted;
	const parentStart = lineStart(fm.yaml, parent.key.range[0]);
	const parentEnd = lineEnd(fm.yaml, parent.key.range[1]);
	const nextKey = map.items[map.items.indexOf(parent) + 1]?.key;
	const nextStart =
		isScalar(nextKey) && nextKey.range
			? lineStart(fm.yaml, nextKey.range[0])
			: fm.yaml.length;
	const hasComments =
		retainedComment !== "" ||
		fm.yaml.slice(parent.key.range[1], parentEnd).includes("#") ||
		/^ +#/mu.test(fm.yaml.slice(parentEnd, nextStart));
	if (!hasComments)
		return replace(parentStart, end, fm.yaml.slice(parentEnd, start));
	const insertAt = fm.start + parent.key.range[1] + 1;
	// Keep the parent valid YAML when all that remains under it is comments.
	return `${deleted.slice(0, insertAt)} {}${deleted.slice(insertAt)}`;
}

function validFieldValue(field: string, value: unknown): boolean {
	if (isCreationEnumField(field))
		return validEnum(articleCreationOptions[field], value);
	if (booleanFields.has(field)) return typeof value === "boolean";
	if (field === "outdatedThreshold") return validThreshold(value);
	if (field === "tags" || optionalStringArrays.has(field))
		return (
			Array.isArray(value) &&
			value.every(
				(item) =>
					typeof item === "string" &&
					(!optionalStringArrays.has(field) || !/[\r\n]/u.test(item)),
			)
		);
	return typeof value === "string";
}
export type ImageReference = {
	start: number;
	end: number;
	raw: string;
	url: string;
};
export function images(source: string): {
	items: ImageReference[];
	sortable: boolean;
} {
	const start = frontmatter(source)?.bodyStart ?? 0;
	const body = source.slice(start);
	// Only whole-line, simple inline images outside fenced/code/MDX syntax are sortable.
	if (/`|~~~|^ {4}|^\t|<|^import\s|^export\s|!\[[^\n]*\]\[/mu.test(body))
		return { items: [], sortable: false };
	const items: ImageReference[] = [];
	const pattern =
		/^!\[[^\]\r\n]*\]\(([^\s()]+)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\)[ \t]*\r?$/gmu;
	for (const match of body.matchAll(pattern)) {
		const raw = match[0].replace(/\r$/u, "");
		items.push({
			start: start + match.index,
			end: start + match.index + raw.length,
			raw,
			url: match[1],
		});
	}
	const count = (body.match(/!\[/gu) || []).length;
	return { items, sortable: items.length === count };
}
export function moveImage(source: string, from: number, to: number): string {
	const info = images(source);
	if (!info.sortable || !info.items[from] || !info.items[to])
		throw new Error("复杂图片语法请在源码中排序");
	const refs = info.items.map((item) => item.raw);
	const [moved] = refs.splice(from, 1);
	refs.splice(to, 0, moved);
	let result = source;
	for (let i = info.items.length - 1; i >= 0; i--)
		result =
			result.slice(0, info.items[i].start) +
			refs[i] +
			result.slice(info.items[i].end);
	return result;
}
export function insertImage(
	source: string,
	url: string,
	alt: string,
	at: number,
): string {
	if (
		!/^(?:https?:\/\/|\.?\.?\/|\/)[^\s()<>"']+$/u.test(url) ||
		/[[\]\r\n]/u.test(alt)
	)
		throw new Error("图片地址或说明格式无效");
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	return `${source.slice(0, at)}${eol}![${alt}](${url})${eol}${source.slice(at)}`;
}
