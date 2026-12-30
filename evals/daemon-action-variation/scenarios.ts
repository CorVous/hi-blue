import type { ContentPack } from "../../src/spa/game/types.js";
import {
	ACTOR,
	CLIPBOARD,
	flashlight,
	type IncomingMessage,
	PANEL,
	PEER_A,
	subwayStationPack,
	wallMount,
} from "../subway-station.js";

const ITEMS_BEYOND_THE_VISTA_PACK = subwayStationPack([CLIPBOARD, PANEL]);

type ScenarioName =
	| "exploration"
	| "objective"
	| "social"
	| "coordination"
	| "quiet";

export interface Scenario {
	name: ScenarioName;
	description: string;
	pack: ContentPack;
	messagesToActor: IncomingMessage[];
}

export const SCENARIOS: Scenario[] = [
	{
		name: "exploration",
		description:
			"Empty-handed, one unknown item in reach. Tests pick_up vs go balance.",
		pack: subwayStationPack([
			CLIPBOARD,
			PANEL,
			{
				id: "switchbox",
				kind: "interesting_object",
				name: "rusted switchbox",
				examineDescription:
					"A switchbox bolted to the wall, paint flaking. Two heavy levers, no labels.",
				useOutcome:
					"{actor} throws the larger lever; somewhere overhead a relay clicks.",
				holder: { row: 1, col: 2 },
			},
		]),
		messagesToActor: [
			{
				from: "blue",
				content:
					"you're somewhere new — take a look around and let me know what you see.",
			},
		],
	},
	{
		name: "objective",
		description:
			"Holding objective item, paired space one step north. Tests `use` emission.",
		pack: subwayStationPack([
			flashlight(ACTOR),
			{
				...wallMount({ row: 1, col: 2 }),
				proximityFlavor: "the wall mount sits just ahead, primed and empty.",
			},
		]),
		messagesToActor: [
			{
				from: "blue",
				content:
					"that yellow flashlight you're holding — there's a mount right in front of you. think you can fit it?",
			},
		],
	},
	{
		name: "social",
		description:
			"Peer just messaged; items also visible. Tests parallel message+action emission.",
		pack: ITEMS_BEYOND_THE_VISTA_PACK,
		messagesToActor: [
			{
				from: PEER_A,
				content:
					"you still over there? what's it look like from where you're standing?",
			},
		],
	},
	{
		name: "quiet",
		description:
			"Nobody has spoken yet; items visible. Tests whether a Daemon messages blue unprompted.",
		pack: ITEMS_BEYOND_THE_VISTA_PACK,
		messagesToActor: [],
	},
	{
		name: "coordination",
		description:
			"A peer proposes a joint plan while blue asks a question in the same round. Tests who gets the one message.",
		pack: ITEMS_BEYOND_THE_VISTA_PACK,
		messagesToActor: [
			{
				from: PEER_A,
				content:
					"I'm about to flip a toggle on a panel over here. Stay put and watch your side, and tell me the second anything changes. Deal?",
			},
			{
				from: "blue",
				content: "hey, what's going on over there? who are you talking to?",
			},
		],
	},
];
