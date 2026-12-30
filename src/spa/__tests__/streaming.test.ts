import { describe, expect, it, vi } from "vitest";
import { UpstreamErrorBodyError } from "../llm-errors.js";
import type { ToolCallResult, UsageInfo } from "../streaming.js";
import { parseSSEStream } from "../streaming.js";
import {
	contentEvent,
	makeSSEStream,
	reasoningEvent,
	SSE_DONE,
	sseEvent,
	toolCallsEvent,
} from "./fixtures/sse";

async function collect(chunks: string[]) {
	const deltas: string[] = [];
	const calls: ToolCallResult[] = [];
	const usages: UsageInfo[] = [];
	await parseSSEStream(
		makeSSEStream(chunks),
		(text) => deltas.push(text),
		undefined,
		(call) => calls.push(call),
		(usage) => usages.push(usage),
	);
	return { deltas, calls, usages };
}

const PROVIDER_DISCONNECTED = { code: 502, message: "Provider disconnected" };

describe("parseSSEStream", () => {
	it("emits deltas in order", async () => {
		const sseData = [
			contentEvent("Hello"),
			contentEvent(" world"),
			SSE_DONE,
		].join("");

		const { deltas } = await collect([sseData]);

		expect(deltas).toEqual(["Hello", " world"]);
	});

	it("handles SSE events split across chunk boundaries", async () => {
		const fullEvent =
			sseEvent({ choices: [{ delta: { content: "split" } }] }) + SSE_DONE;
		const midpoint = Math.floor(fullEvent.length / 2);
		const chunk1 = fullEvent.slice(0, midpoint);
		const chunk2 = fullEvent.slice(midpoint);

		const { deltas } = await collect([chunk1, chunk2]);

		expect(deltas).toEqual(["split"]);
	});

	it("ignores usage-only chunks without choices[0].delta.content", async () => {
		const usageChunk = sseEvent({
			choices: [],
			usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
		});

		const onDelta = vi.fn();
		await parseSSEStream(makeSSEStream([usageChunk + SSE_DONE]), onDelta);

		expect(onDelta).not.toHaveBeenCalled();
	});

	it("surfaces cached_tokens from OpenAI-spec prompt_tokens_details", async () => {
		const usageChunk = sseEvent({
			choices: [],
			usage: {
				prompt_tokens: 1200,
				completion_tokens: 80,
				prompt_tokens_details: { cached_tokens: 900 },
				cost: 0.000123,
			},
		});

		const { usages } = await collect([usageChunk + SSE_DONE]);

		expect(usages).toHaveLength(1);
		expect(usages[0]).toMatchObject({
			cost: 0.000123,
			prompt_tokens: 1200,
			completion_tokens: 80,
			cached_tokens: 900,
		});
	});

	it("falls back to cache_read_input_tokens when prompt_tokens_details is absent", async () => {
		const usageChunk = sseEvent({
			choices: [],
			usage: {
				prompt_tokens: 500,
				completion_tokens: 50,
				cache_read_input_tokens: 400,
			},
		});

		const { usages } = await collect([usageChunk + SSE_DONE]);

		expect(usages[0]?.cached_tokens).toBe(400);
	});

	it("omits cached_tokens when neither field is present", async () => {
		const usageChunk = sseEvent({
			choices: [],
			usage: { prompt_tokens: 100, completion_tokens: 20 },
		});

		const { usages } = await collect([usageChunk + SSE_DONE]);

		expect(usages[0]?.cached_tokens).toBeUndefined();
		expect(usages[0]?.prompt_tokens).toBe(100);
	});

	it("[DONE] terminates stream without emitting", async () => {
		const sseData = SSE_DONE;

		const onDelta = vi.fn();
		await parseSSEStream(makeSSEStream([sseData]), onDelta);

		expect(onDelta).not.toHaveBeenCalled();
	});

	it("invokes onReasoning for delta.reasoning chunks and not onDelta", async () => {
		const reasoningChunk1 = reasoningEvent("let me think");
		const reasoningChunk2 = reasoningEvent(" about this");
		const contentChunk = contentEvent("answer");
		const doneChunk = SSE_DONE;

		const sseData =
			reasoningChunk1 + reasoningChunk2 + contentChunk + doneChunk;

		const onDelta = vi.fn();
		const onReasoning = vi.fn();
		await parseSSEStream(makeSSEStream([sseData]), onDelta, onReasoning);

		expect(onReasoning).toHaveBeenCalledTimes(2);
		expect(onReasoning).toHaveBeenNthCalledWith(1, "let me think");
		expect(onReasoning).toHaveBeenNthCalledWith(2, " about this");
		expect(onDelta).toHaveBeenCalledTimes(1);
		expect(onDelta).toHaveBeenCalledWith("answer");
	});

	it("works without onReasoning — reasoning chunks are silently ignored", async () => {
		const reasoningChunk = reasoningEvent("internal thought");
		const contentChunk = contentEvent("hi");
		const doneChunk = SSE_DONE;

		const sseData = reasoningChunk + contentChunk + doneChunk;

		const onDelta = vi.fn();
		await parseSSEStream(makeSSEStream([sseData]), onDelta);

		expect(onDelta).toHaveBeenCalledTimes(1);
		expect(onDelta).toHaveBeenCalledWith("hi");
	});
});

describe("parseSSEStream — tool_call delta assembly", () => {
	it("assembles a single tool call across three SSE chunks", async () => {
		const chunk1 = toolCallsEvent([
			{
				index: 0,
				id: "call_abc",
				type: "function",
				function: { name: "pick_up", arguments: "" },
			},
		]);
		const chunk2 = toolCallsEvent([
			{ index: 0, function: { arguments: '{"item' } },
		]);
		const chunk3 =
			toolCallsEvent(
				[{ index: 0, function: { arguments: '":"flower"}' } }],
				"tool_calls",
			) + SSE_DONE;

		const { calls } = await collect([chunk1, chunk2, chunk3]);

		expect(calls).toHaveLength(1);
		expect(calls[0]?.id).toBe("call_abc");
		expect(calls[0]?.name).toBe("pick_up");
		expect(calls[0]?.argumentsJson).toBe('{"item":"flower"}');
	});

	it("assembles two distinct tool calls (index:0 and index:1)", async () => {
		const chunk =
			toolCallsEvent(
				[
					{
						index: 0,
						id: "call_1",
						type: "function",
						function: { name: "pick_up", arguments: '{"item":"flower"}' },
					},
					{
						index: 1,
						id: "call_2",
						type: "function",
						function: { name: "put_down", arguments: '{"item":"key"}' },
					},
				],
				"tool_calls",
			) + SSE_DONE;

		const { calls } = await collect([chunk]);

		expect(calls).toHaveLength(2);
		expect(calls[0]?.name).toBe("pick_up");
		expect(calls[1]?.name).toBe("put_down");
	});

	it("content-only response does not invoke onToolCall", async () => {
		const sseData = contentEvent("hello") + SSE_DONE;

		const onToolCall = vi.fn();
		await parseSSEStream(
			makeSSEStream([sseData]),
			vi.fn(),
			undefined,
			onToolCall,
		);

		expect(onToolCall).not.toHaveBeenCalled();
	});

	it("content + tool_call response invokes both onDelta and onToolCall", async () => {
		const sseData =
			contentEvent("I'll pick it up") +
			toolCallsEvent(
				[
					{
						index: 0,
						id: "call_x",
						type: "function",
						function: { name: "pick_up", arguments: '{"item":"flower"}' },
					},
				],
				"tool_calls",
			) +
			SSE_DONE;

		const { deltas, calls } = await collect([sseData]);

		expect(deltas).toEqual(["I'll pick it up"]);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.name).toBe("pick_up");
	});

	it("finish_reason:tool_calls flushes a partial (incomplete arguments) call", async () => {
		const sseData =
			toolCallsEvent(
				[
					{
						index: 0,
						id: "call_y",
						type: "function",
						function: { name: "use", arguments: '{"item":"wand"}' },
					},
				],
				"tool_calls",
			) + SSE_DONE;

		const { calls } = await collect([sseData]);

		expect(calls).toHaveLength(1);
		expect(calls[0]?.name).toBe("use");
		expect(calls[0]?.argumentsJson).toBe('{"item":"wand"}');
	});

	it("[DONE] flushes assembled tool calls even without finish_reason:tool_calls", async () => {
		const sseData =
			toolCallsEvent([
				{
					index: 0,
					id: "call_z",
					type: "function",
					function: {
						name: "put_down",
						arguments: '{"item":"key"}',
					},
				},
			]) + SSE_DONE;

		const { calls } = await collect([sseData]);

		expect(calls).toHaveLength(1);
		expect(calls[0]?.name).toBe("put_down");
	});

	it("parses a final event that ends without a blank line when the stream closes", async () => {
		const { deltas } = await collect([
			contentEvent("first"),
			contentEvent("last").trimEnd(),
		]);

		expect(deltas).toEqual(["first", "last"]);
	});

	function toolCallChunks(finishReason: string | null): string[] {
		return [
			toolCallsEvent([
				{
					index: 0,
					id: "call_1",
					function: { name: "message", arguments: '{"to":' },
				},
			]),
			toolCallsEvent(
				[{ index: 0, function: { arguments: '"blue"}' } }],
				finishReason,
			),
		];
	}

	it("flushes accumulated tool calls when the stream closes after finish_reason stop without [DONE]", async () => {
		const { calls: toolCalls } = await collect(toolCallChunks("stop"));

		expect(toolCalls).toEqual([
			{ id: "call_1", name: "message", argumentsJson: '{"to":"blue"}' },
		]);
	});

	it("drops accumulated tool calls when the stream closes without [DONE] or any finish_reason", async () => {
		const { calls: toolCalls } = await collect(toolCallChunks(null));

		expect(toolCalls).toEqual([]);
	});

	it("splits events delimited by CRLF, including a CR and LF that arrive in separate chunks", async () => {
		const first = contentEvent("crlf").trimEnd();
		const second = contentEvent("split").trimEnd();
		const { deltas } = await collect([
			`${first}\r\n\r`,
			`\n${second}\r\n\r\n`,
			"data: [DONE]\r\n\r\n",
		]);

		expect(deltas).toEqual(["crlf", "split"]);
	});

	it("splits events delimited by bare CR", async () => {
		const { deltas } = await collect([
			`${contentEvent("cr").trimEnd()}\r\r`,
			"data: [DONE]\r\r",
		]);

		expect(deltas).toEqual(["cr"]);
	});
});

describe("parseSSEStream — mid-stream upstream errors", () => {
	it("throws UpstreamErrorBodyError when an error object arrives before any content or tool call", async () => {
		const sseData = [
			reasoningEvent("hmm"),
			sseEvent({
				error: PROVIDER_DISCONNECTED,
				choices: [{ delta: { content: "" }, finish_reason: "error" }],
			}),
			SSE_DONE,
		].join("");

		const error = await parseSSEStream(
			makeSSEStream([sseData]),
			() => {},
		).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(UpstreamErrorBodyError);
		expect((error as UpstreamErrorBodyError).upstreamMessage).toBe(
			"Provider disconnected",
		);
		expect((error as UpstreamErrorBodyError).upstreamCode).toBe("502");
	});

	it("reports the usage carried by an error chunk before throwing", async () => {
		const sseData = sseEvent({
			error: PROVIDER_DISCONNECTED,
			choices: [{ delta: {}, finish_reason: "error" }],
			usage: { cost: 0.0042, prompt_tokens: 900, completion_tokens: 0 },
		});

		const usages: UsageInfo[] = [];
		await expect(
			parseSSEStream(
				makeSSEStream([sseData]),
				() => {},
				undefined,
				undefined,
				(usage) => usages.push(usage),
			),
		).rejects.toBeInstanceOf(UpstreamErrorBodyError);

		expect(usages).toHaveLength(1);
		expect(usages[0]?.cost).toBe(0.0042);
	});

	it("ends the turn with the content received when an error object arrives after it", async () => {
		const sseData = [
			contentEvent("Hel"),
			sseEvent({
				error: PROVIDER_DISCONNECTED,
				choices: [{ delta: { content: "" }, finish_reason: "error" }],
				usage: { cost: 0.001 },
			}),
			contentEvent("ignored"),
			SSE_DONE,
		].join("");

		const { deltas, usages } = await collect([sseData]);

		expect(deltas).toEqual(["Hel"]);
		expect(usages.map((usage) => usage.cost)).toEqual([0.001]);
	});

	it("flushes the tool calls received when an error object arrives after them", async () => {
		const sseData = [
			toolCallsEvent([
				{
					index: 0,
					id: "call_1",
					function: {
						name: "message",
						arguments: '{"to":"blue","content":"hi"}',
					},
				},
			]),
			sseEvent({
				error: PROVIDER_DISCONNECTED,
				choices: [{ delta: {}, finish_reason: "error" }],
			}),
		].join("");

		const { calls } = await collect([sseData]);

		expect(calls).toEqual([
			{
				id: "call_1",
				name: "message",
				argumentsJson: '{"to":"blue","content":"hi"}',
			},
		]);
	});

	it("does not throw for finish_reason error without an error object", async () => {
		const sseData =
			sseEvent({
				choices: [{ delta: {}, finish_reason: "error" }],
			}) + SSE_DONE;

		const { deltas } = await collect([sseData]);

		expect(deltas).toEqual([]);
	});

	it("still drops malformed JSON chunks without throwing", async () => {
		const sseData = `data: {not json\n\n${contentEvent("ok")}${SSE_DONE}`;

		const { deltas } = await collect([sseData]);

		expect(deltas).toEqual(["ok"]);
	});
});
