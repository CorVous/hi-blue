import type { GameState } from "../../game/types";
import { deobfuscate, obfuscate } from "../../persistence/sealed-blob-codec.js";
import {
	type SerializedSessionFiles,
	serializeSession,
} from "../../persistence/session-codec.js";
import { ARCHIVE_PREFIX } from "../../persistence/session-storage.js";
import type { LocalStorageStub } from "./local-storage";

export function withSealedSchemaVersion(
	engineBlob: string,
	schemaVersion: unknown,
): string {
	const sealed = JSON.parse(deobfuscate(engineBlob));
	return obfuscate(JSON.stringify({ ...sealed, schemaVersion }));
}

export function storeSessionFiles(
	stub: LocalStorageStub,
	directory: string,
	files: SerializedSessionFiles,
): void {
	stub._store[`${directory}meta.json`] = files.meta;
	for (const [aiId, daemonJson] of Object.entries(files.daemons)) {
		stub._store[`${directory}${aiId}.txt`] = daemonJson;
	}
	if (files.engine !== null) {
		stub._store[`${directory}engine.dat`] = files.engine;
	}
}

export function storeArchivedSession(
	stub: LocalStorageStub,
	id: string,
	state: GameState,
	epoch = 1,
): void {
	const savedAt = "2024-01-01T00:00:00.000Z";
	const files = serializeSession(state, savedAt, savedAt, epoch);
	const meta = {
		...JSON.parse(files.meta),
		readonly: true,
		lastPlayedAt: savedAt,
	};
	storeSessionFiles(stub, `${ARCHIVE_PREFIX}${id}/`, {
		...files,
		meta: JSON.stringify(meta, null, 2),
	});
}
