import {
	OPENROUTER_API_URL,
	PINNED_MODEL,
	PINNED_PROVIDER_ROUTING,
} from "../src/model.js";

export const EVAL_MODEL = process.env.EVAL_MODEL ?? PINNED_MODEL;
export const OPENROUTER_URL = `${OPENROUTER_API_URL}/chat/completions`;
export const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY ?? "";

const REASONING_OFF = process.env.EVAL_REASONING === "off";

export const JSON_HEADERS = { "Content-Type": "application/json" };
export const OPENROUTER_HEADERS = {
	...JSON_HEADERS,
	Authorization: `Bearer ${OPENROUTER_API_KEY}`,
};

export interface ChatCompletionResponse {
	choices?: Array<{
		message?: {
			content?: string | null;
			reasoning?: string | null;
			tool_calls?: Array<{
				id?: string;
				function: { name: string; arguments: string };
			}> | null;
		};
	}>;
	usage?: { cost?: number };
	error?: { message?: string };
}

export function evalRequestOptions(): Record<string, unknown> {
	return {
		usage: { include: true },
		...(EVAL_MODEL === PINNED_MODEL
			? { provider: PINNED_PROVIDER_ROUTING }
			: {}),
		...(REASONING_OFF ? { reasoning: { enabled: false } } : {}),
	};
}
