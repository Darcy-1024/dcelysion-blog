import type { ExternalSnapshotSummary } from "../../scripts/external/sync";
import type { ExternalSource } from "../../src/config/externalSources";

export type ExternalSyncStatus = {
	syncEnabled: boolean;
	sources: {
		source: ExternalSource;
		snapshot: ExternalSnapshotSummary | null;
		unreadable: boolean;
		running: boolean;
	}[];
};
