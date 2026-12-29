import { parseArgs } from "node:util";
import {
	externalAccount,
	externalSources,
	isExternalSource,
} from "../src/config/externalSources";
import { desk } from "../src/config/manifest-adapters";
import { resolvePageFlags } from "../src/config/pageRegistry";
import { syncExternalSource } from "./external/sync";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { out: { type: "string" } },
});
const flags = resolvePageFlags(process.env, desk.pages);
const sources = positionals.length ? positionals : Object.keys(externalSources);
for (const source of sources) {
	if (!isExternalSource(source))
		throw new Error(`Unknown external source: ${source}`);
}
for (const source of new Set(sources.filter(isExternalSource))) {
	if (!positionals.length && !flags[source]) continue;
	if (!positionals.length && !externalAccount(source)) {
		console.log(`Skipping unconfigured source: ${source}`);
		continue;
	}
	try {
		console.log(await syncExternalSource(source, { rootDir: values.out }));
	} catch (cause) {
		console.error(`${source}: ${(cause as Error).message}`);
		process.exitCode = 1;
	}
}
