import { streamCompletion } from "../llm-client.js";
import {
	type LifecyclePhase,
	lifecycleReporter,
	type OpenAiMessage,
	type RoundLLMProvider,
	type RoundTurnResult,
} from "./round-llm-provider.js";
import type { OpenAiTool } from "./tool-registry.js";

export class BrowserLLMProvider implements RoundLLMProvider {
	private readonly disableReasoning: boolean;

	constructor(opts: { disableReasoning?: boolean } = {}) {
		this.disableReasoning = opts.disableReasoning ?? false;
	}

	async streamRound(
		messages: OpenAiMessage[],
		tools: OpenAiTool[],
		onDelta?: (text: string) => void,
		daemonId?: string,
		onLifecycle?: (event: LifecyclePhase) => void,
	): Promise<RoundTurnResult> {
		const report = lifecycleReporter(daemonId, onLifecycle);
		try {
			const result: RoundTurnResult = { assistantText: "", toolCalls: [] };
			let firstTokenFired = false;

			report({ phase: "started" });

			await streamCompletion({
				messages,
				tools,
				onDelta: (text) => {
					result.assistantText += text;
					onDelta?.(text);
					if (!firstTokenFired) {
						firstTokenFired = true;
						report({ phase: "first-token" });
					}
				},
				onToolCall: (call) => {
					result.toolCalls.push(call);
				},
				onUsage: (usage) => {
					if (typeof usage.cost === "number") result.costUsd = usage.cost;
					if (typeof usage.prompt_tokens === "number") {
						result.promptTokens = usage.prompt_tokens;
					}
					if (typeof usage.completion_tokens === "number") {
						result.completionTokens = usage.completion_tokens;
					}
					if (typeof usage.cached_tokens === "number") {
						result.cachedPromptTokens = usage.cached_tokens;
					}
				},
				disableReasoning: this.disableReasoning,
			});

			report({ phase: "completed" });
			return result;
		} catch (error) {
			report({ phase: "errored", error });
			throw error;
		}
	}
}
