const blocked = new Set(["__proto__", "constructor", "prototype"]);
type ConfigObject = Record<string, unknown>;

function plainObject(value: unknown): value is ConfigObject {
	if (value === null || typeof value !== "object") return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function merge(base: unknown, override: unknown): unknown {
	if (Array.isArray(override))
		return override.map((value) => merge(undefined, value));
	if (!plainObject(override)) return override;
	const previous = plainObject(base) ? base : {};
	const result: ConfigObject = {};
	for (const key of Object.keys(previous)) {
		if (!blocked.has(key)) result[key] = merge(undefined, previous[key]);
	}
	for (const key of Object.keys(override)) {
		if (!blocked.has(key))
			result[key] = merge(
				Object.hasOwn(previous, key) ? previous[key] : undefined,
				override[key],
			);
	}
	return result;
}

type Override<T> = T extends readonly unknown[]
	? T
	: T extends object
		? { [K in keyof T]?: Override<T[K]> }
		: T;

export function mergeConfig<T>(base: T, override: Override<NoInfer<T>>): T {
	return merge(base, override) as T;
}
