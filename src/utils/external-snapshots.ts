import {
	type ExternalSnapshot,
	parseExternalSnapshot,
} from "../config/contracts/external-snapshot";
import {
	type ExternalSource,
	externalAccount,
} from "../config/externalSources";

const files = import.meta.glob<string>("/src/data/external/*.json", {
	query: "?raw",
	import: "default",
	eager: true,
});

export function readExternalSnapshot<S extends ExternalSource>(
	source: S,
): { status: "missing" } | { status: "ready"; snapshot: ExternalSnapshot<S> } {
	const path = "/src/data/external/" + source + ".json";
	if (!Object.hasOwn(files, path)) return { status: "missing" };
	const snapshot = parseExternalSnapshot(source, files[path], path);
	return snapshot.account === externalAccount(source)
		? { status: "ready", snapshot }
		: { status: "missing" };
}
