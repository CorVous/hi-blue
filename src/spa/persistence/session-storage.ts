import { continueLogsInNewRoom } from "../game/engine.js";
import type { AiId, GameState } from "../game/types.js";
import { asRecord, numberOr, stringOr } from "../json-narrowing.js";
import {
	type DeserializeResult,
	deserializeSession,
	type MetaFile,
	serializeSession,
} from "./session-codec.js";

interface DaemonFileInfo {
	name: string;
	size: number;
}

interface LoadedSessionInfo {
	lastSavedAt: string;
	epoch: number;
	round: number;
	daemonFiles: DaemonFileInfo[];
	engineSize: number;
}

type ActiveSessionInfo =
	| ({ kind: "ok" } & LoadedSessionInfo)
	| { kind: "broken"; daemonFiles: DaemonFileInfo[] }
	| {
			kind: "version-mismatch";
			schemaVersion: number;
			lastSavedAt?: string;
			epoch?: number;
			daemonFiles: DaemonFileInfo[];
	  };

export type SessionInfo =
	| ActiveSessionInfo
	| ({ kind: "archived"; lastPlayedAt: string } & LoadedSessionInfo);

export const ACTIVE_KEY = "hi-blue:active-session";
export const SESSIONS_PREFIX = "hi-blue:sessions/";
export const ARCHIVE_PREFIX = "hi-blue:archive/";
export const LEGACY_KEY = "hi-blue-game-state";

export type SaveResult =
	| { ok: true; lastSavedAt: string }
	| {
			ok: false;
			reason: "unavailable" | "quota" | "unknown" | "stale";
			lastSavedAt?: string;
	  };

export type LoadResult =
	| { kind: "none" }
	| (DeserializeResult & { sessionId: string });

const SESSION_ID_HEX_DIGITS = 4;
const SESSION_ID_RANGE = 0x10000;

function randomSessionId(): string {
	const value = Math.floor(Math.random() * SESSION_ID_RANGE);
	const hexDigits = value
		.toString(16)
		.toUpperCase()
		.padStart(SESSION_ID_HEX_DIGITS, "0");
	return `0x${hexDigits}`;
}

function sessionIdsInUse(): Set<string> {
	return new Set([
		...listSessionIdsUnder(SESSIONS_PREFIX),
		...listSessionIdsUnder(ARCHIVE_PREFIX),
	]);
}

export function mintSessionId(): string {
	const inUse = sessionIdsInUse();
	let id = randomSessionId();
	for (
		let attempt = 1;
		inUse.has(id) && attempt < SESSION_ID_RANGE;
		attempt++
	) {
		id = randomSessionId();
	}
	return id;
}

function keysUnder(prefix: string): string[] {
	const keys: string[] = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (key?.startsWith(prefix)) keys.push(key);
	}
	return keys;
}

function removeKeysUnder(prefix: string): void {
	for (const key of keysUnder(prefix)) {
		localStorage.removeItem(key);
	}
}

function ignoringStorageErrors(storageAction: () => void): void {
	try {
		storageAction();
	} catch {}
}

function readStorageOr<T>(fallback: T, read: () => T): T {
	try {
		return read();
	} catch {
		return fallback;
	}
}

function listSessionIdsUnder(storagePrefix: string): string[] {
	return readStorageOr([], () => {
		const ids = new Set<string>();
		for (const key of keysUnder(storagePrefix)) {
			const rest = key.slice(storagePrefix.length);
			const slashIdx = rest.indexOf("/");
			if (slashIdx > 0) ids.add(rest.slice(0, slashIdx));
		}
		return Array.from(ids);
	});
}

export function getActiveSessionId(): string | null {
	return readStorageOr(null, () => localStorage.getItem(ACTIVE_KEY));
}

export interface ActiveSessionToken {
	readonly id: string | null;
	stillActive(): boolean;
}

export function captureActiveSession(
	id: string | null = getActiveSessionId(),
): ActiveSessionToken {
	return { id, stillActive: () => getActiveSessionId() === id };
}

export function setActiveSessionId(id: string): void {
	ignoringStorageErrors(() => localStorage.setItem(ACTIVE_KEY, id));
}

export function mintAndActivateNewSession(): string {
	const id = mintSessionId();
	setActiveSessionId(id);
	return id;
}

const DAEMON_FILE_SUFFIX = ".txt";

function sessionDir(prefix: string, sessionId: string): string {
	return `${prefix}${sessionId}/`;
}

function metaKey(prefix: string, sessionId: string): string {
	return `${sessionDir(prefix, sessionId)}meta.json`;
}

function daemonFileName(aiId: AiId): string {
	return `${aiId}${DAEMON_FILE_SUFFIX}`;
}

function daemonKey(prefix: string, sessionId: string, aiId: AiId): string {
	return `${sessionDir(prefix, sessionId)}${daemonFileName(aiId)}`;
}

function engineKey(prefix: string, sessionId: string): string {
	return `${sessionDir(prefix, sessionId)}engine.dat`;
}

function savingMarkerKey(prefix: string, sessionId: string): string {
	return `${sessionDir(prefix, sessionId)}saving`;
}

function saveWasInterrupted(prefix: string, sessionId: string): boolean {
	return localStorage.getItem(savingMarkerKey(prefix, sessionId)) !== null;
}

interface StoredMeta {
	createdAt: string | undefined;
	lastSavedAt: string | undefined;
	lastPlayedAt: string | undefined;
	epoch: number | undefined;
	preV6Phase: number | undefined;
}

function parseStoredMeta(metaJson: string): StoredMeta {
	const meta = asRecord(JSON.parse(metaJson));
	return {
		createdAt: stringOr(meta?.createdAt, undefined),
		lastSavedAt: stringOr(meta?.lastSavedAt, undefined),
		lastPlayedAt: stringOr(meta?.lastPlayedAt, undefined),
		epoch: numberOr(meta?.epoch, undefined),
		preV6Phase: numberOr(meta?.phase, undefined),
	};
}

function readStoredMeta(prefix: string, sessionId: string): StoredMeta | null {
	return readStorageOr(null, () => {
		const metaJson = localStorage.getItem(metaKey(prefix, sessionId));
		return metaJson === null ? null : parseStoredMeta(metaJson);
	});
}

interface StoredSessionFiles {
	meta: string | null;
	daemons: Record<AiId, string>;
	engine: string | null;
}

function* daemonFilesOf(
	prefix: string,
	sessionId: string,
): Generator<[AiId, string]> {
	const directory = sessionDir(prefix, sessionId);
	for (const key of keysUnder(directory)) {
		if (!key.endsWith(DAEMON_FILE_SUFFIX)) continue;
		const daemonJson = localStorage.getItem(key);
		if (daemonJson === null) continue;
		yield [key.slice(directory.length, -DAEMON_FILE_SUFFIX.length), daemonJson];
	}
}

function readSessionFiles(
	prefix: string,
	sessionId: string,
): StoredSessionFiles {
	return {
		meta: localStorage.getItem(metaKey(prefix, sessionId)),
		daemons: Object.fromEntries(daemonFilesOf(prefix, sessionId)),
		engine: localStorage.getItem(engineKey(prefix, sessionId)),
	};
}

function writeDaemonsThenEngine(
	prefix: string,
	sessionId: string,
	{ daemons, engine }: Pick<StoredSessionFiles, "daemons" | "engine">,
): void {
	for (const [aiId, daemonJson] of Object.entries(daemons)) {
		localStorage.setItem(daemonKey(prefix, sessionId, aiId), daemonJson);
	}
	if (engine !== null) {
		localStorage.setItem(engineKey(prefix, sessionId), engine);
	}
}

function writeSessionFiles(
	prefix: string,
	sessionId: string,
	files: StoredSessionFiles,
): void {
	if (files.meta !== null) {
		localStorage.setItem(metaKey(prefix, sessionId), files.meta);
	}
	writeDaemonsThenEngine(prefix, sessionId, files);
}

export function saveActiveSession(
	state: GameState,
	opts?: {
		createdAt?: string;
		sessionId?: string | null;
		expectedLastSavedAt?: string | null;
		advanceEpoch?: boolean;
	},
): SaveResult {
	const sessionId = opts?.sessionId ?? getActiveSessionId();
	if (!sessionId) return { ok: false, reason: "unknown" };

	const now = new Date().toISOString();

	const existingMeta = readStoredMeta(SESSIONS_PREFIX, sessionId);
	const expected = opts?.expectedLastSavedAt ?? null;
	if (expected !== null && existingMeta?.lastSavedAt !== expected) {
		return { ok: false, reason: "stale" };
	}
	const storedEpoch = existingMeta?.epoch ?? 1;
	const epoch = opts?.advanceEpoch ? storedEpoch + 1 : storedEpoch;
	const createdAt = opts?.createdAt ?? existingMeta?.createdAt ?? now;

	let files: ReturnType<typeof serializeSession>;
	try {
		files = serializeSession(state, now, createdAt, epoch);
	} catch {
		return { ok: false, reason: "unknown" };
	}

	const markerKey = savingMarkerKey(SESSIONS_PREFIX, sessionId);
	let markerWritten = false;
	let anyDataKeyWritten = false;
	try {
		localStorage.setItem(markerKey, now);
		markerWritten = true;
		localStorage.setItem(metaKey(SESSIONS_PREFIX, sessionId), files.meta);
		anyDataKeyWritten = true;
		writeDaemonsThenEngine(SESSIONS_PREFIX, sessionId, files);
		localStorage.removeItem(markerKey);

		return { ok: true, lastSavedAt: now };
	} catch (err) {
		if (markerWritten && !anyDataKeyWritten) {
			ignoringStorageErrors(() => localStorage.removeItem(markerKey));
		}
		const writtenLastSavedAt = anyDataKeyWritten ? { lastSavedAt: now } : {};
		return {
			ok: false,
			reason: saveFailureReason(err),
			...writtenLastSavedAt,
		};
	}
}

function saveFailureReason(err: unknown): "quota" | "unavailable" | "unknown" {
	if (!(err instanceof DOMException)) return "unknown";
	if (
		err.name === "QuotaExceededError" ||
		err.name === "NS_ERROR_DOM_QUOTA_REACHED"
	) {
		return "quota";
	}
	if (err.name === "SecurityError") return "unavailable";
	return "unknown";
}

export function readSessionLastSavedAt(sessionId: string): string | null {
	return readStoredMeta(SESSIONS_PREFIX, sessionId)?.lastSavedAt ?? null;
}

export function sessionChangedSince(
	sessionId: string,
	lastSavedAt: string | null,
): boolean {
	return readStorageOr(false, () => {
		const metaJson = localStorage.getItem(metaKey(SESSIONS_PREFIX, sessionId));
		const storedLastSavedAt =
			metaJson === null ? undefined : parseStoredMeta(metaJson).lastSavedAt;
		return (storedLastSavedAt ?? null) !== lastSavedAt;
	});
}

export function isSessionStorageKey(key: string, sessionId: string): boolean {
	return key.startsWith(sessionDir(SESSIONS_PREFIX, sessionId));
}

export function isSessionSaveInProgress(sessionId: string): boolean {
	return readStorageOr(false, () =>
		saveWasInterrupted(SESSIONS_PREFIX, sessionId),
	);
}

export function loadActiveSession(): LoadResult {
	const sessionId = getActiveSessionId();
	if (!sessionId) return { kind: "none" };
	return loadSession(sessionId);
}

export function clearActiveSession(): void {
	const sessionId = getActiveSessionId();
	ignoringStorageErrors(() => localStorage.removeItem(ACTIVE_KEY));
	if (!sessionId) return;

	ignoringStorageErrors(() =>
		removeKeysUnder(sessionDir(SESSIONS_PREFIX, sessionId)),
	);
}

export function deactivateActiveSession(): void {
	ignoringStorageErrors(() => localStorage.removeItem(ACTIVE_KEY));
}

export function hasLegacySave(): boolean {
	return readStorageOr(false, () => localStorage.getItem(LEGACY_KEY) !== null);
}

export function deleteLegacySaveKey(): void {
	ignoringStorageErrors(() => localStorage.removeItem(LEGACY_KEY));
}

export function loadSession(
	sessionId: string,
	storagePrefix = SESSIONS_PREFIX,
): LoadResult {
	return readStorageOr<LoadResult>({ kind: "broken", sessionId }, () => {
		if (saveWasInterrupted(storagePrefix, sessionId)) {
			return { kind: "broken", sessionId };
		}
		const { meta, daemons, engine } = readSessionFiles(
			storagePrefix,
			sessionId,
		);
		const mintedButNeverSaved = meta === null && engine === null;
		if (mintedButNeverSaved) return { kind: "none" };
		if (meta === null) return { kind: "broken", sessionId };
		return { ...deserializeSession({ meta, daemons, engine }), sessionId };
	});
}

export function listSessions(): string[] {
	return listSessionIdsUnder(SESSIONS_PREFIX);
}

export function dupSession(srcId: string): string {
	const loadResult = loadSession(srcId);
	if (loadResult.kind === "broken" || loadResult.kind === "version-mismatch") {
		throw new Error(
			`dupSession: cannot dup ${loadResult.kind} session "${srcId}"`,
		);
	}

	const files = readSessionFiles(SESSIONS_PREFIX, srcId);
	const newId = mintSessionId();
	writeSessionFiles(SESSIONS_PREFIX, newId, files);

	return newId;
}

export function listArchivedSessions(): string[] {
	return listSessionIdsUnder(ARCHIVE_PREFIX);
}

export function loadArchivedSession(sessionId: string): LoadResult {
	return loadSession(sessionId, ARCHIVE_PREFIX);
}

function listDaemonFiles(
	storagePrefix: string,
	sessionId: string,
): DaemonFileInfo[] {
	const files: DaemonFileInfo[] = [];
	ignoringStorageErrors(() => {
		for (const [aiId, daemonJson] of daemonFilesOf(storagePrefix, sessionId)) {
			files.push({ name: daemonFileName(aiId), size: daemonJson.length });
		}
	});
	return files.sort((a, b) => a.name.localeCompare(b.name));
}

function inspectSession(id: string, storagePrefix: string): ActiveSessionInfo {
	const result = loadSession(id, storagePrefix);
	if (result.kind === "none") return { kind: "broken", daemonFiles: [] };

	const daemonFiles = listDaemonFiles(storagePrefix, id);
	switch (result.kind) {
		case "broken":
			return { kind: "broken", daemonFiles };
		case "version-mismatch":
			return {
				kind: "version-mismatch",
				schemaVersion: result.schemaVersion,
				daemonFiles,
			};
		case "ok":
			return {
				kind: "ok",
				lastSavedAt: result.lastSavedAt,
				epoch: result.epoch,
				round: result.state.round,
				daemonFiles,
				engineSize:
					localStorage.getItem(engineKey(storagePrefix, id))?.length ?? 0,
			};
	}
}

export function getArchivedSessionInfo(
	id: string,
): Exclude<SessionInfo, { kind: "ok" }> {
	const info = inspectSession(id, ARCHIVE_PREFIX);
	if (info.kind !== "ok") return info;
	const lastPlayedAt = readStoredMeta(ARCHIVE_PREFIX, id)?.lastPlayedAt;
	return {
		...info,
		kind: "archived",
		lastPlayedAt: lastPlayedAt ?? info.lastSavedAt,
	};
}

export function rmArchivedSession(id: string): void {
	ignoringStorageErrors(() => removeKeysUnder(sessionDir(ARCHIVE_PREFIX, id)));
}

function isCompleteSave(
	sessionId: string,
	{ meta, engine }: StoredSessionFiles,
): boolean {
	return (
		meta !== null &&
		engine !== null &&
		!saveWasInterrupted(SESSIONS_PREFIX, sessionId)
	);
}

export function isSessionComplete(sessionId: string): boolean {
	return isCompleteSave(
		sessionId,
		readSessionFiles(SESSIONS_PREFIX, sessionId),
	);
}

export async function archiveSession(sessionId: string): Promise<void> {
	const files = readSessionFiles(SESSIONS_PREFIX, sessionId);
	if (files.meta === null || !isCompleteSave(sessionId, files)) {
		throw new Error(
			`archiveSession: session "${sessionId}" is incomplete or missing`,
		);
	}
	let meta: MetaFile;
	try {
		meta = JSON.parse(files.meta) as MetaFile;
	} catch {
		throw new Error(
			`archiveSession: meta.json for "${sessionId}" is not valid JSON`,
		);
	}
	meta.readonly = true;
	meta.lastPlayedAt = meta.lastSavedAt;
	removeKeysUnder(sessionDir(ARCHIVE_PREFIX, sessionId));
	writeSessionFiles(ARCHIVE_PREFIX, sessionId, {
		...files,
		meta: JSON.stringify(meta, null, 2),
	});
}

export function rmSession(id: string): void {
	ignoringStorageErrors(() => {
		removeKeysUnder(sessionDir(SESSIONS_PREFIX, id));
		if (getActiveSessionId() === id) {
			localStorage.removeItem(ACTIVE_KEY);
		}
	});
}

export function seedFromArchive(
	archiveId: string,
	freshState: GameState,
): string {
	const archiveResult = loadArchivedSession(archiveId);
	if (archiveResult.kind !== "ok") {
		throw new Error(
			`seedFromArchive: archive "${archiveId}" is not loadable (kind: ${archiveResult.kind})`,
		);
	}

	const broadcastedState = continueLogsInNewRoom(
		freshState,
		archiveResult.state,
	);

	const newEpoch = archiveResult.epoch + 1;
	const now = new Date().toISOString();
	const files = serializeSession(broadcastedState, now, now, newEpoch);

	const newId = mintSessionId();
	writeSessionFiles(SESSIONS_PREFIX, newId, files);

	return newId;
}

export function getSessionInfo(id: string): ActiveSessionInfo {
	const info = inspectSession(id, SESSIONS_PREFIX);
	if (info.kind !== "version-mismatch") return info;
	const meta = readStoredMeta(SESSIONS_PREFIX, id);
	const lastSavedAt = meta?.lastSavedAt;
	const epoch = meta?.epoch ?? meta?.preV6Phase;
	return {
		...info,
		...(lastSavedAt !== undefined ? { lastSavedAt } : {}),
		...(epoch !== undefined ? { epoch } : {}),
	};
}
