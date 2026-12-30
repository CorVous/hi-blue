import { entityHandle } from "./available-tools.js";
import type { AiId, ConversationEntry, WorldEntity } from "./types.js";

export function substituteActor(raw: string, actorLabel: string): string {
	return raw.replace(/\{actor\}/g, actorLabel);
}

function correspondentLabel(id: AiId | "blue" | "sysadmin"): string {
	if (id === "blue") return "blue";
	if (id === "sysadmin") return "the Sysadmin";
	return `*${id}`;
}

function describeWitnessedEvent(
	event: Extract<ConversationEntry, { kind: "witnessed-event" }>,
	entities: WorldEntity[],
): string {
	const actor = `*${event.actor}`;
	const itemName = (): string => {
		if (!event.item) return "item";
		const entity = entities.find((e) => e.id === event.item);
		return entity ? entityHandle(entities, entity) : event.item;
	};
	switch (event.actionKind) {
		case "go":
			return `You watch ${actor} ${event.direction ? `walk ${event.direction}` : "move"}.`;
		case "pick_up":
			return `You watch ${actor} pick up the ${itemName()}.`;
		case "put_down":
			return event.placementFlavorRaw
				? substituteActor(event.placementFlavorRaw, actor)
				: `You watch ${actor} put down the ${itemName()}.`;
		case "use": {
			const flavor = event.placementFlavorRaw || event.useOutcome;
			return flavor
				? substituteActor(flavor, actor)
				: `You watch ${actor} use the ${itemName()}.`;
		}
	}
}

function describeEntry(
	entry: ConversationEntry,
	aiId: AiId,
	entities: WorldEntity[],
): string {
	switch (entry.kind) {
		case "message":
			return entry.to === aiId
				? `${correspondentLabel(entry.from)} dms you: ${entry.content}`
				: `you dm ${correspondentLabel(entry.to)}: ${entry.content}`;
		case "witnessed-event":
			return describeWitnessedEvent(entry, entities);
		case "action-failure":
			return `Your \`${entry.tool}\` action failed: ${entry.reason.replace(/\.$/, "")}.`;
		case "witnessed-obstacle-shift":
		case "witnessed-convergence":
			return entry.flavor;
		case "broadcast":
			return entry.content;
		case "tool-call":
			return `Your \`${entry.toolName}\` action ${entry.success ? "succeeded" : "failed"}: ${entry.result}`;
	}
}

export function renderEntry(
	entry: ConversationEntry,
	aiId: AiId,
	entities: WorldEntity[],
): string {
	return `[Round ${entry.round}] ${describeEntry(entry, aiId, entities)}`;
}
