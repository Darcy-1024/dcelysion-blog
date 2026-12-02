import { type PageFlags, resolvePageFlags } from "../config/pageRegistry";

export function resolvePageToggles(): PageFlags {
	return resolvePageFlags(import.meta.env ?? process.env);
}
