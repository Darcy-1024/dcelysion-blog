import { ApiFailure } from "./request";
import {
	type DraftWrite,
	prepareDraftWrite,
	sendDraftWrite,
} from "./studio-api";
import { resolveDisplayTime } from "./studio-state";
import type { StudioComposerDraft } from "./studio-types";

export interface PendingWrite {
	write: DraftWrite;
	changed: boolean;
}

// A retry must include the original timestamp, visibility, revision and autosave flag.
// New input is saved separately, based on the receipt for the first operation.
export class DraftSession {
	constructor(public pending?: PendingWrite) {}

	edited() {
		if (this.pending) this.pending.changed = true;
	}

	async save(
		draft: StudioComposerDraft,
		baseRev: number | null,
		autosave: boolean,
		checkpoint: () => Promise<void>,
		active: () => boolean,
		accepted: (id: string, rev: number) => void,
		changedSinceSnapshot: () => boolean = () => false,
	) {
		const original = this.pending;
		const replayEdited = original?.changed;
		const send = async (operation: PendingWrite) => {
			this.pending = operation;
			await checkpoint();
			if (!active()) return null;
			try {
				const saved = await sendDraftWrite(operation.write);
				if (!active()) return null;
				this.pending = undefined;
				accepted(saved.id, saved.currentRev);
				return saved;
			} catch (error) {
				if (active() && error instanceof ApiFailure) {
					this.pending = undefined;
					await checkpoint();
				}
				throw error;
			}
		};
		const replayed = original ? await send(original) : null;
		if (original && (!replayed || !replayEdited)) return replayed;
		return send({
			write: prepareDraftWrite(
				replayed ? { ...draft, editingId: replayed.id } : draft,
				resolveDisplayTime(draft),
				replayed?.currentRev ?? baseRev,
				autosave,
			),
			// Edits during preflight or replay were recorded on the old operation.
			// The checkpoint for this snapshot also needs to remember them.
			changed: changedSinceSnapshot(),
		});
	}
}
