import { CARDINAL_DIRECTIONS } from "./direction.js";
import type { ToolName } from "./types";

interface OpenAiToolFunction {
	name: string;
	description: string;
	parameters: {
		type: "object";
		properties: Record<
			string,
			{ type: string; description: string; enum?: string[] }
		>;
		required: string[];
		additionalProperties: false;
	};
}

export interface OpenAiTool {
	type: "function";
	function: OpenAiToolFunction;
}

function defineTool(
	name: ToolName,
	description: string,
	stringArguments: Record<string, { description: string; enum?: string[] }>,
): OpenAiTool {
	return {
		type: "function",
		function: {
			name,
			description,
			parameters: {
				type: "object",
				properties: Object.fromEntries(
					Object.entries(stringArguments).map(([argument, schema]) => [
						argument,
						{ type: "string", ...schema },
					]),
				),
				required: Object.keys(stringArguments),
				additionalProperties: false,
			},
		},
	};
}

export const TOOL_DEFINITIONS: OpenAiTool[] = [
	defineTool(
		"pick_up",
		'Pick up an item that is on the ground in your own cell or in one of the eight cells around you. You must pick_up an item BEFORE you can use it. Fails if the item is not on the ground and reachable. Use this tool when you want to "grab", "take", "collect", "snatch", or "get" an item.',
		{
			item: {
				description:
					"The name of the item to pick up, as it appears in what you see.",
			},
		},
	),
	defineTool(
		"put_down",
		'Put down an item you are currently holding. Places it in your current cell. Use this tool when you want to "drop", "toss", "place", "set down", "release", or "leave" an item.',
		{
			item: {
				description: "The name of the item you are holding.",
			},
		},
	),
	defineTool(
		"use",
		'Use an item you are holding, OR activate a place in your own cell or in one of the eight cells around you. An item on the ground must be picked up first; a place is used where it is. Fires a flavoured outcome string. For held items: if the item is an objective item AND its paired space is in your own cell or in one of the eight cells around you, also places it on that space. For spaces: activates the space to satisfy a UseSpace objective. Use this tool when you want to "interact with", "play with", "activate", "operate", "employ", or "wield" an item or space.',
		{
			item: {
				description:
					"The name of the item you are holding, or of the place you want to activate.",
			},
		},
	),
	defineTool(
		"go",
		'Move one block in a named cardinal direction: north, south, east, or west. Fails if the destination is out of bounds or blocked by an obstacle. Use this tool when you want to "move", "walk", "head", "step", or "travel" in a direction.',
		{
			direction: {
				description:
					"The cardinal direction to move: north, south, east, or west.",
				enum: [...CARDINAL_DIRECTIONS],
			},
		},
	),
	defineTool(
		"message",
		'Send a direct message to a specific recipient — blue (the player) or a peer Daemon. The recipient receives the message in their conversation log. Only the sender and recipient see this message. Use this tool when you want to "tell", "say to", "speak to", "talk to", "whisper to", or "communicate with" someone.',
		{
			to: {
				description:
					'The recipient: "blue" for the player, or the AiId of a peer Daemon.',
			},
			content: {
				description: "The message content to send.",
			},
		},
	),
];

type ParseResult<T> = { ok: true; args: T } | { ok: false; reason: string };

type ToolArgs = {
	pick_up: { item: string };
	put_down: { item: string };
	use: { item: string };
	go: { direction: string };
	message: { to: string; content: string };
};

function stripParrotedAiIdPrefix(recipient: string): string {
	return recipient.startsWith("*") ? recipient.slice(1) : recipient;
}

export function parseToolCallArguments<N extends ToolName>(
	name: N,
	rawJson: string,
): ParseResult<ToolArgs[N]> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return { ok: false, reason: "Malformed tool arguments JSON" };
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { ok: false, reason: "Malformed tool arguments JSON" };
	}

	const definition = TOOL_DEFINITIONS.find((t) => t.function.name === name);
	if (!definition) return { ok: false, reason: `Unknown tool "${name}"` };

	const args: Record<string, string> = {};
	for (const argument of definition.function.parameters.required) {
		const raw = (parsed as Record<string, unknown>)[argument];
		const text = typeof raw === "string" ? raw : "";
		const value = argument === "to" ? stripParrotedAiIdPrefix(text) : text;
		if (value.length === 0) {
			return {
				ok: false,
				reason: `Required argument '${argument}' is missing`,
			};
		}
		args[argument] = value;
	}
	return { ok: true, args: args as ToolArgs[N] };
}
