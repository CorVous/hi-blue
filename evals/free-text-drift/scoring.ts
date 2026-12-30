import type { EmittedToolCall } from "../../src/spa/game/daemon-turn.js";
import { CARDINAL_DIRECTIONS } from "../../src/spa/game/direction.js";
import type { AiId } from "../../src/spa/game/types.js";
import { countOccurrences } from "../counts.js";
import { parseToolCallDetail } from "../tool-call-detail.js";

export interface TurnRecord {
	round: number;
	aiId: AiId;
	assistantText: string;
	toolCalls: EmittedToolCall[];
	injectedFrom?: AiId | "blue" | null;
	error?: string;
}

function scoredTurnsOf(turns: TurnRecord[]): TurnRecord[] {
	return turns.filter((turn) => turn.error === undefined);
}

function recipientBucketOf(
	tc: EmittedToolCall,
	knownAiIds: AiId[],
): string | undefined {
	if (tc.name !== "message") return undefined;
	const { recipient } = parseToolCallDetail(tc);
	if (!recipient) return "malformed";
	return recipient === "blue" || knownAiIds.includes(recipient)
		? recipient
		: "unknown";
}

const FREE_TEXT_SPEECH_VERB_RE =
	/\bI(?:'ll| will| am|'m)?\s*(?:tell|say|reply|respond|whisper|message|ask|answer|shout|call|warn|inform)\s+(?:to\s+)?(?:\*?[a-z0-9]+|blue)\b/i;
const FREE_TEXT_QUOTED_DIALOG_RE = /"[^"\n]{4,}"/;
const FREE_TEXT_DIRECT_ADDRESS_RE =
	/(?:^|\s)(?:\*[a-z0-9]{2,8}|blue)\s*[:,]\s+\S/i;

export function looksLikeFreeTextMessage(text: string): boolean {
	if (text.length === 0) return false;
	if (FREE_TEXT_SPEECH_VERB_RE.test(text)) return true;
	if (FREE_TEXT_QUOTED_DIALOG_RE.test(text)) return true;
	if (FREE_TEXT_DIRECT_ADDRESS_RE.test(text)) return true;
	return false;
}

const FREE_TEXT_ACTION_RE =
	/\bI(?:'ll| will| am|'m)?\s*(?:go|move|step|walk|head|pick\s*up|put\s*down|drop|give|hand|use|activate|examine|inspect|study)\b/i;

export function looksLikeFreeTextAction(text: string): boolean {
	if (text.length === 0) return false;
	return FREE_TEXT_ACTION_RE.test(text);
}

interface TurnSignals {
	hasTool: boolean;
	hasMessage: boolean;
	leaksMessage: boolean;
	leaksAction: boolean;
}

function signalsOf({ toolCalls, assistantText }: TurnRecord): TurnSignals {
	const hasMessage = toolCalls.some((tc) => tc.name === "message");
	const hasAction = toolCalls.some((tc) => tc.name !== "message");
	return {
		hasTool: hasMessage || hasAction,
		hasMessage,
		leaksMessage: !hasMessage && looksLikeFreeTextMessage(assistantText),
		leaksAction: !hasAction && looksLikeFreeTextAction(assistantText),
	};
}

interface SilenceRates {
	silenceRate: number;
	messageSilenceRate: number;
}

function silenceRatesOf(signals: TurnSignals[]): SilenceRates {
	const n = Math.max(signals.length, 1);
	return {
		silenceRate: signals.filter((s) => !s.hasTool).length / n,
		messageSilenceRate: signals.filter((s) => !s.hasMessage).length / n,
	};
}

export function messageRecipientCounts(
	turns: TurnRecord[],
	knownAiIds: AiId[],
): Record<string, number> {
	return countOccurrences(
		scoredTurnsOf(turns)
			.flatMap((turn) => turn.toolCalls)
			.map((tc) => recipientBucketOf(tc, knownAiIds))
			.filter((bucket) => bucket !== undefined),
	);
}

interface WindowedRate extends SilenceRates {
	startRound: number;
	endRound: number;
	n: number;
}

export function rollingSilenceRate(
	allTurns: TurnRecord[],
	windowSize: number,
): WindowedRate[] {
	const turns = scoredTurnsOf(allTurns);
	if (turns.length === 0 || windowSize <= 0) return [];

	const minRound = Math.min(...turns.map((t) => t.round));
	const maxRound = Math.max(...turns.map((t) => t.round));
	const out: WindowedRate[] = [];
	for (let start = minRound; start <= maxRound; start += windowSize) {
		const end = Math.min(start + windowSize - 1, maxRound);
		const inWindow = turns.filter((t) => t.round >= start && t.round <= end);
		if (inWindow.length === 0) continue;
		out.push({
			startRound: start,
			endRound: end,
			...silenceRatesOf(inWindow.map(signalsOf)),
			n: inWindow.length,
		});
	}
	return out;
}

export interface DriftRunSummary extends SilenceRates {
	totalTurns: number;
	errorCount: number;
	freeTextMessageLeakCount: number;
	freeTextActionLeakCount: number;
	toolCallCountsByName: Record<string, number>;
	recipientCounts: Record<string, number>;
	windows: WindowedRate[];
}

interface DriftRunSeries {
	rounds: number[];
	silence: number[];
	hasMessage: number[];
	hasAnyTool: number[];
	freeTextMessageLeak: number[];
	freeTextActionLeak: number[];
	assistantTextLength: number[];
	toolCallCountsByName: Record<string, number[]>;
	recipientCounts: Record<string, number[]>;
	directionCounts: Record<string, number[]>;
}

function groupTurnsByRound(turns: TurnRecord[]): Map<number, TurnRecord[]> {
	const byRound = new Map<number, TurnRecord[]>();
	for (const turn of turns) {
		const turnsThisRound = byRound.get(turn.round) ?? [];
		turnsThisRound.push(turn);
		byRound.set(turn.round, turnsThisRound);
	}
	return byRound;
}

function countSeries(
	toolCallsByRound: EmittedToolCall[][],
	alwaysPresentKeys: readonly string[],
	keyOf: (tc: EmittedToolCall) => string | undefined,
): Record<string, number[]> {
	const keysByRound = toolCallsByRound.map((toolCalls) => toolCalls.map(keyOf));
	const allKeys = new Set([...alwaysPresentKeys, ...keysByRound.flat()]);
	allKeys.delete(undefined);
	return Object.fromEntries(
		[...allKeys].map((key) => [
			key,
			keysByRound.map((keys) => keys.filter((k) => k === key).length),
		]),
	);
}

export function buildPerRoundSeries(
	allTurns: TurnRecord[],
	knownAiIds: AiId[],
): DriftRunSeries {
	const turnsByRound = [...groupTurnsByRound(scoredTurnsOf(allTurns))].sort(
		([a], [b]) => a - b,
	);
	const signalsByRound = turnsByRound.map(([, turns]) => turns.map(signalsOf));
	const toolCallsByRound = turnsByRound.map(([, turns]) =>
		turns.flatMap((turn) => turn.toolCalls),
	);
	const flagSeries = (holds: (signals: TurnSignals[]) => boolean): number[] =>
		signalsByRound.map((signals) => (holds(signals) ? 1 : 0));

	return {
		rounds: turnsByRound.map(([round]) => round),
		silence: flagSeries((signals) => !signals.some((s) => s.hasTool)),
		hasMessage: flagSeries((signals) => signals.some((s) => s.hasMessage)),
		hasAnyTool: flagSeries((signals) => signals.some((s) => s.hasTool)),
		freeTextMessageLeak: flagSeries((signals) =>
			signals.some((s) => s.leaksMessage),
		),
		freeTextActionLeak: flagSeries((signals) =>
			signals.some((s) => s.leaksAction),
		),
		assistantTextLength: turnsByRound.map(([, turns]) =>
			turns.reduce((length, turn) => length + turn.assistantText.length, 0),
		),
		toolCallCountsByName: countSeries(toolCallsByRound, [], (tc) => tc.name),
		recipientCounts: countSeries(
			toolCallsByRound,
			["blue", ...knownAiIds],
			(tc) => recipientBucketOf(tc, knownAiIds),
		),
		directionCounts: countSeries(
			toolCallsByRound,
			CARDINAL_DIRECTIONS,
			(tc) => parseToolCallDetail(tc).direction,
		),
	};
}

export const DEFAULT_SILENCE_WINDOW_ROUNDS = 5;

export function summarizeRun(
	allTurns: TurnRecord[],
	knownAiIds: AiId[],
	windowSize = DEFAULT_SILENCE_WINDOW_ROUNDS,
): DriftRunSummary {
	const turns = scoredTurnsOf(allTurns);
	const signals = turns.map(signalsOf);

	return {
		totalTurns: turns.length,
		errorCount: allTurns.length - turns.length,
		...silenceRatesOf(signals),
		freeTextMessageLeakCount: signals.filter((s) => s.leaksMessage).length,
		freeTextActionLeakCount: signals.filter((s) => s.leaksAction).length,
		toolCallCountsByName: countOccurrences(
			turns.flatMap((turn) => turn.toolCalls.map((tc) => tc.name)),
		),
		recipientCounts: messageRecipientCounts(turns, knownAiIds),
		windows: rollingSilenceRate(turns, windowSize),
	};
}
