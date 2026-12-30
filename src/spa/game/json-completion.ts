import { chatCompletionJson } from "../llm-client.js";
import { HttpStatusError, isRetryPointless } from "../llm-errors.js";
import type { OpenAiMessage } from "./round-llm-provider.js";

const MAX_RETRY_AFTER_WAIT_MS = 10_000;

function retryDelayMs(err: unknown, defaultMs: number): number {
	if (err instanceof HttpStatusError && err.retryAfterSec !== null) {
		return Math.min(
			Math.max(defaultMs, err.retryAfterSec * 1000),
			MAX_RETRY_AFTER_WAIT_MS,
		);
	}
	return defaultMs;
}

function sleepUnlessAborted(
	ms: number,
	signal: AbortSignal | undefined,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

interface JsonModeProviderOpts {
	disableReasoning?: boolean;
	chatFn?: typeof chatCompletionJson;
	signal?: AbortSignal | undefined;
}

export abstract class JsonModeProvider {
	private readonly disableReasoning: boolean;
	private readonly chatFn: typeof chatCompletionJson;
	private readonly signal: AbortSignal | undefined;

	constructor(opts: JsonModeProviderOpts = {}) {
		this.disableReasoning = opts.disableReasoning ?? false;
		this.chatFn = opts.chatFn ?? chatCompletionJson;
		this.signal = opts.signal;
	}

	protected async completeJson(
		messages: OpenAiMessage[],
		label: string,
		ErrorClass: new (message: string) => Error,
	): Promise<{ parsed: unknown; raw: string }> {
		const { content, reasoning } = await this.chatFn({
			messages,
			disableReasoning: this.disableReasoning,
			...(this.signal !== undefined ? { signal: this.signal } : {}),
		});
		const raw = content || reasoning;
		if (!raw) {
			throw new ErrorClass(
				`${label} response has neither content nor reasoning`,
			);
		}
		try {
			return { parsed: JSON.parse(raw), raw };
		} catch {
			throw new ErrorClass(`${label} JSON parse failed: ${raw}`);
		}
	}

	protected isFinalError(err: unknown): boolean {
		return isRetryPointless(err) || this.signal?.aborted === true;
	}

	protected backOff(err: unknown, defaultMs: number): Promise<void> {
		return sleepUnlessAborted(retryDelayMs(err, defaultMs), this.signal);
	}
}
