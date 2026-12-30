import {
	ACTIVATION_OUTCOME_FIELDS,
	CONVERGENCE_TIER_FIELDS,
	type RawBinding,
	type RawBindingEntity,
	type RawBoundPack,
} from "../spa/game/binding-aware-validator.js";
import {
	boundEntityId,
	DECOY_IDS,
	mintSkeleton,
	obstacleIds,
} from "../spa/game/binding-prompt-builder.js";
import type { ContentPackProvider } from "../spa/game/content-pack-provider.js";
import {
	cellAtIndex,
	everyOpenCellReachable,
	TOTAL_CELLS,
} from "../spa/game/direction.js";
import { rollObjectiveTypes } from "../spa/game/objective-type-roll.js";
import {
	boundSpaces,
	carryPairs,
	interestingObjects,
	obstacles as obstacleEntities,
} from "../spa/game/pack-selectors.js";
import {
	drawDistinct,
	drawIntegerInclusive,
	pickFrom,
} from "../spa/game/shuffle.js";
import type {
	AiId,
	ContentPack,
	GridPosition,
	ObjectiveType,
	WorldEntity,
} from "../spa/game/types.js";
import { THEME_POOL, TIME_OF_DAY_POOL, WEATHER_POOL } from "./pools.js";

export interface SingleGameConfig {
	mRange: [number, number];
}

const MAX_PLACEMENT_ATTEMPTS = 200;
const OBJECTIVES_PER_GAME = 3;

function tryPlacePhase(
	rng: () => number,
	pack: ContentPack,
	aiIds: AiId[],
): ContentPack | null {
	const pairs = carryPairs(pack);
	const carryObjects = pairs.map((pair) => pair.object);
	const spaces = [...pairs.map((pair) => pair.space), ...boundSpaces(pack)];
	const interesting = interestingObjects(pack);
	const packObstacles = obstacleEntities(pack);

	const layoutCannotFit =
		packObstacles.length +
			aiIds.length +
			spaces.length +
			carryObjects.length +
			interesting.length >
		TOTAL_CELLS;
	if (layoutCannotFit) return null;

	const cellsWithout = (cells: number[], taken: number[]): number[] =>
		cells.filter((cell) => !taken.includes(cell));

	const allCells = Array.from({ length: TOTAL_CELLS }, (_, i) => i);
	const obstacleCells = drawDistinct(rng, allCells, packObstacles.length);
	const openCells = cellsWithout(allCells, obstacleCells);
	const aiStartCells = drawDistinct(rng, openCells, aiIds.length);
	const cellsOffAiStarts = cellsWithout(openCells, aiStartCells);
	const spaceCells = drawDistinct(rng, cellsOffAiStarts, spaces.length);
	const carryObjectCells = drawDistinct(
		rng,
		cellsWithout(openCells, spaceCells),
		carryObjects.length,
	);
	const interestingCells = drawDistinct(
		rng,
		cellsOffAiStarts,
		interesting.length,
	);

	const aiStartPositions = aiStartCells.map(cellAtIndex);
	if (!everyOpenCellReachable(aiStartPositions, new Set(obstacleCells))) {
		return null;
	}

	const holderById = new Map<string, GridPosition>();
	const placeAll = (entities: WorldEntity[], cells: number[]): void => {
		for (const [i, entity] of entities.entries()) {
			holderById.set(entity.id, cellAtIndex(cells[i] as number));
		}
	};
	placeAll(carryObjects, carryObjectCells);
	placeAll(spaces, spaceCells);
	placeAll(interesting, interestingCells);
	placeAll(packObstacles, obstacleCells);

	return {
		...pack,
		entities: pack.entities.map((entity) => ({
			...entity,
			holder: holderById.get(entity.id) ?? entity.holder,
		})),
		aiStarts: Object.fromEntries(
			aiIds.map((aiId, i) => [
				aiId,
				{ position: aiStartPositions[i] as GridPosition },
			]),
		),
	};
}

function placePhase(
	rng: () => number,
	pack: ContentPack,
	aiIds: AiId[],
): ContentPack {
	for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
		const result = tryPlacePhase(rng, pack, aiIds);
		if (result !== null) return result;
	}
	throw new Error(
		`generateDualContentPacks: could not place phase 1 after ${MAX_PLACEMENT_ATTEMPTS} attempts. ` +
			`Check that m (${obstacleEntities(pack).length}) obstacles leave enough room for AI starts and entities.`,
	);
}

const UNPLACED: GridPosition = { row: 0, col: 0 };

function entityFrom<Flavor extends keyof WorldEntity = never>(
	raw: Pick<
		RawBindingEntity,
		"id" | "name" | "examineDescription" | "proximityFlavor"
	> & { [F in Flavor]?: WorldEntity[F] },
	kind: WorldEntity["kind"],
	fallbackId: string,
	flavors: readonly Flavor[] = [],
): WorldEntity {
	const entity: WorldEntity = {
		id: raw.id ?? fallbackId,
		kind,
		name: raw.name ?? "",
		examineDescription: raw.examineDescription ?? "",
		proximityFlavor: raw.proximityFlavor ?? "",
		holder: { ...UNPLACED },
	};
	const authored: { [F in Flavor]?: WorldEntity[F] } = raw;
	for (const flavor of flavors) {
		const text = authored[flavor];
		if (text !== undefined) entity[flavor] = text;
	}
	return entity;
}

function entitiesFromBinding(
	{ object, space, item }: RawBinding,
	type: ObjectiveType,
	i: number,
): WorldEntity[] {
	switch (type) {
		case "carry": {
			if (!object || !space) return [];
			const target = entityFrom(
				space,
				"objective_space",
				boundEntityId(type, i, "space"),
			);
			return [
				{
					id: object.id ?? boundEntityId(type, i, "obj"),
					kind: "objective_object",
					name: object.name ?? "",
					examineDescription: object.examineDescription ?? "",
					useOutcome: object.useOutcome ?? "",
					pairsWithSpaceId: target.id,
					placementFlavor: object.placementFlavor ?? "{actor}",
					proximityFlavor: object.proximityFlavor ?? "",
					holder: { ...UNPLACED },
				},
				target,
			];
		}
		case "use_space":
			if (!space) return [];
			return [
				entityFrom(
					space,
					"objective_space",
					boundEntityId(type, i, "space"),
					ACTIVATION_OUTCOME_FIELDS,
				),
			];
		case "convergence":
			if (!space) return [];
			return [
				entityFrom(
					space,
					"objective_space",
					boundEntityId(type, i, "space"),
					CONVERGENCE_TIER_FIELDS,
				),
			];
		case "use_item":
			if (!item) return [];
			return [
				entityFrom(item, "interesting_object", boundEntityId(type, i, "item"), [
					"useOutcome",
					"activationFlavor",
					"postExamineDescription",
					"postLookFlavor",
				]),
			];
	}
}

function rawBoundPackToContentPack(
	rawPack: RawBoundPack,
	objectiveTypes: ObjectiveType[],
	obstacleCount: number,
	weather: string,
	timeOfDay: string,
): ContentPack {
	const entities: WorldEntity[] = [
		...objectiveTypes.flatMap((type, i) => {
			const binding = rawPack.bindings?.[i];
			return binding ? entitiesFromBinding(binding, type, i) : [];
		}),
		...(rawPack.decoys ?? []).map((decoy) =>
			entityFrom(decoy, "interesting_object", "decoy-unknown", ["useOutcome"]),
		),
	];

	for (const [i, obstacleId] of obstacleIds(obstacleCount).entries()) {
		const obs = rawPack.obstacles?.[i];
		if (!obs) continue;
		entities.push({
			id: obstacleId,
			kind: "obstacle",
			name: obs.name ?? "",
			examineDescription: obs.examineDescription ?? "",
			shiftFlavor: obs.shiftFlavor ?? "",
			holder: { ...UNPLACED },
		});
	}

	return {
		setting: rawPack.setting ?? "",
		weather,
		timeOfDay,
		entities,
		wallName: rawPack.wallName ?? "",
		aiStarts: {},
	};
}

export async function generateDualContentPacks(
	rng: () => number,
	settings: readonly string[],
	config: SingleGameConfig,
	llm: ContentPackProvider,
	aiIdsOrPromise: AiId[] | Promise<AiId[]>,
): Promise<{
	packA: ContentPack;
	packB: ContentPack;
	objectiveTypes: ObjectiveType[];
}> {
	if (settings.length < 2) {
		throw new Error(
			`generateDualContentPacks: setting pool must have at least 2 entries (has ${settings.length})`,
		);
	}

	const [settingA, settingB] = drawDistinct(rng, settings, 2) as [
		string,
		string,
	];
	const weatherA = pickFrom(rng, WEATHER_POOL);
	const weatherB = pickFrom(rng, WEATHER_POOL);
	const timeOfDayA = pickFrom(rng, TIME_OF_DAY_POOL);
	const timeOfDayB = pickFrom(rng, TIME_OF_DAY_POOL);
	const theme = pickFrom(rng, THEME_POOL);
	const obstacleCount = drawIntegerInclusive(
		rng,
		config.mRange[0],
		config.mRange[1],
	);
	const objectiveTypes = rollObjectiveTypes(rng, OBJECTIVES_PER_GAME);

	const [llmResult, aiIds] = await Promise.all([
		llm.generateDualContentPacks({
			phases: [
				{
					settingA,
					settingB,
					theme,
					weatherA,
					weatherB,
					timeOfDayA,
					timeOfDayB,
					bindings: objectiveTypes.map(mintSkeleton),
					decoyIds: DECOY_IDS,
					obstacleCount,
				},
			],
		}),
		aiIdsOrPromise,
	]);

	const phase = llmResult.phases[0];
	if (!phase)
		throw new Error("generateDualContentPacks: LLM returned no phases");

	const unplacedPackA = rawBoundPackToContentPack(
		phase.rawPackA,
		objectiveTypes,
		obstacleCount,
		weatherA,
		timeOfDayA,
	);
	const unplacedPackB = rawBoundPackToContentPack(
		phase.rawPackB,
		objectiveTypes,
		obstacleCount,
		weatherB,
		timeOfDayB,
	);

	const placedPackA = placePhase(rng, unplacedPackA, aiIds);

	const packB = copyPlacementsById(placedPackA, unplacedPackB);
	return { packA: placedPackA, packB, objectiveTypes };
}

function copyPlacementsById(
	placedPack: ContentPack,
	unplacedPack: ContentPack,
): ContentPack {
	const holderById = new Map<string, AiId | GridPosition>();
	for (const entity of placedPack.entities) {
		holderById.set(entity.id, entity.holder);
	}
	return {
		...unplacedPack,
		entities: unplacedPack.entities.map((entity) => ({
			...entity,
			holder: holderById.get(entity.id) ?? { ...UNPLACED },
		})),
		aiStarts: { ...placedPack.aiStarts },
	};
}
