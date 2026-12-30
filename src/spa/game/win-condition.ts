import { substituteActor } from "./conversation-log";
import { isGridPosition, positionsEqual } from "./direction";
import type {
	AiId,
	AiTurnAction,
	CarryObjective,
	ConvergenceObjective,
	GameState,
	GridPosition,
	Objective,
	PersonaSpatialState,
	WorldState,
} from "./types";

function gridCellOf(world: WorldState, entityId: string): GridPosition | null {
	const holder = world.entities.find((e) => e.id === entityId)?.holder;
	return isGridPosition(holder) ? holder : null;
}

function restOnSameCell(world: WorldState, idA: string, idB: string): boolean {
	const cellA = gridCellOf(world, idA);
	const cellB = gridCellOf(world, idB);
	return cellA !== null && cellB !== null && positionsEqual(cellA, cellB);
}

export function isCarryObjectiveSatisfied(
	objective: CarryObjective,
	world: WorldState,
): boolean {
	return restOnSameCell(world, objective.objectId, objective.spaceId);
}

export function checkConvergenceTier(
	{ spaceId }: ConvergenceObjective,
	world: WorldState,
	personaSpatial: Record<AiId, PersonaSpatialState>,
): { tier: 0 | 1 | 2; spaceId: string } {
	const cell = gridCellOf(world, spaceId);
	if (!cell) return { tier: 0, spaceId };
	const occupants = Object.values(personaSpatial).filter((spatial) =>
		positionsEqual(spatial.position, cell),
	);
	return { tier: Math.min(occupants.length, 2) as 0 | 1 | 2, spaceId };
}

export function isObjectiveSatisfied(
	objective: Objective,
	world: WorldState,
): boolean {
	if (objective.kind === "carry") {
		return isCarryObjectiveSatisfied(objective, world);
	}
	return objective.satisfactionState === "satisfied";
}

export function checkWinCondition(
	world: WorldState,
	objectives: Objective[],
): boolean {
	return objectives.every((objective) =>
		isObjectiveSatisfied(objective, world),
	);
}

export function checkBudgetExhausted(
	exhausted: ReadonlySet<AiId> | AiId[],
	allAiIds: AiId[],
): boolean {
	const exhaustedSet = new Set(exhausted);
	return allAiIds.every((aiId) => exhaustedSet.has(aiId));
}

type SettledGame = Pick<
	GameState,
	"world" | "objectives" | "exhausted" | "personas"
>;

export function roundOutcome(state: SettledGame): GameState["outcome"] {
	if (checkWinCondition(state.world, state.objectives)) return "win";
	return checkBudgetExhausted(state.exhausted, Object.keys(state.personas))
		? "lose"
		: undefined;
}

export function outcomeOfCompletedGame(state: SettledGame): "win" | "lose" {
	return roundOutcome(state) ?? "win";
}

export function checkPlacementFlavor(
	action: AiTurnAction,
	world: WorldState,
): string | null {
	const { toolCall } = action;
	if (toolCall?.name !== "put_down" && toolCall?.name !== "use") return null;

	const object = world.entities.find((e) => e.id === toolCall.args.item);
	if (object?.kind !== "objective_object") return null;
	const { id, pairsWithSpaceId, placementFlavor } = object;
	if (!pairsWithSpaceId || !placementFlavor) return null;
	if (!restOnSameCell(world, id, pairsWithSpaceId)) return null;

	return substituteActor(placementFlavor, "you");
}

export function checkUseItemActivation(
	action: AiTurnAction,
	preWorld: WorldState,
	postWorld: WorldState,
): string | null {
	const toolCall = action.toolCall;
	if (!toolCall || toolCall.name !== "use") return null;

	const itemId = toolCall.args.item;
	if (!itemId) return null;

	const postEntity = postWorld.entities.find((e) => e.id === itemId);
	if (!postEntity) return null;
	if (postEntity.kind !== "interesting_object") return null;
	if (!postEntity.activationFlavor) return null;
	if (postEntity.satisfactionState !== "satisfied") return null;

	const preEntity = preWorld.entities.find((e) => e.id === itemId);
	if (preEntity?.satisfactionState === "satisfied") return null;

	return postEntity.activationFlavor;
}
