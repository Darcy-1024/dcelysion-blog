import { type PageFlags, resolvePageFlags } from "../config/pageRegistry";

export function resolvePageToggles(overrides?: Partial<PageFlags>): PageFlags {
	return resolvePageFlags(import.meta.env ?? process.env, overrides);
}
