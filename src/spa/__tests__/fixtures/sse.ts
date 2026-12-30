export const SSE_DONE = "data: [DONE]\n\n";

export function sseEvent(chunk: unknown): string {
	return `data: ${JSON.stringify(chunk)}\n\n`;
}

export function contentEvent(content: string): string {
	return sseEvent({ choices: [{ delta: { content } }] });
}

export function reasoningEvent(reasoning: string): string {
	return sseEvent({ choices: [{ delta: { reasoning } }] });
}

interface ToolCallFragment {
	index: number;
	id?: string;
	type?: "function";
	function: { name?: string; arguments: string };
}

export function toolCallsEvent(
	fragments: ToolCallFragment[],
	finishReason?: string | null,
): string {
	return sseEvent({
		choices: [
			{ delta: { tool_calls: fragments }, finish_reason: finishReason },
		],
	});
}

export function makeSSEStream(chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) {
				controller.enqueue(encoder.encode(chunk));
			}
			controller.close();
		},
	});
}

export function okStreamResponse(chunks: string[]): Response {
	return new Response(makeSSEStream(chunks), { status: 200, statusText: "OK" });
}
