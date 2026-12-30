import { pickFrom } from "./shuffle.js";
import { OBJECTIVE_TYPES, type ObjectiveType } from "./types.js";

export function rollObjectiveTypes(
	rng: () => number,
	count: number,
): ObjectiveType[] {
	if (count < 0) {
		throw new RangeError(
			`rollObjectiveTypes: count must be >= 0, got ${count}`,
		);
	}
	return Array.from({ length: count }, () => pickFrom(rng, OBJECTIVE_TYPES));
}
