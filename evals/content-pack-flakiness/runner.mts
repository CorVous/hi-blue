import {
	SETTING_POOL,
	THEME_POOL,
	TIME_OF_DAY_POOL,
	WEATHER_POOL,
} from "../../src/content/pools.js";
import { validateBoundDualContentPack } from "../../src/spa/game/binding-aware-validator.js";
import {
	buildDualBindingPrompt,
	DECOY_IDS,
	mintSkeleton,
} from "../../src/spa/game/binding-prompt-builder.js";
import {
	DUAL_CONTENT_PACK_SYSTEM_PROMPT,
	repairTurns,
} from "../../src/spa/game/content-pack-provider.js";
import type { ValidationError } from "../../src/spa/game/content-pack-validation.js";
import { rollObjectiveTypes } from "../../src/spa/game/objective-type-roll.js";
import type { OpenAiMessage } from "../../src/spa/game/round-llm-provider.js";
import { drawDistinct, pickFrom } from "../../src/spa/game/shuffle.js";
import { byDescendingCount, countOccurrences } from "../counts.js";
import { positiveIntegerKnob } from "../env-knobs.js";
import { errorMessage, writeReport } from "../report.js";
import {
	type ChatCompletionResponse,
	EVAL_MODEL,
	evalRequestOptions,
	OPENROUTER_API_KEY,
	OPENROUTER_HEADERS,
	OPENROUTER_URL,
} from "../request-options.js";

const ITERATIONS = positiveIntegerKnob(
	"EVAL_ITERATIONS",
	process.env.EVAL_ITERATIONS,
	10,
);
const PARALLEL = positiveIntegerKnob(
	"EVAL_PARALLEL",
	process.env.EVAL_PARALLEL,
	1,
);
const OUTER_BUDGET = 3;
const OBJECTIVE_TYPES_PER_PACK = 3;
const MAX_OBSTACLE_COUNT = 3;

if (!OPENROUTER_API_KEY) {
	console.error("OPENROUTER_API_KEY is not set in env");
	process.exit(1);
}

type AttemptOutcome = "ok" | "validation-failed" | "hard-error";

interface AttemptRecord {
	iter: number;
	attempt: number;
	outcome: AttemptOutcome;
	rawLength?: number;
	errorMessage?: string;
	validationErrors?: Array<{
		retryUnitKind: string;
		rule: string;
		entityId: string;
		field: string;
	}>;
}

interface IterationResult {
	iter: number;
	settingA: string;
	settingB: string;
	theme: string;
	objectiveTypes: string[];
	finalOutcome: "ok" | "exhausted" | "thrown";
	finalError?: string;
	attempts: AttemptRecord[];
	totalCostUsd?: number;
}

interface HardError {
	errorMessage: string;
	rawLength?: number;
}

type PackAnswer = { costUsd: number } & (
	| { raw: string; parsed: unknown; hardError?: never }
	| { hardError: HardError }
);

async function callOpenRouter(
	messages: OpenAiMessage[],
): Promise<{ raw: string; costUsd: number }> {
	const resp = await fetch(OPENROUTER_URL, {
		method: "POST",
		headers: OPENROUTER_HEADERS,
		body: JSON.stringify({
			model: EVAL_MODEL,
			messages,
			stream: false,
			response_format: { type: "json_object" },
			...evalRequestOptions(),
		}),
	});

	if (!resp.ok) {
		const text = await resp.text();
		throw new Error(`HTTP ${resp.status}: ${text.slice(0, 200)}`);
	}

	const body: ChatCompletionResponse = await resp.json();

	if (body.error) {
		throw new Error(`upstream error: ${body.error.message ?? "unknown"}`);
	}

	const message = body.choices?.[0]?.message;
	return {
		raw: message?.content || message?.reasoning || "",
		costUsd: body.usage?.cost ?? 0,
	};
}

async function requestPack(messages: OpenAiMessage[]): Promise<PackAnswer> {
	let completion: Awaited<ReturnType<typeof callOpenRouter>>;
	try {
		completion = await callOpenRouter(messages);
	} catch (err) {
		return { costUsd: 0, hardError: { errorMessage: errorMessage(err) } };
	}
	const { raw, costUsd } = completion;
	if (raw === "") {
		return {
			costUsd,
			hardError: { errorMessage: "empty content and reasoning" },
		};
	}
	try {
		return { costUsd, raw, parsed: JSON.parse(raw) };
	} catch {
		return {
			costUsd,
			hardError: { errorMessage: "JSON parse failed", rawLength: raw.length },
		};
	}
}

function summariseValidationError(err: ValidationError) {
	return {
		retryUnitKind: err.retryUnit.kind,
		rule: err.rule,
		entityId: err.entityId,
		field: err.field,
	};
}

async function runIteration(iter: number): Promise<IterationResult> {
	const [settingA, settingB] = drawDistinct(Math.random, SETTING_POOL, 2) as [
		string,
		string,
	];
	const weatherA = pickFrom(Math.random, WEATHER_POOL);
	const weatherB = pickFrom(Math.random, WEATHER_POOL);
	const timeOfDayA = pickFrom(Math.random, TIME_OF_DAY_POOL);
	const timeOfDayB = pickFrom(Math.random, TIME_OF_DAY_POOL);
	const theme = pickFrom(Math.random, THEME_POOL);
	const obstacleCount = 1 + Math.floor(Math.random() * MAX_OBSTACLE_COUNT);
	const objectiveTypes = rollObjectiveTypes(
		Math.random,
		OBJECTIVE_TYPES_PER_PACK,
	);
	const bindings = objectiveTypes.map(mintSkeleton);

	const schedule = {
		skeletons: bindings,
		decoys: DECOY_IDS.map((id) => ({ id })),
		obstacleCount,
	};
	const freshConversation: OpenAiMessage[] = [
		{ role: "system", content: DUAL_CONTENT_PACK_SYSTEM_PROMPT },
		{
			role: "user",
			content: buildDualBindingPrompt({
				settingA,
				settingB,
				theme,
				weatherA,
				weatherB,
				timeOfDayA,
				timeOfDayB,
				bindings,
				decoyIds: DECOY_IDS,
				obstacleCount,
			}),
		},
	];
	let messages = freshConversation;
	const attempts: AttemptRecord[] = [];
	let totalCostUsd = 0;

	const finish = (
		finalOutcome: IterationResult["finalOutcome"],
		finalError?: string,
	): IterationResult => ({
		iter,
		settingA,
		settingB,
		theme,
		objectiveTypes,
		finalOutcome,
		...(finalError !== undefined ? { finalError } : {}),
		attempts,
		totalCostUsd,
	});

	for (let attempt = 0; attempt < OUTER_BUDGET; attempt++) {
		const answer = await requestPack(messages);
		totalCostUsd += answer.costUsd;

		if (answer.hardError) {
			attempts.push({
				iter,
				attempt,
				outcome: "hard-error",
				...answer.hardError,
			});
			if (attempt === OUTER_BUDGET - 1) {
				return finish("thrown", answer.hardError.errorMessage);
			}
			messages = freshConversation;
			continue;
		}

		const { raw, parsed } = answer;
		const validation = validateBoundDualContentPack(parsed, schedule);
		if (validation.ok) {
			attempts.push({ iter, attempt, outcome: "ok", rawLength: raw.length });
			return finish("ok");
		}

		attempts.push({
			iter,
			attempt,
			outcome: "validation-failed",
			rawLength: raw.length,
			validationErrors: validation.errors.map(summariseValidationError),
		});
		messages = [...freshConversation, ...repairTurns(raw, validation.errors)];
	}

	return finish("exhausted");
}

function tally(results: IterationResult[]): {
	successOnFirst: number;
	successAfterRetry: number;
	exhausted: number;
	thrown: number;
	ruleHistogram: Record<string, number>;
	retryUnitHistogram: Record<string, number>;
	avgAttemptsToSuccess: number;
	totalCostUsd: number;
} {
	const validationErrors = results
		.flatMap((r) => r.attempts)
		.flatMap((a) => a.validationErrors ?? []);
	let successOnFirst = 0;
	let successAfterRetry = 0;
	let exhausted = 0;
	let thrown = 0;
	let attemptsToSuccessSum = 0;
	let totalCostUsd = 0;

	for (const r of results) {
		totalCostUsd += r.totalCostUsd ?? 0;
		if (r.finalOutcome === "ok") {
			const winningAttempt =
				r.attempts.findIndex((a) => a.outcome === "ok") + 1;
			if (winningAttempt === 1) successOnFirst++;
			else successAfterRetry++;
			attemptsToSuccessSum += winningAttempt;
		} else if (r.finalOutcome === "exhausted") {
			exhausted++;
		} else {
			thrown++;
		}
	}

	const successes = successOnFirst + successAfterRetry;
	return {
		successOnFirst,
		successAfterRetry,
		exhausted,
		thrown,
		ruleHistogram: countOccurrences(validationErrors.map((v) => v.rule)),
		retryUnitHistogram: countOccurrences(
			validationErrors.map((v) => v.retryUnitKind),
		),
		avgAttemptsToSuccess:
			successes > 0 ? attemptsToSuccessSum / successes : NaN,
		totalCostUsd,
	};
}

function formatHistogram(h: Record<string, number>): string {
	const entries = byDescendingCount(h);
	if (entries.length === 0) return "  (none)";
	return entries.map(([k, v]) => `  ${k}: ${v}`).join("\n");
}

function summariseAttempt(a: AttemptRecord): string {
	if (a.outcome === "validation-failed" && a.validationErrors) {
		const ruleSummary = a.validationErrors
			.slice(0, 5)
			.map((v) => `${v.retryUnitKind}/${v.rule}/${v.entityId}/${v.field}`)
			.join(", ");
		return `attempt ${a.attempt}: validation-failed × ${a.validationErrors.length} (${ruleSummary}${a.validationErrors.length > 5 ? ", …" : ""})`;
	}
	if (a.outcome === "hard-error") {
		return `attempt ${a.attempt}: hard-error — ${a.errorMessage}`;
	}
	return `attempt ${a.attempt}: ok`;
}

function logIterationResult(result: IterationResult, elapsedSec: string): void {
	const summary =
		result.finalOutcome === "ok"
			? `ok in ${result.attempts.length} attempt(s)`
			: result.finalOutcome === "exhausted"
				? `EXHAUSTED — failed all ${result.attempts.length}`
				: `THROWN — ${result.finalError}`;
	console.log(
		`iter ${result.iter}: ${summary} (${elapsedSec}s, cost $${(result.totalCostUsd ?? 0).toFixed(4)})`,
	);
	if (result.finalOutcome !== "ok") {
		for (const a of result.attempts) console.log(`  ${summariseAttempt(a)}`);
	}
}

async function runIterationLogged(iter: number): Promise<IterationResult> {
	const startMs = Date.now();
	const elapsedSec = () => ((Date.now() - startMs) / 1000).toFixed(1);
	try {
		const result = await runIteration(iter);
		logIterationResult(result, elapsedSec());
		return result;
	} catch (err) {
		const message = errorMessage(err);
		console.log(`iter ${iter}: UNCAUGHT ${message} (${elapsedSec()}s)`);
		return {
			iter,
			settingA: "",
			settingB: "",
			theme: "",
			objectiveTypes: [],
			finalOutcome: "thrown",
			finalError: message,
			attempts: [],
		};
	}
}

async function main(): Promise<void> {
	console.log(
		`Running ${ITERATIONS} iteration(s) against ${EVAL_MODEL} (OUTER_BUDGET=${OUTER_BUDGET}, PARALLEL=${PARALLEL})`,
	);
	const results: IterationResult[] = [];

	const pendingIterations = Array.from({ length: ITERATIONS }, (_, i) => i + 1);
	const parallelWorkers = Array.from(
		{ length: Math.min(PARALLEL, ITERATIONS) },
		async () => {
			while (true) {
				const next = pendingIterations.shift();
				if (next === undefined) return;
				const r = await runIterationLogged(next);
				results.push(r);
			}
		},
	);
	await Promise.all(parallelWorkers);
	results.sort((a, b) => a.iter - b.iter);

	const t = tally(results);
	console.log("\n=== summary ===");
	console.log(`iterations: ${ITERATIONS}`);
	console.log(`success on first attempt:  ${t.successOnFirst}`);
	console.log(`success after retry:       ${t.successAfterRetry}`);
	console.log(`exhausted retry budget:    ${t.exhausted}`);
	console.log(`thrown (network/parse):    ${t.thrown}`);
	console.log(
		`avg attempts to success:   ${Number.isNaN(t.avgAttemptsToSuccess) ? "n/a" : t.avgAttemptsToSuccess.toFixed(2)}`,
	);
	console.log(`total cost (USD):          $${t.totalCostUsd.toFixed(4)}`);
	console.log("\nvalidation errors by rule:");
	console.log(formatHistogram(t.ruleHistogram));
	console.log("\nvalidation errors by retryUnit:");
	console.log(formatHistogram(t.retryUnitHistogram));

	const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
	const jsonPath = writeReport(
		"content-pack-flakiness",
		`${stamp}.json`,
		JSON.stringify({ summary: t, iterations: results }, null, 2),
	);
	console.log(`\nwrote: ${jsonPath}`);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
