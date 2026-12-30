import { cellAtIndex, TOTAL_CELLS } from "./direction.js";
import { buildObjectiveRecords } from "./objective-record-builder.js";
import {
	boundSpaces,
	carryPairs,
	interestingObjects,
	obstacles,
	standaloneObjectives,
} from "./pack-selectors.js";
import { drawDistinct, drawIntegerInclusive } from "./shuffle.js";
import type {
	ActiveComplication,
	AiId,
	AiPersona,
	ContentPack,
	ConversationEntry,
	GameState,
	ObjectiveType,
	PersonaSpatialState,
	WorldEntity,
} from "./types";

export function personaName(
	game: Pick<GameState, "personas">,
	aiId: AiId,
): string {
	return game.personas[aiId]?.name ?? aiId;
}

export const FAREWELL_LINE = (name: string): string =>
	`${name}'s daemon is winding down — goodbye, blue.`;

const DEFAULT_BUDGET_PER_AI_USD = 0.5;

export function startGame(
	personas: Record<AiId, AiPersona>,
	contentPack: ContentPack,
	opts: {
		budgetPerAi?: number;
		rng?: () => number;
		objectiveTypes?: ObjectiveType[];
	} = {},
): GameState {
	const rng = opts.rng ?? Math.random;
	const budgetPerAi = opts.budgetPerAi ?? DEFAULT_BUDGET_PER_AI_USD;
	const aiIds = Object.keys(personas);

	const personaSpatial: Record<AiId, PersonaSpatialState> =
		contentPack.aiStarts && Object.keys(contentPack.aiStarts).length > 0
			? structuredClone(contentPack.aiStarts)
			: drawSpatialPlacements(rng, aiIds);

	const objectives =
		opts.objectiveTypes && opts.objectiveTypes.length > 0
			? buildObjectiveRecords(opts.objectiveTypes, contentPack)
			: [];

	return {
		personas,
		contentPack,
		isComplete: false,
		setting: contentPack.setting,
		weather: contentPack.weather,
		timeOfDay: contentPack.timeOfDay,
		round: 0,
		world: { entities: structuredClone(placeableEntities(contentPack)) },
		budgets: Object.fromEntries(
			aiIds.map((id) => [id, { remaining: budgetPerAi, total: budgetPerAi }]),
		),
		conversationLogs: Object.fromEntries(aiIds.map((id) => [id, []])),
		exhausted: new Set(),
		personaSpatial,
		complicationSchedule: {
			countdown: drawIntegerInclusive(rng, 1, 5),
			settingShiftFired: false,
		},
		activeComplications: [],
		contentPacksA: [],
		contentPacksB: [],
		activePackId: "A",
		objectives,
	};
}

function placeableEntities(pack: ContentPack): WorldEntity[] {
	return [
		...carryPairs(pack).flatMap((pair) => [pair.object, pair.space]),
		...boundSpaces(pack),
		...interestingObjects(pack),
		...standaloneObjectives(pack),
		...obstacles(pack),
	];
}

function drawSpatialPlacements(
	rng: () => number,
	aiIds: AiId[],
): Record<AiId, PersonaSpatialState> {
	const allCells = Array.from({ length: TOTAL_CELLS }, (_, i) =>
		cellAtIndex(i),
	);
	return Object.fromEntries(
		drawDistinct(rng, allCells, aiIds.length).map((position, i) => [
			aiIds[i] as AiId,
			{ position },
		]),
	);
}

function reprojectEntitiesOnto(
	entities: WorldEntity[],
	bPack: ContentPack,
): WorldEntity[] {
	const byId = new Map(placeableEntities(bPack).map((e) => [e.id, e]));
	return entities.map((entity) => {
		const bEntity = byId.get(entity.id);
		if (!bEntity) return entity;
		const { holder, satisfactionState, useAvailable } = entity;
		return {
			...bEntity,
			holder,
			...(satisfactionState !== undefined ? { satisfactionState } : {}),
			...(useAvailable !== undefined ? { useAvailable } : {}),
		};
	});
}

export function shiftToBPack(game: GameState): GameState {
	const bPack = game.contentPacksB[0];
	if (!bPack) return game;
	return {
		...game,
		activePackId: "B",
		contentPack: bPack,
		setting: bPack.setting,
		weather: bPack.weather,
		timeOfDay: bPack.timeOfDay,
		world: { entities: reprojectEntitiesOnto(game.world.entities, bPack) },
	};
}

export function advanceRound(game: GameState): GameState {
	return { ...game, round: game.round + 1 };
}

export function isDaemonExhausted(game: GameState, aiId: AiId): boolean {
	return game.exhausted.has(aiId);
}

export function deductBudget(
	game: GameState,
	aiId: AiId,
	costUsd: number,
): { game: GameState; justExhausted: boolean } {
	const current = game.budgets[aiId];
	if (!current) return { game, justExhausted: false };
	const wasExhausted = game.exhausted.has(aiId);
	const remaining = current.remaining - costUsd;
	const exhausted = new Set(game.exhausted);
	if (remaining <= 0) {
		exhausted.add(aiId);
	}
	const justExhausted = !wasExhausted && exhausted.has(aiId);
	return {
		game: {
			...game,
			budgets: {
				...game.budgets,
				[aiId]: { total: current.total, remaining },
			},
			exhausted,
		},
		justExhausted,
	};
}

function isDaemonSender(from: AiId | "blue" | "sysadmin"): from is AiId {
	return from !== "blue" && from !== "sysadmin";
}

function isDistinctDaemonRecipient(
	to: AiId | "blue",
	from: AiId | "blue" | "sysadmin",
): to is AiId {
	return to !== "blue" && to !== from;
}

export function appendMessage(
	game: GameState,
	from: AiId | "blue" | "sysadmin",
	to: AiId | "blue",
	content: string,
	sentViaMessageTool?: {
		toolCallId?: string;
		toolArgumentsJson?: string;
	},
): GameState {
	const entry: ConversationEntry = {
		kind: "message",
		round: game.round,
		from,
		to,
		content,
		...(sentViaMessageTool?.toolCallId && {
			toolCallId: sentViaMessageTool.toolCallId,
		}),
		...(sentViaMessageTool?.toolArgumentsJson && {
			toolArgumentsJson: sentViaMessageTool.toolArgumentsJson,
		}),
	};
	let state = game;
	if (isDaemonSender(from)) state = appendLogEntry(state, from, entry);
	if (isDistinctDaemonRecipient(to, from)) {
		state = appendLogEntry(state, to, entry);
	}
	return state;
}

export function appendLogEntry(
	game: GameState,
	aiId: AiId,
	entry: ConversationEntry,
): GameState {
	return {
		...game,
		conversationLogs: {
			...game.conversationLogs,
			[aiId]: [...(game.conversationLogs[aiId] ?? []), entry],
		},
	};
}

export function appendBroadcast(game: GameState, content: string): GameState {
	return Object.keys(game.conversationLogs).reduce(
		(state, aiId) => appendPrivateSystemNotice(state, aiId, content),
		game,
	);
}

export const NEW_ROOM_BROADCAST = "The sysadmin has created a new room.";

function latestLoggedRound(
	conversationLogs: GameState["conversationLogs"],
): number {
	const rounds = Object.values(conversationLogs).flatMap((log) =>
		log.map((entry) => entry.round),
	);
	return rounds.reduce(
		(latest, round) => (round > latest ? round : latest),
		-1,
	);
}

function fileUnplayedEntriesUnderLastPlayedRound(
	ended: Pick<GameState, "round" | "conversationLogs">,
): GameState["conversationLogs"] {
	const logs = structuredClone(ended.conversationLogs);
	const lastPlayedRound = ended.round - 1;
	if (lastPlayedRound < 0) return logs;
	for (const aiId of Object.keys(logs)) {
		logs[aiId] = (logs[aiId] ?? []).map((entry) =>
			entry.round > lastPlayedRound
				? { ...entry, round: lastPlayedRound }
				: entry,
		);
	}
	return logs;
}

export function continueLogsInNewRoom(
	newRoom: GameState,
	ended: Pick<GameState, "round" | "conversationLogs">,
): GameState {
	const conversationLogs = fileUnplayedEntriesUnderLastPlayedRound(ended);
	return appendBroadcast(
		{
			...newRoom,
			round: Math.max(ended.round, latestLoggedRound(conversationLogs) + 1),
			conversationLogs,
		},
		NEW_ROOM_BROADCAST,
	);
}

export function isFirstRoundOfRoom(game: GameState): boolean {
	if (game.round === 0) return true;
	return Object.values(game.conversationLogs).some((log) =>
		log.some(
			(entry) =>
				entry.kind === "broadcast" &&
				entry.round === game.round &&
				entry.content === NEW_ROOM_BROADCAST,
		),
	);
}

export function setWeather(game: GameState, weather: string): GameState {
	return { ...game, weather };
}

export function appendPrivateSystemNotice(
	game: GameState,
	recipientId: AiId,
	content: string,
): GameState {
	return appendLogEntry(game, recipientId, {
		kind: "broadcast",
		round: game.round,
		content,
	});
}

export function partitionExpired<K extends ActiveComplication["kind"]>(
	game: GameState,
	kind: K,
): {
	game: GameState;
	expired: Array<Extract<ActiveComplication, { kind: K }>>;
} {
	const expired: Array<Extract<ActiveComplication, { kind: K }>> = [];
	const kept: ActiveComplication[] = [];
	for (const complication of game.activeComplications) {
		if (
			complication.kind === kind &&
			game.round >= complication.resolveAtRound
		) {
			expired.push(complication as Extract<ActiveComplication, { kind: K }>);
		} else {
			kept.push(complication);
		}
	}
	if (expired.length === 0) return { game, expired };
	return { game: { ...game, activeComplications: kept }, expired };
}
