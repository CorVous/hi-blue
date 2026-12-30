import { WEATHER_POOL } from "../../content/pools.js";
import { disabledToolsFor, obstaclePositions } from "./available-tools.js";
import {
	applyDirection,
	CARDINAL_DIRECTIONS,
	cellIndex,
	everyOpenCellReachable,
	inBounds,
	isGridPosition,
} from "./direction.js";
import {
	appendBroadcast,
	partitionExpired,
	setWeather,
	shiftToBPack,
} from "./engine.js";
import { drawIntegerInclusive, pickFrom } from "./shuffle.js";
import {
	type ActiveComplication,
	type AiId,
	type ComplicationResult,
	type ComplicationVariant,
	type GameState,
	type GridPosition,
	PENDING_DIRECTIVE_TEXT,
	type ToolName,
	type WorldState,
} from "./types.js";

const DISABLABLE_TOOLS: ToolName[] = [
	"pick_up",
	"put_down",
	"use",
	"go",
	"message",
];

function drawComplicationDuration(rng: () => number): number {
	return drawIntegerInclusive(rng, 3, 5);
}

function drawNextCountdown(rng: () => number): number {
	return drawIntegerInclusive(rng, 5, 15);
}

function occupiedCells(
	world: WorldState,
	personaSpatial: GameState["personaSpatial"],
): Set<number> {
	const entityCells = world.entities
		.map((e) => e.holder)
		.filter(isGridPosition);
	const daemonCells = Object.values(personaSpatial).map((s) => s.position);
	return new Set([...entityCells, ...daemonCells].map(cellIndex));
}

function drawNewWeather(current: string, rng: () => number): string {
	return pickFrom(
		rng,
		WEATHER_POOL.filter((w) => w !== current),
	);
}

function shiftKeepsEveryOpenCellReachable(
	obstacleCells: ReadonlySet<number>,
	fromCell: GridPosition,
	toCell: GridPosition,
): boolean {
	const blockedAfterShift = new Set(obstacleCells);
	blockedAfterShift.delete(cellIndex(fromCell));
	blockedAfterShift.add(cellIndex(toCell));
	return everyOpenCellReachable([fromCell], blockedAfterShift);
}

type ObstacleShift = Omit<
	Extract<ComplicationVariant, { kind: "obstacle_shift" }>,
	"kind"
>;

function validObstacleShifts({
	world,
	personaSpatial,
}: GameState): ObstacleShift[] {
	const occupied = occupiedCells(world, personaSpatial);
	const obstacleCells = new Set(
		obstaclePositions(world.entities).map(cellIndex),
	);
	const shifts: ObstacleShift[] = [];

	for (const entity of world.entities) {
		if (entity.kind !== "obstacle") continue;
		const fromCell = entity.holder;
		if (!isGridPosition(fromCell)) continue;

		for (const dir of CARDINAL_DIRECTIONS) {
			const toCell = applyDirection(fromCell, dir);
			if (!inBounds(toCell) || occupied.has(cellIndex(toCell))) continue;
			if (!shiftKeepsEveryOpenCellReachable(obstacleCells, fromCell, toCell))
				continue;
			shifts.push({ obstacleId: entity.id, fromCell, toCell });
		}
	}

	return shifts;
}

function activeDaemonIds(game: GameState): AiId[] {
	return Object.keys(game.personaSpatial).filter(
		(aiId) => !game.exhausted.has(aiId),
	);
}

function drawTargetAndDuration(
	game: GameState,
	rng: () => number,
): { target: AiId; duration: number } {
	const target = pickFrom(rng, activeDaemonIds(game));
	return { target, duration: drawComplicationDuration(rng) };
}

type ComplicationKind = ComplicationVariant["kind"];

const DRAW_POOL_ORDER: readonly ComplicationKind[] = [
	"weather_change",
	"sysadmin_directive",
	"tool_disable",
	"obstacle_shift",
	"chat_lockout",
	"setting_shift",
];

function drawPool(game: GameState): ComplicationKind[] {
	const hasActiveTarget = activeDaemonIds(game).length > 0;
	const available: Record<ComplicationKind, boolean> = {
		weather_change: true,
		sysadmin_directive: hasActiveTarget,
		tool_disable: hasActiveTarget,
		obstacle_shift: validObstacleShifts(game).length > 0,
		chat_lockout: hasActiveTarget,
		setting_shift:
			!game.complicationSchedule.settingShiftFired &&
			Boolean(game.contentPacksB[0]),
	};
	return DRAW_POOL_ORDER.filter((kind) => available[kind]);
}

function enabledDaemonTools(
	game: GameState,
): Array<{ target: AiId; tool: ToolName }> {
	return activeDaemonIds(game).flatMap((target) => {
		const disabled = disabledToolsFor(game.activeComplications, target);
		return DISABLABLE_TOOLS.filter((tool) => !disabled.has(tool)).map(
			(tool) => ({ target, tool }),
		);
	});
}

function drawComplication(
	game: GameState,
	rng: () => number,
): ComplicationVariant {
	const pool = drawPool(game);
	let kind = pickFrom(rng, pool);
	const everyToolAlreadyDisabled = enabledDaemonTools(game).length === 0;
	if (kind === "tool_disable" && everyToolAlreadyDisabled) {
		kind = pickFrom(
			rng,
			pool.filter((k) => k !== "tool_disable"),
		);
	}
	return buildComplication(kind, game, rng);
}

function buildComplication(
	kind: ComplicationKind,
	game: GameState,
	rng: () => number,
): ComplicationVariant {
	switch (kind) {
		case "weather_change":
			return { kind, weather: drawNewWeather(game.weather, rng) };
		case "sysadmin_directive":
		case "chat_lockout":
			return { kind, ...drawTargetAndDuration(game, rng) };
		case "tool_disable":
			return {
				kind,
				...pickFrom(rng, enabledDaemonTools(game)),
				duration: drawComplicationDuration(rng),
			};
		case "obstacle_shift":
			return { kind, ...pickFrom(rng, validObstacleShifts(game)) };
		case "setting_shift":
			return { kind };
	}
}

export function tickComplication(
	game: GameState,
	rng: () => number,
): ComplicationResult | null {
	if (game.complicationSchedule.countdown > 1) return null;
	return { fired: drawComplication(game, rng) };
}

export function decrementComplicationCountdown(game: GameState): GameState {
	return {
		...game,
		complicationSchedule: {
			...game.complicationSchedule,
			countdown: game.complicationSchedule.countdown - 1,
		},
	};
}

export function isPlayerChatLockedOut(game: GameState, aiId: AiId): boolean {
	return game.activeComplications.some(
		(c) => c.kind === "chat_lockout" && c.target === aiId,
	);
}

export function resolveExpiredChatLockouts(game: GameState): {
	nextState: GameState;
	resolvedAiIds: AiId[];
} {
	const { game: nextState, expired } = partitionExpired(game, "chat_lockout");
	return { nextState, resolvedAiIds: expired.map((c) => c.target) };
}

function trackedComplication(
	fired: ComplicationVariant,
	round: number,
): ActiveComplication[] {
	switch (fired.kind) {
		case "sysadmin_directive":
			return [
				{
					kind: fired.kind,
					target: fired.target,
					directive: PENDING_DIRECTIVE_TEXT,
					resolveAtRound: round + fired.duration,
				},
			];
		case "tool_disable":
			return [
				{
					kind: fired.kind,
					target: fired.target,
					tool: fired.tool,
					resolveAtRound: round + fired.duration,
				},
			];
		case "chat_lockout":
			return [
				{
					kind: fired.kind,
					target: fired.target,
					resolveAtRound: round + fired.duration,
				},
			];
		default:
			return [];
	}
}

export function applyComplicationResult(
	game: GameState,
	{ fired }: ComplicationResult,
	rng: () => number,
): GameState {
	let state: GameState = {
		...game,
		complicationSchedule: {
			...game.complicationSchedule,
			countdown: drawNextCountdown(rng),
			settingShiftFired:
				game.complicationSchedule.settingShiftFired ||
				fired.kind === "setting_shift",
		},
		activeComplications: [
			...game.activeComplications,
			...trackedComplication(fired, game.round),
		],
	};

	if (fired.kind === "setting_shift") {
		state = shiftToBPack(state);
		state = appendBroadcast(
			state,
			`[SYSTEM] The setting has shifted. You are now in: ${state.setting}.`,
		);
	}

	if (fired.kind === "weather_change") {
		state = setWeather(state, fired.weather);
		state = appendBroadcast(
			state,
			`[SYSTEM] The weather has changed. ${fired.weather}`,
		);
	}

	return state;
}
