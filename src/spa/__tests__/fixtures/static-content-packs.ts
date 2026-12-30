import type { Mock } from "vitest";
import { ROW_AI_STARTS } from "../../game/__tests__/fixtures/make-game-state";
import type { ContentPack, ObjectiveType, WorldEntity } from "../../game/types";

export const STATIC_OBJECTIVE_TYPES: ObjectiveType[] = ["carry"];

const carryPairEntities = (
	objId: string,
	objName: string,
	objExamine: string,
	spaceId: string,
	spaceName: string,
	spaceExamine: string,
	objHolder = { row: 3, col: 3 },
	spaceHolder = { row: 4, col: 4 },
): WorldEntity[] => [
	{
		id: objId,
		kind: "objective_object",
		name: objName,
		examineDescription: objExamine,
		holder: objHolder,
		pairsWithSpaceId: spaceId,
	},
	{
		id: spaceId,
		kind: "objective_space",
		name: spaceName,
		examineDescription: spaceExamine,
		holder: spaceHolder,
	},
];

export const STATIC_CONTENT_PACK: ContentPack = {
	setting: "abandoned subway station",
	weather: "",
	timeOfDay: "",
	entities: carryPairEntities(
		"carry-0-obj",
		"cracked lantern",
		"A cracked lantern",
		"carry-0-space",
		"maintenance alcove",
		"A small alcove",
	),
	wallName: "tunnel wall",
	aiStarts: ROW_AI_STARTS,
};

export const STATIC_CONTENT_PACKS: ContentPack[] = [
	STATIC_CONTENT_PACK,
	{
		setting: "sun-baked salt flat",
		weather: "",
		timeOfDay: "",
		entities: carryPairEntities(
			"phase2_obj",
			"rusted compass",
			"A rusted compass",
			"phase2_space",
			"survey marker",
			"A survey marker",
		),
		wallName: "salt flat boundary",
		aiStarts: ROW_AI_STARTS,
	},
	{
		setting: "forgotten laboratory",
		weather: "",
		timeOfDay: "",
		entities: carryPairEntities(
			"phase3_obj",
			"sealed vial",
			"A sealed vial",
			"phase3_space",
			"sample rack",
			"A sample rack",
		),
		wallName: "laboratory bulkhead",
		aiStarts: ROW_AI_STARTS,
	},
];

export const STATIC_DUAL_PACKS = {
	packA: STATIC_CONTENT_PACK,
	packB: STATIC_CONTENT_PACK,
	objectiveTypes: STATIC_OBJECTIVE_TYPES,
};

export const STATIC_GENERATED_PACKS = {
	packsA: [STATIC_CONTENT_PACK],
	packsB: [STATIC_CONTENT_PACK],
	objectiveTypes: STATIC_OBJECTIVE_TYPES,
};

export function holdContentPacks(generateDualContentPacks: Mock): () => void {
	let release: () => void = () => undefined;
	generateDualContentPacks.mockReturnValue(
		new Promise((resolve) => {
			release = () => resolve(STATIC_DUAL_PACKS);
		}),
	);
	return release;
}
