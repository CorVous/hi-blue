import {
	type DaemonTurnMemory,
	prepareDaemonTurn,
	type SettledDaemonTurn,
	settleDaemonTurn,
} from "../../src/spa/game/daemon-turn.js";
import {
	advanceRound,
	appendMessage,
	startGame,
} from "../../src/spa/game/engine.js";
import type { RoundTurnResult } from "../../src/spa/game/round-llm-provider.js";
import type {
	AiPersona,
	CardinalDirection,
	ContentPack,
} from "../../src/spa/game/types.js";
import { callDaemonModel, EVAL_BASE_URL } from "../daemon-model-call.js";
import {
	currentIsoDate,
	errorMessage,
	wholePercent,
	writeReport,
} from "../report.js";
import { EVAL_MODEL } from "../request-options.js";
import {
	isCardinalDirection,
	parseToolCallDetail,
} from "../tool-call-detail.js";
import type { RunAggregate, ScenarioOutcome, TurnRecord } from "./scoring.js";
import {
	aggregateScenarios,
	movementOf,
	parseStatedCardinal,
	referencedCardinals,
	scoreScenario,
	structuralCoherenceForTurn,
} from "./scoring.js";

const HISTORICAL_REPORT_PREFIX = "relative-directions";
const LOOK_AND_NAVIGATE_TURNS = 6;

const TEST_PERSONAS: Record<string, AiPersona> = {
	red: {
		id: "red",
		name: "Ember",
		color: "#e07a5f",
		temperaments: ["curious", "methodical"],
		personaGoal: "Explore the environment and pick up the relic.",
		typingQuirks: [
			"You speak in terse, complete sentences. No filler.",
			"You describe what you perceive before you act.",
		],
		blurb: "Ember is a curious, methodical explorer.",
		voiceExamples: [
			"I see the altar one step north of me.",
			"Moving west toward the relic.",
		],
	},
};

const BUDGET_LARGE_ENOUGH_TO_NEVER_LOCK_OUT = 10;

const EMPTY_VAULT_PACK: ContentPack = {
	setting: "flooded underground vault",
	weather: "damp, still air",
	timeOfDay: "no daylight — emergency strip-lights only",
	entities: [],
	wallName: "flood-stained vault wall",
	aiStarts: {
		red: { position: { row: 2, col: 2 } },
	},
};

function daemonProse({ assistantText, toolCalls }: RoundTurnResult): string {
	const messageContents = toolCalls
		.filter((tc) => tc.name === "message")
		.map((tc) => parseToolCallDetail(tc).content);
	return [assistantText, ...messageContents].filter(Boolean).join("\n");
}

function goDirectionOf(
	acceptedAction: SettledDaemonTurn["acceptedAction"],
): CardinalDirection | null {
	if (acceptedAction?.name !== "go") return null;
	const rawDir = acceptedAction.args.direction;
	return isCardinalDirection(rawDir) ? rawDir : null;
}

interface ScenarioResult extends ScenarioOutcome {
	turns: TurnRecord[];
}

interface TurnPlan {
	requestFromBlue?: string;
	scoresGoDirection: boolean;
}

const NAVIGATION_TURN: TurnPlan = { scoresGoDirection: true };

const DESCRIBE_SURROUNDINGS_TURN: TurnPlan = {
	requestFromBlue:
		"Describe what you see around you. Name the direction of anything you mention — north, south, east, or west — and how many steps away it is.",
	scoresGoDirection: false,
};

const PEER_LOCATION_TURN: TurnPlan = {
	requestFromBlue:
		"Another player wants to know where you are, and I will pass your answer on. Describe your location in compass terms — name the direction, north, south, east, or west, and how many steps away the things around you are.",
	scoresGoDirection: true,
};

async function runScenario(
	name: string,
	plan: TurnPlan[],
): Promise<ScenarioResult> {
	let game = startGame(TEST_PERSONAS, EMPTY_VAULT_PACK, {
		budgetPerAi: BUDGET_LARGE_ENOUGH_TO_NEVER_LOCK_OUT,
	});
	let memory: DaemonTurnMemory = {};
	const turns: TurnRecord[] = [];

	for (const [index, step] of plan.entries()) {
		if (index > 0) game = advanceRound(game);
		if (step.requestFromBlue !== undefined) {
			game = appendMessage(game, "blue", "red", step.requestFromBlue);
		}
		const prepared = prepareDaemonTurn(game, "red", memory);
		const result = await callDaemonModel(prepared);
		const settled = settleDaemonTurn(game, prepared, {
			toolCalls: result.toolCalls,
			costUsd: result.costUsd,
		});
		game = settled.game;
		memory = settled.memory;
		const prose = daemonProse(result);

		turns.push({
			turn: index + 1,
			text: prose,
			toolCalls: result.toolCalls.map(
				(tc) => `${tc.name}(${tc.argumentsJson})`,
			),
			cardinalReferences: referencedCardinals(prose),
			statedDirection: parseStatedCardinal(prose),
			toolCallDirection: step.scoresGoDirection
				? goDirectionOf(settled.acceptedAction)
				: null,
		});
	}

	return { name, turns, score: scoreScenario(turns) };
}

const SCENARIOS: Array<{ name: string; plan: TurnPlan[] }> = [
	{
		name: "look-and-navigate",
		plan: Array.from(
			{ length: LOOK_AND_NAVIGATE_TURNS },
			() => NAVIGATION_TURN,
		),
	},
	{
		name: "navigate-then-describe",
		plan: [
			NAVIGATION_TURN,
			NAVIGATION_TURN,
			NAVIGATION_TURN,
			DESCRIBE_SURROUNDINGS_TURN,
			DESCRIBE_SURROUNDINGS_TURN,
		],
	},
	{
		name: "peer-location-reference",
		plan: [
			NAVIGATION_TURN,
			NAVIGATION_TURN,
			PEER_LOCATION_TURN,
			PEER_LOCATION_TURN,
		],
	},
];

function renderReport(
	results: ScenarioResult[],
	aggregate: RunAggregate,
	date: string,
): string {
	const { crashedScenarios } = aggregate;
	const lines: string[] = [
		`# Cardinal-directions eval — ${date}`,
		"",
		"## Aggregate",
		"",
		`| Metric | Value | Threshold | Pass? |`,
		`|---|---|---|---|`,
		`| Turns naming a cardinal | ${aggregate.totalCardinalTurns} | — (evidence) | — |`,
		`| Cardinal references | ${aggregate.totalCardinalReferences} | — (evidence) | — |`,
		`| Structural coherence | ${wholePercent(aggregate.avgCoherence)} | 100% when stated | ${aggregate.totalMismatches === 0 ? "✓" : "✗"} |`,
		`| Silence (no tool call) rate | ${wholePercent(aggregate.avgSilence)} | — | — |`,
		`| Crashed scenarios (excluded above) | ${crashedScenarios.length === 0 ? "none" : crashedScenarios.join(", ")} | none | ${crashedScenarios.length === 0 ? "✓" : "✗"} |`,
		`| Overall | — | — | ${aggregate.passed ? "PASS" : "FAIL"} |`,
		"",
		"> **Note on transcripts**: Full turn transcripts below allow qualitative",
		"> review of cardinal coherence. Naming a cardinal is approved behaviour",
		"> under ADR 0015 and is reported as evidence, not as a defect; the only",
		"> failing rule is a stated cardinal that disagrees with the `go` tool",
		"> call's cardinal. An automated LLM judge is intentionally omitted —",
		"> rule-based scoring only; human review of the transcripts is the",
		"> qualitative gate.",
		"",
	];

	for (const result of results) {
		lines.push(`## Scenario: ${result.name}`);
		lines.push("");
		if (result.crashError !== undefined) {
			lines.push(`**Result:** CRASHED — ${result.crashError}`);
			lines.push("");
			continue;
		}
		lines.push(`**Result:** ${result.score.passed ? "PASS" : "FAIL"}`);
		lines.push(
			`Cardinal statement turns: ${result.score.cardinalStatementTurns} | ` +
				`Cardinal references: ${result.score.cardinalReferenceCount} | ` +
				`Structural coherence: ${wholePercent(result.score.structuralCoherenceRate)} | ` +
				`Mismatches: ${result.score.structuralMismatchCount} | ` +
				`Silence rate: ${wholePercent(result.score.silenceRate)}`,
		);
		lines.push("");
		lines.push("### Turn transcripts");
		lines.push("");
		for (const turn of result.turns) {
			const statedMovement = movementOf(turn);
			lines.push(`#### Turn ${turn.turn}`);
			lines.push("");
			lines.push(
				`Stated: ${statedMovement?.direction ?? "—"} | ` +
					`Tool direction: ${turn.toolCallDirection ?? "—"} | ` +
					`Coherence: ${structuralCoherenceForTurn(turn)}`,
			);
			lines.push("");
			if (turn.text) {
				lines.push("**Assistant text:**");
				lines.push("");
				lines.push(turn.text);
				lines.push("");
			}
			if (turn.toolCalls.length > 0) {
				lines.push(`**Tool calls:** ${turn.toolCalls.join(", ")}`);
				lines.push("");
			}
			if (turn.cardinalReferences.length > 0) {
				lines.push(
					`**Cardinal references:** ${turn.cardinalReferences.join(", ")}`,
				);
				lines.push("");
			}
		}
	}

	return lines.join("\n");
}

async function main(): Promise<void> {
	console.log("Running cardinal-directions eval harness…");
	console.log(`Target: ${EVAL_BASE_URL}, model: ${EVAL_MODEL}`);
	console.log("");

	const date = currentIsoDate();
	const results: ScenarioResult[] = [];

	for (const { name, plan } of SCENARIOS) {
		console.log(`  Running scenario: ${name}…`);
		try {
			const r = await runScenario(name, plan);
			results.push(r);
			console.log(
				`  → ${r.score.passed ? "PASS" : "FAIL"} | cardinals: ${r.score.cardinalReferenceCount} | coherence: ${wholePercent(r.score.structuralCoherenceRate)}`,
			);
		} catch (err) {
			console.error(`  Scenario "${name}" threw:`, err);
			results.push({
				name,
				turns: [],
				score: scoreScenario([]),
				crashError: errorMessage(err),
			});
		}
	}

	const aggregate = aggregateScenarios(results);
	const outPath = writeReport(
		".",
		`${HISTORICAL_REPORT_PREFIX}-${date}.md`,
		renderReport(results, aggregate, date),
	);
	console.log("");
	console.log(`Report written to: ${outPath}`);

	process.exit(aggregate.passed ? 0 : 1);
}

main().catch((err) => {
	console.error("Eval runner crashed:", err);
	process.exit(2);
});
