import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOL_DEFINITIONS } from "../game/tool-registry.js";
import {
	CapHitError,
	chatCompletionJson,
	HttpStatusError,
	isRetryPointless,
	type OpenAiMessage,
	parseCapHitFromResponse,
	resolveLLMTarget,
	streamCompletion,
	UpstreamErrorBodyError,
} from "../llm-client.js";
import {
	contentEvent,
	okStreamResponse,
	reasoningEvent,
	SSE_DONE,
	toolCallsEvent,
} from "./fixtures/sse";

const WORKER_COMPLETIONS_URL = "http://localhost:8787/v1/chat/completions";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

const HELLO: OpenAiMessage[] = [{ role: "user", content: "hello" }];

function stubStoredKey(key: string | null): void {
	vi.stubGlobal("localStorage", { getItem: vi.fn().mockReturnValue(key) });
}

function stubFetch(response: Response) {
	const mockFetch = vi.fn<typeof fetch>(async () => response.clone());
	vi.stubGlobal("fetch", mockFetch);
	return mockFetch;
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
	return new Response(JSON.stringify(body), init);
}

async function streamedRequest(
	opts: Partial<Parameters<typeof streamCompletion>[0]> = {},
	chunks: string[] = [SSE_DONE],
) {
	const mockFetch = stubFetch(okStreamResponse(chunks));
	await streamCompletion({ messages: HELLO, onDelta: vi.fn(), ...opts });
	const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
	return { url, init, body: JSON.parse(init.body as string) };
}

function failedJsonCompletion(): Promise<unknown> {
	return chatCompletionJson({ messages: HELLO }).catch((err: unknown) => err);
}

function make429Response(
	body: unknown,
	retryAfter: string | null = null,
): Response {
	return {
		ok: false,
		status: 429,
		statusText: "Too Many Requests",
		headers: {
			get: (name: string) =>
				name.toLowerCase() === "retry-after" ? retryAfter : null,
		},
		json: () => Promise.resolve(body),
	} as unknown as Response;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("resolveLLMTarget", () => {
	it("returns OpenRouter URL and Bearer header when key present", () => {
		stubStoredKey("sk-test-key");

		const { url, headers } = resolveLLMTarget();

		expect(url).toBe(OPENROUTER_URL);
		expect(headers.Authorization).toBe("Bearer sk-test-key");
		expect(headers["Content-Type"]).toBe("application/json");
	});

	it("returns Worker URL and no Authorization header when key absent", () => {
		stubStoredKey(null);

		const { url, headers } = resolveLLMTarget();

		expect(url).toBe(WORKER_COMPLETIONS_URL);
		expect(headers).not.toHaveProperty("Authorization");
		expect(headers["Content-Type"]).toBe("application/json");
	});

	it("treats empty-string key as absent (falls back to free-tier)", () => {
		stubStoredKey("");

		const { url, headers } = resolveLLMTarget();

		expect(url).toBe(WORKER_COMPLETIONS_URL);
		expect(headers).not.toHaveProperty("Authorization");
	});

	it("falls back to free-tier when localStorage.getItem throws (no exception)", () => {
		vi.stubGlobal("localStorage", {
			getItem: vi.fn().mockImplementation(() => {
				throw new Error("SecurityError: access denied");
			}),
		});

		let result: ReturnType<typeof resolveLLMTarget> | undefined;
		expect(() => {
			result = resolveLLMTarget();
		}).not.toThrow();

		expect(result?.url).toBe(WORKER_COMPLETIONS_URL);
		expect(result?.headers).not.toHaveProperty("Authorization");
	});
});

describe("parseCapHitFromResponse", () => {
	it("returns null for non-429 response", async () => {
		const response = {
			status: 200,
			headers: { get: () => null },
		} as unknown as Response;
		await expect(parseCapHitFromResponse(response)).resolves.toBeNull();
	});

	it("returns CapHitError with per-ip-daily reason", async () => {
		const response = make429Response({
			error: {
				message: "daily cap hit",
				type: "rate_limit_exceeded",
				code: "per-ip-daily",
			},
		});
		const err = await parseCapHitFromResponse(response);
		expect(err).toBeInstanceOf(CapHitError);
		expect(err?.reason).toBe("per-ip-daily");
		expect(err?.message).toBe("daily cap hit");
		expect(err?.status).toBe(429);
		expect(err?.retryAfterSec).toBeNull();
	});

	it("returns CapHitError with global-daily reason", async () => {
		const response = make429Response({
			error: {
				message: "global cap hit",
				type: "rate_limit_exceeded",
				code: "global-daily",
			},
		});
		const err = await parseCapHitFromResponse(response);
		expect(err).toBeInstanceOf(CapHitError);
		expect(err?.reason).toBe("global-daily");
	});

	it("parses Retry-After header into retryAfterSec", async () => {
		const response = make429Response(
			{
				error: {
					message: "cap hit",
					type: "rate_limit_exceeded",
					code: "per-ip-daily",
				},
			},
			"3600",
		);
		const err = await parseCapHitFromResponse(response);
		expect(err?.retryAfterSec).toBe(3600);
	});

	it("returns null for a 429 whose body is malformed JSON", async () => {
		const response: Response = {
			ok: false,
			status: 429,
			statusText: "Too Many Requests",
			headers: { get: () => null },
			json: () => Promise.reject(new SyntaxError("bad json")),
		} as unknown as Response;
		await expect(parseCapHitFromResponse(response)).resolves.toBeNull();
	});

	it("returns null for a 429 whose body lacks the rate_limit_exceeded type", async () => {
		const response = make429Response({ error: { type: "other_error" } });
		await expect(parseCapHitFromResponse(response)).resolves.toBeNull();
	});

	it("returns null for a 429 whose body has no error field", async () => {
		const response = make429Response({ message: "too many requests" });
		await expect(parseCapHitFromResponse(response)).resolves.toBeNull();
	});

	it("returns null for an upstream provider 429 passed through by the proxy", async () => {
		const response = make429Response(
			{ error: { message: "Provider rate limited", code: 429 } },
			"7",
		);
		await expect(parseCapHitFromResponse(response)).resolves.toBeNull();
	});

	it("returns null for a rate_limit_exceeded 429 with an unrecognised code", async () => {
		const response = make429Response({
			error: { type: "rate_limit_exceeded", code: "something-else" },
		});
		await expect(parseCapHitFromResponse(response)).resolves.toBeNull();
	});
});

describe("chatCompletionJson — non-cap 429", () => {
	it("throws a retryable HttpStatusError carrying the upstream message rather than CapHitError", async () => {
		stubFetch(
			jsonResponse(
				{ error: { message: "Provider rate limited" } },
				{
					status: 429,
					statusText: "Too Many Requests",
					headers: { "Content-Type": "application/json" },
				},
			),
		);

		const error = await failedJsonCompletion();

		expect(error).toBeInstanceOf(HttpStatusError);
		expect(error).not.toBeInstanceOf(CapHitError);
		expect(isRetryPointless(error)).toBe(false);
		expect((error as HttpStatusError).status).toBe(429);
		expect((error as HttpStatusError).upstreamMessage).toBe(
			"Provider rate limited",
		);
		expect((error as Error).message).toBe(
			"HTTP 429: Too Many Requests — Provider rate limited",
		);
	});
});

describe("chatCompletionJson — HTTP errors", () => {
	function stubErrorResponse(
		status: number,
		body: unknown,
		headers: Record<string, string> = {},
	): void {
		stubFetch(
			jsonResponse(body, {
				status,
				headers: { "Content-Type": "application/json", ...headers },
			}),
		);
	}

	it.each([
		400, 401, 402, 403,
	])("a %i keeps OpenRouter's error message and is marked not worth retrying", async (status) => {
		stubErrorResponse(status, {
			error: { message: "No auth credentials found", code: status },
		});

		const error = await failedJsonCompletion();

		expect(error).toBeInstanceOf(HttpStatusError);
		expect((error as HttpStatusError).status).toBe(status);
		expect((error as HttpStatusError).upstreamMessage).toBe(
			"No auth credentials found",
		);
		expect((error as Error).message).toContain("No auth credentials found");
		expect(isRetryPointless(error)).toBe(true);
	});

	it("a 5xx without a JSON body keeps the bare status line and stays retryable", async () => {
		stubFetch(
			new Response("<html>bad gateway</html>", {
				status: 502,
				statusText: "Bad Gateway",
			}),
		);

		const error = await failedJsonCompletion();

		expect(error).toBeInstanceOf(HttpStatusError);
		expect((error as HttpStatusError).upstreamMessage).toBeNull();
		expect((error as Error).message).toBe("HTTP 502: Bad Gateway");
		expect(isRetryPointless(error)).toBe(false);
	});

	it("reads Retry-After seconds into retryAfterSec", async () => {
		stubErrorResponse(
			429,
			{ error: { message: "Provider rate limited" } },
			{ "Retry-After": "7" },
		);

		const error = await failedJsonCompletion();

		expect((error as HttpStatusError).retryAfterSec).toBe(7);
	});
});

describe("abort signals", () => {
	it("chatCompletionJson hands its signal to fetch", async () => {
		const mockFetch = vi.fn().mockResolvedValue(
			jsonResponse(
				{ choices: [{ message: { content: "{}" } }] },
				{
					status: 200,
				},
			),
		);
		vi.stubGlobal("fetch", mockFetch);
		const controller = new AbortController();

		await chatCompletionJson({
			messages: HELLO,
			signal: controller.signal,
		});

		expect(mockFetch.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
	});

	it("streamCompletion hands its signal to fetch", async () => {
		const mockFetch = stubFetch(okStreamResponse([SSE_DONE]));
		const controller = new AbortController();

		await streamCompletion({
			messages: HELLO,
			signal: controller.signal,
			onDelta: () => {},
		});

		expect(mockFetch.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
	});
});

describe("streamCompletion — tools field", () => {
	it("includes tools and tool_choice:auto in the request body when tools are provided", async () => {
		stubStoredKey(null);

		const { body } = await streamedRequest({ tools: TOOL_DEFINITIONS });
		expect(body.tools).toEqual(TOOL_DEFINITIONS);
		expect(body.tool_choice).toBe("auto");
	});

	it("omits tools and tool_choice when no tools are provided", async () => {
		stubStoredKey(null);

		const { body } = await streamedRequest();
		expect(body).not.toHaveProperty("tools");
		expect(body).not.toHaveProperty("tool_choice");
	});

	it("omits tools and tool_choice when an empty tools array is provided", async () => {
		stubStoredKey(null);

		const { body } = await streamedRequest({ tools: [] });
		expect(body).not.toHaveProperty("tools");
		expect(body).not.toHaveProperty("tool_choice");
	});

	it("BYOK path sends tools identically to the worker-proxy path", async () => {
		stubStoredKey(null);
		const { body: bodyWorker } = await streamedRequest({
			tools: TOOL_DEFINITIONS,
		});
		stubStoredKey("sk-byok-key");
		const { body: bodyByok } = await streamedRequest({
			tools: TOOL_DEFINITIONS,
		});

		expect(bodyWorker.tools).toEqual(TOOL_DEFINITIONS);
		expect(bodyByok.tools).toEqual(TOOL_DEFINITIONS);
		expect(bodyWorker.tool_choice).toBe("auto");
		expect(bodyByok.tool_choice).toBe("auto");
	});

	it("onToolCall is plumbed through when tool_calls are in the stream", async () => {
		const toolCallChunk =
			toolCallsEvent(
				[
					{
						index: 0,
						id: "call_test",
						type: "function",
						function: { name: "pick_up", arguments: '{"item":"flower"}' },
					},
				],
				"tool_calls",
			) + SSE_DONE;

		stubStoredKey(null);
		const onToolCall = vi.fn();
		await streamedRequest({ tools: TOOL_DEFINITIONS, onToolCall }, [
			toolCallChunk,
		]);

		expect(onToolCall).toHaveBeenCalledTimes(1);
		expect(onToolCall).toHaveBeenCalledWith({
			id: "call_test",
			name: "pick_up",
			argumentsJson: '{"item":"flower"}',
		});
	});
});

describe("streamCompletion", () => {
	it("forwards messages[] verbatim without prepending a placeholder", async () => {
		stubStoredKey(null);
		const customMessages = [
			{ role: "system" as const, content: "You are a custom assistant." },
			{ role: "user" as const, content: "hello" },
		];

		const { body } = await streamedRequest({ messages: customMessages });

		expect(body.messages).toEqual(customMessages);
	});

	it("POSTs to OpenRouter with Authorization when BYOK key is set", async () => {
		stubStoredKey("sk-byok-key");

		const { url, init } = await streamedRequest();
		expect(url).toBe(OPENROUTER_URL);
		expect((init.headers as Record<string, string>).Authorization).toBe(
			"Bearer sk-byok-key",
		);
	});

	it("forwards reasoning deltas to onReasoning callback", async () => {
		stubStoredKey(null);
		const onDelta = vi.fn();
		const onReasoning = vi.fn();
		await streamedRequest({ onDelta, onReasoning }, [
			reasoningEvent("internal thought") +
				contentEvent("final answer") +
				SSE_DONE,
		]);

		expect(onReasoning).toHaveBeenCalledTimes(1);
		expect(onReasoning).toHaveBeenCalledWith("internal thought");
		expect(onDelta).toHaveBeenCalledTimes(1);
		expect(onDelta).toHaveBeenCalledWith("final answer");
	});

	it("includes reasoning:{enabled:false} in the body when disableReasoning is set", async () => {
		stubStoredKey(null);

		const { body } = await streamedRequest({ disableReasoning: true });
		expect(body.reasoning).toEqual({ enabled: false });
	});

	it("omits the reasoning field when disableReasoning is unset", async () => {
		stubStoredKey(null);

		const { body } = await streamedRequest();
		expect(body).not.toHaveProperty("reasoning");
	});
});

describe("chatCompletionJson", () => {
	it("throws UpstreamErrorBodyError when 200 OK body contains { error: { message, code } }", async () => {
		stubFetch(
			jsonResponse({
				error: { message: "upstream stalled", code: "service_error" },
			}),
		);
		stubStoredKey(null);

		await expect(chatCompletionJson({ messages: HELLO })).rejects.toThrow(
			UpstreamErrorBodyError,
		);

		const err = await failedJsonCompletion();
		expect(err).toBeInstanceOf(UpstreamErrorBodyError);
		expect((err as UpstreamErrorBodyError).upstreamMessage).toBe(
			"upstream stalled",
		);
		expect((err as UpstreamErrorBodyError).upstreamCode).toBe("service_error");
	});

	it("throws UpstreamErrorBodyError when 200 OK body has error alongside choices", async () => {
		stubFetch(
			jsonResponse({
				error: { message: "partial failure", code: "partial" },
				choices: [{ message: { content: "response" } }],
			}),
		);
		stubStoredKey(null);

		const err = await failedJsonCompletion();
		expect(err).toBeInstanceOf(UpstreamErrorBodyError);
	});

	it("returns content normally when 200 OK with valid choices and no error", async () => {
		stubFetch(
			jsonResponse({
				choices: [{ message: { content: "valid response" } }],
			}),
		);
		stubStoredKey(null);

		const result = await chatCompletionJson({
			messages: HELLO,
		});
		expect(result.content).toBe("valid response");
	});

	it("preserves empty-body behavior when no error field present", async () => {
		stubFetch(jsonResponse({}));
		stubStoredKey(null);

		const result = await chatCompletionJson({
			messages: HELLO,
		});
		expect(result.content).toBeNull();
	});
});
