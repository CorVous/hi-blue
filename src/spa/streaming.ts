import { asRecord, numberOr, stringOr } from "./json-narrowing.js";
import { UpstreamErrorBodyError } from "./llm-errors.js";

export interface ToolCallResult {
	id: string;
	name: string;
	argumentsJson: string;
}

export interface UsageInfo {
	cost?: number | undefined;
	total_tokens?: number | undefined;
	prompt_tokens?: number | undefined;
	completion_tokens?: number | undefined;
	cached_tokens?: number | undefined;
}

const SSE_EVENT_DELIMITER = "\n\n";
const LINE_BREAK_PATTERN = /\r\n?/g;

function parseChunkOrUndefined(data: string): unknown {
	try {
		return JSON.parse(data);
	} catch {
		return undefined;
	}
}

function upstreamErrorFromChunk(chunk: unknown): UpstreamErrorBodyError | null {
	const error = asRecord(asRecord(chunk)?.error);
	if (error === null) return null;
	const { code } = error;
	return new UpstreamErrorBodyError({
		upstreamMessage: stringOr(error.message, "stream finished with an error"),
		upstreamCode:
			typeof code === "string" || typeof code === "number"
				? String(code)
				: null,
	});
}

function usageFromChunk(chunk: unknown): UsageInfo | undefined {
	const usage = asRecord(asRecord(chunk)?.usage);
	if (usage === null) return undefined;
	const cachedFromOpenAi = asRecord(usage.prompt_tokens_details)?.cached_tokens;
	const cachedFromAnthropic = usage.cache_read_input_tokens;
	const info: UsageInfo = {
		cost: numberOr(usage.cost, undefined),
		total_tokens: numberOr(usage.total_tokens, undefined),
		prompt_tokens: numberOr(usage.prompt_tokens, undefined),
		completion_tokens: numberOr(usage.completion_tokens, undefined),
		cached_tokens: numberOr(
			cachedFromOpenAi,
			numberOr(cachedFromAnthropic, undefined),
		),
	};
	const reportsAnything = Object.values(info).some(
		(value) => value !== undefined,
	);
	return reportsAnything ? info : undefined;
}

export async function parseSSEStream(
	body: ReadableStream<Uint8Array>,
	onDelta: (text: string) => void,
	onReasoning?: (text: string) => void,
	onToolCall?: (call: ToolCallResult) => void,
	onUsage?: (usage: UsageInfo) => void,
): Promise<void> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	const toolCallsByIndex = new Map<number, ToolCallResult>();
	let finishReasonSeen = false;
	let receivedUsableOutput = false;

	function flushToolCalls(): void {
		if (!onToolCall) return;
		for (const call of toolCallsByIndex.values()) onToolCall(call);
		toolCallsByIndex.clear();
	}

	function accumulateToolCall(toolCallDelta: unknown): void {
		const fragment = asRecord(toolCallDelta);
		if (typeof fragment?.index !== "number") return;
		receivedUsableOutput = true;
		const fn = asRecord(fragment.function);
		const soFar = toolCallsByIndex.get(fragment.index);
		toolCallsByIndex.set(fragment.index, {
			id: stringOr(fragment.id, "") || (soFar?.id ?? ""),
			name: stringOr(fn?.name, "") || (soFar?.name ?? ""),
			argumentsJson: (soFar?.argumentsJson ?? "") + stringOr(fn?.arguments, ""),
		});
	}

	function handleEvent(event: string): boolean {
		for (const line of event.split("\n")) {
			if (!line.startsWith("data:")) continue;
			const data = line.slice("data:".length).trim();
			if (data === "[DONE]") {
				flushToolCalls();
				return true;
			}
			const parsed = parseChunkOrUndefined(data);
			if (parsed === undefined) continue;
			try {
				const usage = usageFromChunk(parsed);
				if (usage) onUsage?.(usage);
			} catch {}
			try {
				const choice = asRecord(asRecord(asRecord(parsed)?.choices)?.[0]);
				const delta = asRecord(choice?.delta);
				const content = stringOr(delta?.content, "");
				if (content) {
					receivedUsableOutput = true;
					onDelta(content);
				}
				const reasoning = stringOr(delta?.reasoning, "");
				if (reasoning) onReasoning?.(reasoning);

				if (Array.isArray(delta?.tool_calls)) {
					delta.tool_calls.forEach(accumulateToolCall);
				}

				const finishReason = stringOr(choice?.finish_reason, "");
				if (finishReason) finishReasonSeen = true;
				if (finishReason === "tool_calls") {
					flushToolCalls();
				}
			} catch {}
			const upstreamError = upstreamErrorFromChunk(parsed);
			if (upstreamError) {
				if (!receivedUsableOutput) throw upstreamError;
				flushToolCalls();
				return true;
			}
		}
		return false;
	}

	function takeCompleteEvents(streamEnded: boolean): string[] {
		const holdBackCarriageReturn = !streamEnded && buffer.endsWith("\r");
		const settled = holdBackCarriageReturn ? buffer.slice(0, -1) : buffer;
		const events = settled
			.replace(LINE_BREAK_PATTERN, "\n")
			.split(SSE_EVENT_DELIMITER);
		const unfinishedTrailingEvent = streamEnded ? "" : (events.pop() ?? "");
		buffer = holdBackCarriageReturn
			? `${unfinishedTrailingEvent}\r`
			: unfinishedTrailingEvent;
		return events;
	}

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				buffer += decoder.decode();
			} else {
				buffer += decoder.decode(value, { stream: true });
			}
			for (const event of takeCompleteEvents(done)) {
				if (handleEvent(event)) return;
			}
			if (done) {
				if (finishReasonSeen) flushToolCalls();
				return;
			}
		}
	} finally {
		reader.releaseLock();
	}
}
