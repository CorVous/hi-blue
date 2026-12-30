import { boundEntityId } from "./binding-prompt-builder.js";
import { carryPairs, interestingObjects } from "./pack-selectors.js";
import type {
	ContentPack,
	Objective,
	ObjectiveType,
	WorldEntity,
} from "./types.js";

function findOrThrow(
	entities: readonly WorldEntity[],
	id: string,
	role: string,
	source: string,
): WorldEntity {
	const entity = entities.find((e) => e.id === id);
	if (!entity) {
		throw new RangeError(
			`buildObjectiveRecords: ${role} "${id}" not found in ${source}`,
		);
	}
	return entity;
}

function buildObjectiveRecord(
	type: ObjectiveType,
	i: number,
	pack: ContentPack,
): Objective {
	const id = `obj-${i}`;
	const satisfactionState = "pending";
	const spaces = pack.entities.filter((e) => e.kind === "objective_space");

	switch (type) {
		case "carry": {
			const object = findOrThrow(
				carryPairs(pack).map((pair) => pair.object),
				boundEntityId(type, i, "obj"),
				"carry object",
				"pack.objectivePairs",
			);
			const space = findOrThrow(
				spaces,
				boundEntityId(type, i, "space"),
				"carry space",
				"pack.objectivePairs",
			);
			return {
				id,
				kind: type,
				description: `Bring the ${object.name} to the ${space.name}`,
				satisfactionState,
				objectId: object.id,
				spaceId: space.id,
			};
		}
		case "use_item": {
			const item = findOrThrow(
				interestingObjects(pack),
				boundEntityId(type, i, "item"),
				"use_item item",
				"pack.interestingObjects",
			);
			return {
				id,
				kind: type,
				description: `Use the ${item.name}`,
				satisfactionState,
				itemId: item.id,
			};
		}
		case "use_space":
		case "convergence": {
			const space = findOrThrow(
				spaces,
				boundEntityId(type, i, "space"),
				`${type} space`,
				"pack.objectivePairs or pack.boundSpaces",
			);
			const verb = type === "use_space" ? "Use" : "Converge on";
			return {
				id,
				kind: type,
				description: `${verb} the ${space.name}`,
				satisfactionState,
				spaceId: space.id,
			};
		}
	}
}

export function buildObjectiveRecords(
	types: ObjectiveType[],
	pack: ContentPack,
): Objective[] {
	return types.map((type, i) => buildObjectiveRecord(type, i, pack));
}
