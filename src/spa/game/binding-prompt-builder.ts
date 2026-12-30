import type { ObjectiveType } from "./types.js";

export interface BindingSkeleton {
	type: ObjectiveType;
	objectId?: string;
	spaceId?: string;
	itemId?: string;
}

export interface DualBindingPhase {
	settingA: string;
	settingB: string;
	theme: string;
	weatherA: string;
	weatherB: string;
	timeOfDayA: string;
	timeOfDayB: string;
	bindings: BindingSkeleton[];
	decoyIds: readonly [string, string];
	obstacleCount: number;
}

const BINDING_ID_STEM: Readonly<Record<ObjectiveType, string>> = {
	carry: "carry",
	use_space: "useSpace",
	use_item: "useItem",
	convergence: "convergence",
};

export function bindingId(type: ObjectiveType, index: number): string {
	return `${BINDING_ID_STEM[type]}-${index}`;
}

export function boundEntityId(
	type: ObjectiveType,
	index: number,
	part: "obj" | "space" | "item",
): string {
	return `${bindingId(type, index)}-${part}`;
}

export function mintSkeleton(type: ObjectiveType, i: number): BindingSkeleton {
	switch (type) {
		case "carry":
			return {
				type,
				objectId: boundEntityId(type, i, "obj"),
				spaceId: boundEntityId(type, i, "space"),
			};
		case "use_item":
			return { type, itemId: boundEntityId(type, i, "item") };
		case "use_space":
		case "convergence":
			return { type, spaceId: boundEntityId(type, i, "space") };
	}
}

export const DECOY_IDS = ["decoy-0", "decoy-1"] as const;

export function obstacleIds(count: number): string[] {
	return Array.from({ length: count }, (_, i) => `obstacle-${i}`);
}

const NAME_HINT = "<2-4 words>";
const USE_CUE_HINT = "<1-2 sentences; MUST contain a use-cue keyword>";
const USE_OUTCOME_HINT = "<1 stateless sentence>";
const DAEMON_POV_HINT = "<1 sentence; daemon POV; no {actor}>";
const WITNESS_POV_HINT = "<1 sentence; witness POV; no {actor}>";
const WORLD_POV_HINT = "<1 sentence; world third-person; no {actor}>";
const FIRST_PERSON_HINT = "<1 sentence; first-person; no {actor}>";

function bindingShape({ type, objectId, spaceId, itemId }: BindingSkeleton) {
	switch (type) {
		case "carry":
			return {
				type,
				object: {
					id: objectId,
					name: NAME_HINT,
					examineDescription:
						"<1-2 sentences; MUST mention the paired space by the name you write in this binding's space.name, never by its id>",
					useOutcome: USE_OUTCOME_HINT,
					placementFlavor: "<1 sentence; MUST contain literal {actor}>",
					proximityFlavor: DAEMON_POV_HINT,
				},
				space: {
					id: spaceId,
					name: NAME_HINT,
					examineDescription:
						"<1-2 sentences; MUST NOT contain any use-cue keyword>",
					proximityFlavor: DAEMON_POV_HINT,
				},
			};
		case "use_space":
			return {
				type,
				space: {
					id: spaceId,
					name: NAME_HINT,
					examineDescription: USE_CUE_HINT,
					proximityFlavor: DAEMON_POV_HINT,
					activationFlavor: WORLD_POV_HINT,
					satisfactionFlavor: WITNESS_POV_HINT,
					postExamineDescription: "<1-2 sentences>",
					postLookFlavor: "<1 sentence>",
				},
			};
		case "use_item":
			return {
				type,
				item: {
					id: itemId,
					name: NAME_HINT,
					examineDescription: USE_CUE_HINT,
					proximityFlavor: DAEMON_POV_HINT,
					useOutcome: USE_OUTCOME_HINT,
					activationFlavor: WORLD_POV_HINT,
					postExamineDescription: "<1-2 sentences; no {actor}>",
					postLookFlavor: "<1 sentence; no {actor}>",
				},
			};
		case "convergence":
			return {
				type,
				space: {
					id: spaceId,
					name: NAME_HINT,
					examineDescription:
						"<1-2 sentences; hint at shared-occupancy significance; MUST NOT contain use-cue keyword>",
					proximityFlavor: DAEMON_POV_HINT,
					convergenceTier1Flavor: WITNESS_POV_HINT,
					convergenceTier2Flavor: WITNESS_POV_HINT,
					convergenceTier1ActorFlavor: FIRST_PERSON_HINT,
					convergenceTier2ActorFlavor: FIRST_PERSON_HINT,
				},
			};
	}
}

function describeBinding(skeleton: BindingSkeleton, i: number): string {
	const shape = JSON.stringify(bindingShape(skeleton), null, 2);
	return `Binding ${i} (${skeleton.type}): use this exact JSON shape (as element ${i} of "bindings"):\n${shape}`;
}

function describeObstacles(count: number): string[] {
	if (count === 0) return [];
	return [
		``,
		`Obstacles (${count}):`,
		...obstacleIds(count).map(
			(id) =>
				`  obstacle id="${id}": name, examineDescription, shiftFlavor (no {actor})`,
		),
	];
}

export function buildDualBindingPrompt(phase: DualBindingPhase): string {
	return [
		`Generate a dual A/B content pack for:`,
		`  settingA="${phase.settingA}", weatherA="${phase.weatherA}", timeOfDayA="${phase.timeOfDayA}"`,
		`  settingB="${phase.settingB}", weatherB="${phase.weatherB}", timeOfDayB="${phase.timeOfDayB}"`,
		`  theme="${phase.theme}"`,
		``,
		`Entity bindings to author (use EXACTLY these IDs, same across A and B; only flavor/names differ):`,
		...phase.bindings.map(describeBinding),
		``,
		`Decoys (always exactly 2):`,
		...phase.decoyIds.map(
			(id) =>
				`  decoy id="${id}": name, examineDescription (MUST NOT contain use-cue), proximityFlavor, useOutcome`,
		),
		...describeObstacles(phase.obstacleCount),
		``,
		`Also generate per-setting: wallName.`,
		`settingA and settingB must reference the same entity IDs but use different names/flavors.`,
	].join("\n");
}
