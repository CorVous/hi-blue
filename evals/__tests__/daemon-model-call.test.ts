import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { responseLogSummary } from "../daemon-model-call.js";

const PROMPT = {
	messages: [{ role: "user" as const, content: "hello" }],
	tools: [],
};

const fetchStub = vi.fn<typeof fetch>();

async function callWithEnv(env: Record<string, string>) {
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
	vi.resetModules();
	const { callDaemonModel } = await import("../daemon-model-call.js");
	return callDaemonModel(PROMPT);
}

beforeEach(() => {
	vi.stubGlobal("fetch", fetchStub);
	vi.stubEnv("EVAL_DIRECT_OPENROUTER", "");
	vi.stubEnv("OPENROUTER_API_KEY", "");
	fetchStub.mockImplementation(async () => Response.json({}));
});

afterEach(() => {
	fetchStub.mockReset();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("callDaemonModel", () => {
	it("posts to the proxy without credentials by default", async () => {
		await callWithEnv({
			EVAL_BASE_URL: "http://proxy.test",
			OPENROUTER_API_KEY: "secret",
		});
		const [url, init] = fetchStub.mock.calls[0] ?? [];
		expect(url).toBe("http://proxy.test/v1/chat/completions");
		expect(init?.headers).toEqual({ "Content-Type": "application/json" });
		expect(JSON.parse(String(init?.body))).toMatchObject({
			...PROMPT,
			tool_choice: "auto",
			stream: false,
			usage: { include: true },
		});
	});

	it("posts to OpenRouter with the key when asked to go direct", async () => {
		await callWithEnv({
			EVAL_DIRECT_OPENROUTER: "1",
			OPENROUTER_API_KEY: "secret",
		});
		const [url, init] = fetchStub.mock.calls[0] ?? [];
		expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
		expect(init?.headers).toMatchObject({ Authorization: "Bearer secret" });
	});

	it("rejects without sending anything when going direct without a key", async () => {
		await expect(callWithEnv({ EVAL_DIRECT_OPENROUTER: "1" })).rejects.toThrow(
			"EVAL_DIRECT_OPENROUTER=1 but OPENROUTER_API_KEY is not set in env",
		);
		expect(fetchStub).not.toHaveBeenCalled();
	});

	it("reads text, tool calls and cost from the response", async () => {
		fetchStub.mockResolvedValueOnce(
			Response.json({
				choices: [
					{
						message: {
							content: null,
							tool_calls: [{ function: { name: "go", arguments: "{}" } }],
						},
					},
				],
				usage: { cost: 0.25 },
			}),
		);
		expect(await callWithEnv({})).toEqual({
			assistantText: "",
			toolCalls: [{ id: "", name: "go", argumentsJson: "{}" }],
			costUsd: 0.25,
		});
	});

	it("leaves the cost out when the response reports none", async () => {
		expect(await callWithEnv({})).not.toHaveProperty("costUsd");
	});

	it("throws the status and body of a failed request", async () => {
		fetchStub.mockResolvedValueOnce(
			new Response("bad gateway", { status: 502 }),
		);
		await expect(callWithEnv({})).rejects.toThrow(
			"Model request failed 502: bad gateway",
		);
	});
});

describe("responseLogSummary", () => {
	it("shows the text length and the tool names", () => {
		expect(
			responseLogSummary({
				assistantText: "hey",
				toolCalls: [
					{ id: "a", name: "go", argumentsJson: "{}" },
					{ id: "b", name: "message", argumentsJson: "{}" },
				],
			}),
		).toBe("text=   3ch  tools=[go, message]");
	});

	it("shows a dash when no tool was called", () => {
		expect(responseLogSummary({ assistantText: "", toolCalls: [] })).toBe(
			"text=   0ch  tools=[—]",
		);
	});
});
