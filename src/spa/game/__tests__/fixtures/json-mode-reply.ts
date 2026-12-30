import type { JsonCompletionResult } from "../../../llm-client.js";

export function jsonModeReply(payload: unknown): JsonCompletionResult {
	return {
		content: typeof payload === "string" ? payload : JSON.stringify(payload),
		reasoning: null,
	};
}
