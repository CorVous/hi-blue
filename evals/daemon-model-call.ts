import type { PreparedDaemonTurn } from "../src/spa/game/daemon-turn.js";
import type { RoundTurnResult } from "../src/spa/game/round-llm-provider.js";
import {
	type ChatCompletionResponse,
	EVAL_MODEL,
	evalRequestOptions,
	JSON_HEADERS,
	OPENROUTER_API_KEY,
	OPENROUTER_HEADERS,
	OPENROUTER_URL,
} from "./request-options.js";

export const EVAL_BASE_URL =
	process.env.EVAL_BASE_URL ?? "http://localhost:8787";

const DIRECT_OPENROUTER = process.env.EVAL_DIRECT_OPENROUTER === "1";

function postToModel(body: string): Promise<Response> {
	if (!DIRECT_OPENROUTER) {
		return fetch(`${EVAL_BASE_URL}/v1/chat/completions`, {
			method: "POST",
			headers: JSON_HEADERS,
			body,
		});
	}
	if (!OPENROUTER_API_KEY) {
		throw new Error(
			"EVAL_DIRECT_OPENROUTER=1 but OPENROUTER_API_KEY is not set in env",
		);
	}
	return fetch(OPENROUTER_URL, {
		method: "POST",
		headers: OPENROUTER_HEADERS,
		body,
	});
}

export async function callDaemonModel({
	messages,
	tools,
}: Pick<PreparedDaemonTurn, "messages" | "tools">): Promise<RoundTurnResult> {
	const resp = await postToModel(
		JSON.stringify({
			model: EVAL_MODEL,
			messages,
			tools,
			tool_choice: "auto",
			stream: false,
			...evalRequestOptions(),
		}),
	);

	if (!resp.ok) {
		const text = await resp.text();
		throw new Error(`Model request failed ${resp.status}: ${text}`);
	}

	const data: ChatCompletionResponse = await resp.json();
	const message = data.choices?.[0]?.message;
	const costUsd = data.usage?.cost;
	return {
		assistantText: message?.content ?? "",
		toolCalls: (message?.tool_calls ?? []).map((tc) => ({
			id: tc.id ?? "",
			name: tc.function.name,
			argumentsJson: tc.function.arguments,
		})),
		...(costUsd !== undefined ? { costUsd } : {}),
	};
}

export function responseLogSummary({
	assistantText,
	toolCalls,
}: Pick<RoundTurnResult, "assistantText" | "toolCalls">): string {
	const toolNames = toolCalls.map((tc) => tc.name).join(", ") || "—";
	return `text=${assistantText.length.toString().padStart(4)}ch  tools=[${toolNames}]`;
}
