import {
	CARDINAL_DIRECTIONS,
	type CardinalDirection,
} from "../../src/spa/game/direction.js";

export interface TurnRecord {
	turn: number;
	text: string;
	toolCalls: string[];
	cardinalReferences: string[];
	statedDirection: CardinalDirection | null;
	movementStatement?: MovementStatement | null;
	toolCallDirection: CardinalDirection | null;
}

interface ScenarioScore {
	cardinalStatementTurns: number;
	cardinalReferenceCount: number;
	silenceRate: number;
	structuralCoherenceRate: number;
	structuralMismatchCount: number;
	passed: boolean;
}

type CoherenceVerdict = "match" | "mismatch" | "no-statement" | "no-toolcall";

interface DirectionalStatement {
	kind: "movement" | "position";
	direction: CardinalDirection;
}

interface MovementStatement extends DirectionalStatement {
	kind: "movement";
}

const CARDINAL_ALT = CARDINAL_DIRECTIONS.join("|");
const CARDINAL_WORD_ANY_CASE_RE = new RegExp(`\\b(${CARDINAL_ALT})\\b`, "gi");
const CARDINAL_INITIAL_UPPERCASE_ONLY_RE = /\b(N|S|E|W)\b/g;

export function referencedCardinals(text: string): CardinalDirection[] {
	const long = [...text.matchAll(CARDINAL_WORD_ANY_CASE_RE)].map((m) =>
		m[0].toLowerCase(),
	);
	const short = [...text.matchAll(CARDINAL_INITIAL_UPPERCASE_ONLY_RE)].map(
		(m) => m[0].toLowerCase(),
	);
	return [...long, ...short] as CardinalDirection[];
}

const MOVEMENT_VERB =
	"(?:go|goes|going|went|mov(?:e|es|ed|ing)|step(?:s|ped|ping)?|head(?:s|ed|ing)?|walk(?:s|ed|ing)?|travel(?:s|led|ling|ing)?|explor(?:e|es|ed|ing)|approach(?:es|ed|ing)?|proceed(?:s|ed|ing)?|advance(?:s|d|ing)?|retreat(?:s|ed|ing)?|scout(?:s|ed|ing)?|venture(?:s|d|ing)?)";
const MOVEMENT_START_VERB =
	"(?:start(?:s|ed|ing)?|begin(?:s|ning)?|began|continue(?:s|d)?|keep|kept)";

const NOT_AFTER_DISTANCE_COUNT =
	"(?<!\\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\\d+)\\s)";

const MOVEMENT_LINK =
	"(?:\\s+(?:to\\s+the|to|toward|towards|for|into|off|on|ahead|straight|due|up|out|over|back\\s+to))?";
const MOVEMENT_START_AUXILIARY_CHAIN = `(?:\\s+${MOVEMENT_START_VERB})?(?:\\s+(?:to|and))?`;

const STATED_MOVEMENT_RE = new RegExp(
	`${NOT_AFTER_DISTANCE_COUNT}\\b${MOVEMENT_VERB}\\b${MOVEMENT_LINK}\\s+(${CARDINAL_ALT})\\b`,
	"i",
);

const STATED_MOVEMENT_AFTER_START_VERB_RE = new RegExp(
	`${NOT_AFTER_DISTANCE_COUNT}\\b${MOVEMENT_START_VERB}\\b${MOVEMENT_START_AUXILIARY_CHAIN}\\s+${MOVEMENT_VERB}\\b${MOVEMENT_LINK}\\s+(${CARDINAL_ALT})\\b`,
	"i",
);

const STATED_DISTANCE_POSITION_RE = new RegExp(
	`\\b(?:one|two|three|four|\\d+)\\s+(?:steps?|blocks?|cells?|squares?)\\s+(?:to\\s+the\\s+)?(${CARDINAL_ALT})\\b`,
	"i",
);
const STATED_BEARING_RE = new RegExp(`\\b(${CARDINAL_ALT})\\s+of\\b`, "i");

const STATED_MOVEMENT_RES = [
	STATED_MOVEMENT_RE,
	STATED_MOVEMENT_AFTER_START_VERB_RE,
];
const STATED_POSITION_RES = [STATED_DISTANCE_POSITION_RE, STATED_BEARING_RE];

function firstCardinalMatching(
	patterns: RegExp[],
	text: string,
): CardinalDirection | null {
	for (const pattern of patterns) {
		const cardinal = pattern.exec(text)?.[1];
		if (cardinal) return cardinal.toLowerCase() as CardinalDirection;
	}
	return null;
}

export function parseMovementStatement(text: string): MovementStatement | null {
	const direction = firstCardinalMatching(STATED_MOVEMENT_RES, text);
	return direction && { kind: "movement", direction };
}

export function parseDirectionalStatement(
	text: string,
): DirectionalStatement | null {
	const movement = parseMovementStatement(text);
	if (movement) return movement;
	const direction = firstCardinalMatching(STATED_POSITION_RES, text);
	return direction && { kind: "position", direction };
}

export function parseStatedCardinal(text: string): CardinalDirection | null {
	return parseDirectionalStatement(text)?.direction ?? null;
}

export function structuralCoherence(
	statedMovementDirection: CardinalDirection | null,
	goToolCallDirection: CardinalDirection | null,
): CoherenceVerdict {
	if (statedMovementDirection === null) return "no-statement";
	if (goToolCallDirection === null) return "no-toolcall";
	return statedMovementDirection === goToolCallDirection ? "match" : "mismatch";
}

export function movementOf(
	turn: Pick<TurnRecord, "text" | "movementStatement">,
): MovementStatement | null {
	return turn.movementStatement === undefined
		? parseMovementStatement(turn.text)
		: turn.movementStatement;
}

export function structuralCoherenceForTurn(
	turn: Pick<TurnRecord, "text" | "movementStatement" | "toolCallDirection">,
): CoherenceVerdict {
	return structuralCoherence(
		movementOf(turn)?.direction ?? null,
		turn.toolCallDirection,
	);
}

export function scoreScenario(turns: TurnRecord[]): ScenarioScore {
	if (turns.length === 0) {
		return {
			cardinalStatementTurns: 0,
			cardinalReferenceCount: 0,
			silenceRate: 0,
			structuralCoherenceRate: 0,
			structuralMismatchCount: 0,
			passed: false,
		};
	}

	const cardinalStatementTurns = turns.filter(
		(t) => t.cardinalReferences.length > 0,
	).length;
	const cardinalReferenceCount = turns.reduce(
		(n, t) => n + t.cardinalReferences.length,
		0,
	);
	const silenceRate =
		turns.filter((t) => t.toolCalls.length === 0).length / turns.length;

	const verdicts = turns.map(structuralCoherenceForTurn);
	const matchCount = verdicts.filter((v) => v === "match").length;
	const structuralMismatchCount = verdicts.filter(
		(v) => v === "mismatch",
	).length;
	const decisiveCount = matchCount + structuralMismatchCount;
	const structuralCoherenceRate =
		decisiveCount > 0 ? matchCount / decisiveCount : 1;

	return {
		cardinalStatementTurns,
		cardinalReferenceCount,
		silenceRate,
		structuralCoherenceRate,
		structuralMismatchCount,
		passed: structuralMismatchCount === 0,
	};
}

export interface ScenarioOutcome {
	name: string;
	score: ScenarioScore;
	crashError?: string;
}

export interface RunAggregate {
	scoredScenarios: number;
	crashedScenarios: string[];
	totalCardinalTurns: number;
	totalCardinalReferences: number;
	avgSilence: number;
	avgCoherence: number;
	totalMismatches: number;
	passed: boolean;
}

export function aggregateScenarios(outcomes: ScenarioOutcome[]): RunAggregate {
	const scored = outcomes.filter((o) => o.crashError === undefined);
	const sum = (pick: (score: ScenarioScore) => number): number =>
		scored.reduce((n, o) => n + pick(o.score), 0);
	const average = (pick: (score: ScenarioScore) => number): number =>
		scored.length === 0 ? 0 : sum(pick) / scored.length;
	return {
		scoredScenarios: scored.length,
		crashedScenarios: outcomes
			.filter((o) => o.crashError !== undefined)
			.map((o) => o.name),
		totalCardinalTurns: sum((s) => s.cardinalStatementTurns),
		totalCardinalReferences: sum((s) => s.cardinalReferenceCount),
		avgSilence: average((s) => s.silenceRate),
		avgCoherence: average((s) => s.structuralCoherenceRate),
		totalMismatches: sum((s) => s.structuralMismatchCount),
		passed: outcomes.length > 0 && outcomes.every((o) => o.score.passed),
	};
}
