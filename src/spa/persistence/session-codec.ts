import {
	type ActiveComplication,
	type AiBudget,
	type AiId,
	type AiPersona,
	type ContentPack,
	type ConversationEntry,
	emptyContentPack,
	type GameState,
	type Objective,
	type PersonaSpatialState,
	type WorldState,
} from "../game/types.js";
import { outcomeOfCompletedGame } from "../game/win-condition.js";
import { asRecord } from "../json-narrowing.js";
import { deobfuscate, obfuscate } from "./sealed-blob-codec.js";
import {
	checkVersionCompatibility,
	liveVersionBoundary,
	type VersionBoundary,
} from "./version-boundary.js";
import { SESSION_SCHEMA_VERSION } from "./version-constants.js";

export { SESSION_SCHEMA_VERSION };

export interface DaemonFile {
	aiId: AiId;
	persona: AiPersona;
	conversationLog: ConversationEntry[];
}

export interface MetaFile {
	createdAt: string;
	lastSavedAt: string;
	epoch: number;
	round: number;
	personaOrder?: string[];
	readonly?: boolean;
	lastPlayedAt?: string;
}

interface SealedEngine {
	schemaVersion: typeof SESSION_SCHEMA_VERSION;
	world: WorldState;
	budgets: Record<AiId, AiBudget>;
	lockedOut: AiId[];
	personaSpatial: Record<AiId, PersonaSpatialState>;
	contentPacksA: ContentPack[];
	contentPacksB: ContentPack[];
	activePackId: "A" | "B";
	weather: string;
	objectives: Objective[];
	complicationSchedule: { countdown: number; settingShiftFired: boolean };
	activeComplications: ActiveComplication[];
	isComplete: boolean;
}

interface StoredSealedEngine extends Omit<SealedEngine, "schemaVersion"> {
	schemaVersion: number;
}

export interface SerializedSessionFiles {
	meta: string;
	daemons: Record<AiId, string>;
	engine: string | null;
}

export type DeserializeResult =
	| {
			kind: "ok";
			state: GameState;
			createdAt: string;
			lastSavedAt: string;
			epoch: number;
	  }
	| { kind: "broken" }
	| { kind: "version-mismatch"; schemaVersion: number };

export function serializeSession(
	state: GameState,
	lastSavedAt: string,
	createdAt: string,
	epoch = 1,
): SerializedSessionFiles & { engine: string } {
	const meta: MetaFile = {
		createdAt,
		lastSavedAt,
		epoch,
		round: state.round,
		personaOrder: Object.keys(state.personas),
	};

	const daemons: Record<AiId, string> = {};
	for (const [aiId, persona] of Object.entries(state.personas)) {
		const daemonFile: DaemonFile = {
			aiId,
			persona: {
				id: persona.id,
				name: persona.name,
				color: persona.color,
				temperaments: persona.temperaments,
				personaGoal: persona.personaGoal,
				blurb: persona.blurb,
				typingQuirks: persona.typingQuirks,
				voiceExamples: persona.voiceExamples,
				...(persona.actionProfile !== undefined
					? { actionProfile: persona.actionProfile }
					: {}),
			},
			conversationLog: state.conversationLogs[aiId] ?? [],
		};
		daemons[aiId] = JSON.stringify(daemonFile, null, 2);
	}

	const sealedPayload: SealedEngine = {
		schemaVersion: SESSION_SCHEMA_VERSION,
		world: state.world,
		budgets: state.budgets,
		lockedOut: Array.from(state.exhausted),
		personaSpatial: state.personaSpatial,
		contentPacksA: state.contentPacksA,
		contentPacksB: state.contentPacksB,
		activePackId: state.activePackId,
		weather: state.weather,
		objectives: state.objectives,
		complicationSchedule: state.complicationSchedule,
		activeComplications: state.activeComplications,
		isComplete: state.isComplete,
	};

	return {
		meta: JSON.stringify(meta, null, 2),
		daemons,
		engine: obfuscate(JSON.stringify(sealedPayload, null, 2)),
	};
}

const SCHEMAS_THE_ARCHIVED_BUILD_MIGRATES_TO_11 = [8, 9, 10];
export const LAST_SCHEMA_BEFORE_ARCHIVE_ONLY_BUMPS = 11;

function schemaAsArchivedBuildReadsIt(storedSchema: number): number {
	return SCHEMAS_THE_ARCHIVED_BUILD_MIGRATES_TO_11.includes(storedSchema)
		? LAST_SCHEMA_BEFORE_ARCHIVE_ONLY_BUMPS
		: storedSchema;
}

function parseDaemonFile(daemonJson: string): DaemonFile | null {
	const daemonFile = asRecord(JSON.parse(daemonJson));
	const persona = asRecord(daemonFile?.persona);
	if (persona === null || Array.isArray(persona)) return null;
	return daemonFile as unknown as DaemonFile;
}

export function deserializeSession(
	files: SerializedSessionFiles,
	boundary: VersionBoundary = liveVersionBoundary(),
): DeserializeResult {
	try {
		return restoreSession(files, boundary);
	} catch {
		return { kind: "broken" };
	}
}

function restoreSession(
	files: SerializedSessionFiles,
	boundary: VersionBoundary,
): DeserializeResult {
	if (files.engine === null) return { kind: "broken" };
	const sealed = asRecord(
		JSON.parse(deobfuscate(files.engine)),
	) as StoredSealedEngine | null;
	if (typeof sealed?.schemaVersion !== "number") return { kind: "broken" };
	if (!Number.isFinite(sealed.schemaVersion)) return { kind: "broken" };

	const version = schemaAsArchivedBuildReadsIt(sealed.schemaVersion);
	const verdict = checkVersionCompatibility("session", version, boundary);
	if (verdict.kind === "mismatch") {
		return { kind: "version-mismatch", schemaVersion: version };
	}

	const meta = asRecord(JSON.parse(files.meta)) as MetaFile | null;
	if (meta === null) return { kind: "broken" };

	const daemonFiles: Record<AiId, DaemonFile> = {};
	const conversationLogs: Record<AiId, ConversationEntry[]> = {};
	for (const [aiId, daemonJson] of Object.entries(files.daemons)) {
		const daemonFile = parseDaemonFile(daemonJson);
		if (daemonFile === null) return { kind: "broken" };
		daemonFiles[aiId] = daemonFile;
		conversationLogs[aiId] = [...(daemonFile.conversationLog ?? [])];
	}

	const storedOrder = Array.isArray(meta.personaOrder) ? meta.personaOrder : [];
	const personas: Record<AiId, AiPersona> = {};
	for (const aiId of new Set([...storedOrder, ...Object.keys(daemonFiles)])) {
		const daemonFile = daemonFiles[aiId];
		if (daemonFile) personas[aiId] = daemonFile.persona;
	}

	const contentPacksA = sealed.contentPacksA ?? [];
	const contentPacksB = sealed.contentPacksB ?? [];
	const activePacks =
		sealed.activePackId === "B" ? contentPacksB : contentPacksA;
	const contentPack = activePacks[0] ?? emptyContentPack();

	const state: GameState = {
		isComplete: sealed.isComplete,
		personas,
		contentPack,
		setting: contentPack.setting,
		weather: sealed.weather,
		timeOfDay: contentPack.timeOfDay ?? "",
		round: meta.round,
		world: sealed.world,
		budgets: { ...sealed.budgets },
		conversationLogs,
		exhausted: new Set(sealed.lockedOut),
		personaSpatial: sealed.personaSpatial,
		complicationSchedule: sealed.complicationSchedule ?? {
			countdown: 0,
			settingShiftFired: false,
		},
		activeComplications: sealed.activeComplications ?? [],
		contentPacksA,
		contentPacksB,
		activePackId: sealed.activePackId ?? "A",
		objectives: Array.isArray(sealed.objectives) ? sealed.objectives : [],
	};
	if (state.isComplete) state.outcome = outcomeOfCompletedGame(state);

	return {
		kind: "ok",
		state,
		createdAt: meta.createdAt,
		lastSavedAt: meta.lastSavedAt,
		epoch: typeof meta.epoch === "number" ? meta.epoch : 1,
	};
}
