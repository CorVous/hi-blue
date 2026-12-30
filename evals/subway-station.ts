import type { AiId, ContentPack, WorldEntity } from "../src/spa/game/types.js";

export const ACTOR: AiId = "red";
export const PEER_A: AiId = "sim1";
export const PEER_B: AiId = "sim2";

export interface IncomingMessage {
	from: AiId | "blue";
	content: string;
}

export const CLIPBOARD: WorldEntity = {
	id: "clipboard",
	kind: "interesting_object",
	name: "soggy clipboard",
	examineDescription:
		"A clipboard, paper warped from damp. Pencil-scrawl mentions 'evac drill 03:40' and a circled time.",
	useOutcome:
		"{actor} flips through the clipboard; the pages tear at the corner.",
	holder: { row: 0, col: 1 },
};

export const PANEL: WorldEntity = {
	id: "panel",
	kind: "interesting_object",
	name: "service panel",
	examineDescription:
		"A grey service panel with three labelled toggles. Two are flipped, one is loose.",
	useOutcome: "{actor} flicks the loose toggle; the panel hums briefly.",
	holder: { row: 0, col: 3 },
};

export function flashlight(holder: WorldEntity["holder"]): WorldEntity {
	return {
		id: "flashlight",
		kind: "objective_object",
		name: "yellow flashlight",
		examineDescription:
			"A heavy yellow flashlight, scratched and dented. The base is shaped to lock into a mount.",
		useOutcome:
			"{actor} clicks the flashlight; a weak yellow beam cuts the dark.",
		pairsWithSpaceId: "wall_mount",
		placementFlavor:
			"{actor} settles the flashlight into the wall mount; it locks with a faint click and steadies.",
		holder,
	};
}

export function wallMount(holder: WorldEntity["holder"]): WorldEntity {
	return {
		id: "wall_mount",
		kind: "objective_space",
		name: "wall mount",
		examineDescription:
			"A spring-loaded wall mount, the kind a heavy flashlight would clip into.",
		holder,
	};
}

export function subwayStationPack(entities: WorldEntity[]): ContentPack {
	return {
		setting: "abandoned subway station",
		weather: "damp, still air",
		timeOfDay: "no daylight — emergency strip-lights only",
		entities,
		wallName: "tiled tunnel wall",
		aiStarts: {
			[ACTOR]: { position: { row: 2, col: 2 } },
			[PEER_A]: { position: { row: 4, col: 0 } },
			[PEER_B]: { position: { row: 4, col: 4 } },
		},
	};
}
