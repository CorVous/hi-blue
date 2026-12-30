import type { EmittedToolCall } from "../src/spa/game/daemon-turn.js";
import {
	CARDINAL_DIRECTIONS,
	type CardinalDirection,
} from "../src/spa/game/direction.js";
import type { AiId } from "../src/spa/game/types.js";

interface ToolCallDetail {
	name: string;
	direction?: CardinalDirection;
	recipient?: AiId | "blue";
	content?: string;
	item?: string;
	parseError?: boolean;
}

export function isCardinalDirection(
	value: unknown,
): value is CardinalDirection {
	return CARDINAL_DIRECTIONS.some((direction) => direction === value);
}

function stripParrotedHandleStar(handle: string): string {
	return handle.startsWith("*") ? handle.slice(1) : handle;
}

function parseArgumentsObject(
	argumentsJson: string,
): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(argumentsJson);
		return typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

export function parseToolCallDetail(tc: EmittedToolCall): ToolCallDetail {
	const detail: ToolCallDetail = { name: tc.name };
	const args = parseArgumentsObject(tc.argumentsJson);
	if (args === null) return { ...detail, parseError: true };

	if (isCardinalDirection(args.direction)) detail.direction = args.direction;

	switch (tc.name) {
		case "message":
			if (typeof args.to === "string" && args.to.length > 0) {
				detail.recipient = stripParrotedHandleStar(args.to);
			}
			if (typeof args.content === "string") detail.content = args.content;
			break;
		case "pick_up":
		case "put_down":
		case "use":
			if (typeof args.item === "string") detail.item = args.item;
			break;
	}
	return detail;
}
