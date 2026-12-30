import { renderEntry } from "./conversation-log.js";
import type { AiContext } from "./prompt-builder.js";
import type { OpenAiMessage } from "./round-llm-provider.js";
import type { ConversationEntry, ToolRoundtripMessage } from "./types.js";

const SILENT_TURN = "You have received no messages.";

function storedToolCallId(
	entry: ConversationEntry,
	aiId: string,
): string | undefined {
	if (entry.kind === "tool-call") return entry.toolCallId;
	if (
		entry.kind === "message" &&
		entry.from === aiId &&
		entry.toolArgumentsJson
	) {
		return entry.toolCallId;
	}
	return undefined;
}

function uniqueReplayIds(
	log: readonly ConversationEntry[],
	aiId: string,
	priorToolRoundtrip: ToolRoundtripMessage | undefined,
): Map<ConversationEntry, string> {
	const reserved = new Set<string>();
	for (const entry of log) {
		const id = storedToolCallId(entry, aiId);
		if (id) reserved.add(id);
	}
	for (const tc of priorToolRoundtrip?.assistantToolCalls ?? []) {
		reserved.add(tc.id);
	}
	const replayIds = new Map<ConversationEntry, string>();
	const used = new Set<string>();
	log.forEach((entry, index) => {
		const stored = storedToolCallId(entry, aiId);
		if (stored === undefined) return;
		let id = stored;
		for (let attempt = 0; id === "" || used.has(id); attempt++) {
			id = `replay-${index}${attempt === 0 ? "" : `-${attempt}`}`;
			if (reserved.has(id)) id = "";
		}
		used.add(id);
		replayIds.set(entry, id);
	});
	return replayIds;
}

function replayedToolCall(
	id: string,
	name: string,
	argumentsJson: string,
	result: string,
): OpenAiMessage[] {
	return [
		{
			role: "assistant",
			content: null,
			tool_calls: [
				{ type: "function", id, function: { name, arguments: argumentsJson } },
			],
		},
		{ role: "tool", tool_call_id: id, content: result },
	];
}

function replayEntry(
	entry: ConversationEntry,
	replayId: string | undefined,
	ctx: AiContext,
): OpenAiMessage[] {
	if (entry.kind === "tool-call") {
		const result = entry.diskDelta
			? `${entry.result}\n\n<noticed>\n${entry.diskDelta}\n</noticed>`
			: entry.result;
		return replayedToolCall(
			replayId ?? entry.toolCallId,
			entry.toolName,
			entry.toolArgumentsJson,
			result,
		);
	}

	const content = renderEntry(entry, ctx.aiId, ctx.worldSnapshot.entities);
	if (entry.kind !== "message" || entry.from !== ctx.aiId) {
		return [{ role: "user", content }];
	}
	if (replayId !== undefined && entry.toolArgumentsJson) {
		return replayedToolCall(
			replayId,
			"message",
			entry.toolArgumentsJson,
			content,
		);
	}
	return [{ role: "assistant", content }];
}

export function buildOpenAiMessages(
	ctx: AiContext,
	priorToolRoundtrip?: ToolRoundtripMessage,
	currentRound?: number,
): OpenAiMessage[] {
	const sortedLog = [...ctx.conversationLog].sort((a, b) => a.round - b.round);
	const replayIds = uniqueReplayIds(sortedLog, ctx.aiId, priorToolRoundtrip);
	const messages: OpenAiMessage[] = [
		{ role: "system", content: ctx.toSystemPrompt() },
		...sortedLog.flatMap((entry) =>
			replayEntry(entry, replayIds.get(entry), ctx),
		),
	];

	if (priorToolRoundtrip && priorToolRoundtrip.assistantToolCalls.length > 0) {
		messages.push({
			role: "assistant",
			content: null,
			tool_calls: priorToolRoundtrip.assistantToolCalls.map((tc) => ({
				id: tc.id,
				type: "function" as const,
				function: { name: tc.name, arguments: tc.argumentsJson },
			})),
		});

		for (const result of priorToolRoundtrip.toolResults) {
			const content = result.success
				? result.description
				: `FAILED: ${result.description}${result.reason ? ` (${result.reason})` : ""}`;
			messages.push({
				role: "tool",
				tool_call_id: result.tool_call_id,
				content,
			});
		}
	}

	if (currentRound !== undefined) {
		const incomingThisRound = ctx.conversationLog.some(
			(e) =>
				e.kind === "message" && e.to === ctx.aiId && e.round === currentRound,
		);
		if (!incomingThisRound) {
			messages.push({ role: "user", content: SILENT_TURN });
		}
	}

	messages.push({ role: "user", content: ctx.toCurrentStateUserMessage() });

	return messages;
}
