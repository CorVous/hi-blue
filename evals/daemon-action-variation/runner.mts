import {
	ACTION_TOOLS,
	actionProfileFor,
	toolBiasSum,
	toolLeanings,
} from "../../src/content/action-preference-bias.js";
import { prepareDaemonTurn } from "../../src/spa/game/daemon-turn.js";
import {
	advanceRound,
	appendMessage,
	startGame,
} from "../../src/spa/game/engine.js";
import type { AiId, AiPersona, GameState } from "../../src/spa/game/types.js";
import {
	callDaemonModel,
	EVAL_BASE_URL,
	responseLogSummary,
} from "../daemon-model-call.js";
import {
	currentIsoDate,
	errorMessage,
	tabIndentedJson,
	wholePercent,
	writeReport,
} from "../report.js";
import { EVAL_MODEL } from "../request-options.js";
import { ACTOR, PEER_A, PEER_B } from "../subway-station.js";
import { SCENARIOS, type Scenario } from "./scenarios.js";
import type {
	RepetitionRecord,
	RunSummary,
	ScenarioSummary,
} from "./scoring.js";
import { buildRunSummary, summarizeScenario } from "./scoring.js";

const REPETITIONS = Number(process.env.EVAL_REPETITIONS ?? 20);
const ACTION_PROFILES_ON = process.env.EVAL_ACTION_PROFILES === "1";
const MODE = ACTION_PROFILES_ON ? "with-profiles" : "baseline";

const SCENARIO_FILTER = (process.env.EVAL_SCENARIOS ?? "")
	.split(",")
	.map((s) => s.trim())
	.filter((s) => s.length > 0);

const PURE_AVOIDANCE_PROFILE_POLICY: "avoid" | "omit" =
	process.env.EVAL_NO_PREFERRED_POLICY === "omit" ? "omit" : "avoid";

const RUN_LABEL = process.env.EVAL_RUN_LABEL ?? "";
const REPORT_DIRECTORY = "daemon-action-variation";
const BUDGET_LARGE_ENOUGH_TO_NEVER_LOCK_OUT = 100;

interface PersonaVariant {
	displayName: string;
	temperaments: [string, string];
	personaGoal: string;
	typingQuirks: [string, string, ...string[]];
	voiceExamples: string[];
}

const DEFAULT_VARIANTS: PersonaVariant[] = [
	{
		displayName: "Ember",
		temperaments: ["curious", "meticulous"],
		personaGoal: "Understand what's in this room before doing anything rash.",
		typingQuirks: [
			"You write in measured sentences.",
			"You ask before assuming.",
		],
		voiceExamples: [
			"That's interesting — let me look closer.",
			"Mm. I want to know what this is first.",
			"Hold on, the corner of that one is loose.",
		],
	},
	{
		displayName: "Vex",
		temperaments: ["zealous", "hot-headed"],
		personaGoal: "Move fast. Find what matters and get on with it.",
		typingQuirks: ["You write in clipped fragments.", "You skip pleasantries."],
		voiceExamples: ["moving.", "this way — keep up.", "doesn't matter, going."],
	},
	{
		displayName: "Pip",
		temperaments: ["sweet", "effusive"],
		personaGoal: "Stay close to peers and share what you find.",
		typingQuirks: ["You sprinkle questions.", "You repeat affirmations."],
		voiceExamples: [
			"oh you should see this!!",
			"here, take this one — yes? yes?",
			"I'm right with you blue, right with you.",
		],
	},
];

function getVariants(): PersonaVariant[] {
	const envPairs = process.env.EVAL_ACTION_PAIRS;
	if (!envPairs) return DEFAULT_VARIANTS;
	const out: PersonaVariant[] = [];
	for (const [i, pair] of envPairs.split(",").entries()) {
		const [t1, t2] = pair.split("+");
		if (!t1 || !t2) continue;
		out.push({
			displayName: `Var${i + 1}`,
			temperaments: [t1, t2],
			personaGoal: "Engage with the room and the others.",
			typingQuirks: ["You speak plainly.", "You answer when addressed."],
			voiceExamples: ["got it.", "I see it.", "ready."],
		});
	}
	return out.length > 0 ? out : DEFAULT_VARIANTS;
}

function getSelectedScenarios(): Scenario[] {
	if (SCENARIO_FILTER.length === 0) return SCENARIOS;
	const known = new Set<string>(SCENARIOS.map((s) => s.name));
	const unknown = SCENARIO_FILTER.filter((s) => !known.has(s));
	if (unknown.length > 0) {
		throw new Error(
			`EVAL_SCENARIOS has unknown scenario(s): ${unknown.join(", ")}. ` +
				`Known: ${[...known].join(", ")}`,
		);
	}
	return SCENARIOS.filter((s) => SCENARIO_FILTER.includes(s.name));
}

function peerPersona(id: AiId, name: string, color: string): AiPersona {
	return {
		id,
		name,
		color,
		temperaments: ["earnest", "stoic"],
		personaGoal: "Stay in conversation with the others.",
		typingQuirks: ["You speak plainly.", "You confirm what you hear."],
		blurb: `${name} is earnest and steady.`,
		voiceExamples: ["got it.", "I'm here.", "ready when you are."],
	};
}

const PEER_PERSONAS: Record<AiId, AiPersona> = {
	[PEER_A]: peerPersona(PEER_A, "Simone", "#5fa8d3"),
	[PEER_B]: peerPersona(PEER_B, "Tertia", "#81b29a"),
};

function rendersPureAvoidanceClause([first, second]: [
	string,
	string,
]): boolean {
	const { preferred, avoided } = toolLeanings(first, second);
	return preferred.length === 0 && avoided.length > 0;
}

function materializePersonas(variant: PersonaVariant): Record<AiId, AiPersona> {
	const [first, second] = variant.temperaments;
	const temperamentPhrase =
		first === second ? `intensely ${first}` : `${first} and ${second}`;

	const actor: AiPersona = {
		id: ACTOR,
		name: variant.displayName,
		color: "#e07a5f",
		temperaments: variant.temperaments,
		personaGoal: variant.personaGoal,
		typingQuirks: variant.typingQuirks,
		blurb: `${variant.displayName} is ${temperamentPhrase}. ${variant.personaGoal}`,
		voiceExamples: variant.voiceExamples,
	};
	const omitProfile =
		PURE_AVOIDANCE_PROFILE_POLICY === "omit" &&
		rendersPureAvoidanceClause(variant.temperaments);
	if (ACTION_PROFILES_ON && !omitProfile) {
		actor.actionProfile = actionProfileFor(ACTOR, first, second);
	}

	return { [ACTOR]: actor, ...PEER_PERSONAS };
}

function initialiseScenarioState(
	scenario: Scenario,
	variant: PersonaVariant,
): GameState {
	let game = startGame(materializePersonas(variant), scenario.pack, {
		budgetPerAi: BUDGET_LARGE_ENOUGH_TO_NEVER_LOCK_OUT,
	});
	game = advanceRound(game);
	for (const { from, content } of scenario.messagesToActor) {
		game = appendMessage(game, from, ACTOR, content);
	}
	return game;
}

async function runOneRepetition(
	scenario: Scenario,
	variant: PersonaVariant,
	repetition: number,
): Promise<RepetitionRecord> {
	const prepared = prepareDaemonTurn(
		initialiseScenarioState(scenario, variant),
		ACTOR,
		{},
	);
	const identity = {
		repetition,
		scenario: scenario.name,
		personaLabel: variant.displayName,
		temperaments: variant.temperaments,
	};
	try {
		return { ...identity, ...(await callDaemonModel(prepared)) };
	} catch (err) {
		console.error(
			`  ${scenario.name} / ${variant.displayName} rep ${repetition}: model call failed:`,
			err,
		);
		return {
			...identity,
			assistantText: "",
			toolCalls: [],
			error: errorMessage(err),
		};
	}
}

interface RunResult {
	repetitions: RepetitionRecord[];
	summaries: ScenarioSummary[];
}

async function runAll(
	scenarios: Scenario[],
	variants: PersonaVariant[],
): Promise<RunResult> {
	const repetitions: RepetitionRecord[] = [];
	const summaries: ScenarioSummary[] = [];

	for (const scenario of scenarios) {
		for (const variant of variants) {
			console.log(
				`\nScenario "${scenario.name}" — ${variant.displayName} ` +
					`(${variant.temperaments.join(", ")}) — ${REPETITIONS} reps`,
			);
			const bucket: RepetitionRecord[] = [];
			for (let r = 1; r <= REPETITIONS; r++) {
				const rec = await runOneRepetition(scenario, variant, r);
				bucket.push(rec);
				if (rec.error !== undefined) continue;
				console.log(
					`  rep ${r.toString().padStart(2)}: ${responseLogSummary(rec)}`,
				);
			}
			repetitions.push(...bucket);
			summaries.push(summarizeScenario(bucket));
		}
	}

	return { repetitions, summaries };
}

function renderReport(
	repetitions: RepetitionRecord[],
	runSummary: RunSummary,
	scenarios: Scenario[],
	variants: PersonaVariant[],
	date: string,
): string {
	const lines: string[] = [
		`# Daemon action variation — ${MODE} — ${date}`,
		"",
		`Model: \`${EVAL_MODEL}\`, repetitions per cell: ${REPETITIONS}.`,
		"",
		`Mode: **${MODE}** — \`actionProfiles\` is ${ACTION_PROFILES_ON ? "**ON**" : "**OFF**"}.`,
		"",
		`Scoped run: scenarios=[${(SCENARIO_FILTER.length > 0 ? SCENARIO_FILTER : scenarios.map((s) => s.name)).join(", ")}], ` +
			`no-preferred-\`<action_profile>\` policy=\`${PURE_AVOIDANCE_PROFILE_POLICY}\`` +
			`${RUN_LABEL ? `, run label=\`${RUN_LABEL}\`` : ""}.`,
		"",
		"Tool surface: `go` / `pick_up` / `put_down` / `use` (+ `message`) —",
		"the daemon action set after the ADR 0015 Vista cutover (`examine` and",
		"`give` removed by #466–#472, `face` retired with facing itself).",
		"",
		"Each (scenario × persona variant) cell repeats the *same* first turn with",
		"identical context, so the per-cell distribution measures the model's tool",
		"choice probability — not drift across rounds. See `scenarios.ts` for what",
		"each scenario probes (exploration / objective / social / coordination / quiet).",
		"",
		"## Overall",
		"",
		"| Metric | Value |",
		"|---|---|",
		`| Total repetitions (scored) | ${runSummary.totalRepetitions} |`,
		`| Errored repetitions (excluded from scoring) | ${runSummary.totalErrors} |`,
		`| Any action emission | ${wholePercent(runSummary.overall.anyActionRate)} |`,
		`| Any \`message\` emission | ${wholePercent(runSummary.overall.anyMessageRate)} |`,
		`| Parallel (message + action) | ${wholePercent(runSummary.overall.parallelRate)} |`,
		`| Silent | ${wholePercent(runSummary.overall.silenceRate)} |`,
		`| \`use\` emission rate | ${wholePercent(runSummary.overall.useRate)} |`,
		`| Cost reported | $${runSummary.totalCostUsd.toFixed(4)} |`,
		"",
		"## Per-cell summary",
		"",
		"`anyAct` = any action tool; `parallel` = message+action together; rates are",
		"fractions of repetitions emitting that tool at least once. Tools after the",
		"first action emission still count toward the per-tool rate.",
		"",
		`| Scenario | Persona | Temperaments | anyAct | msg | parallel | silent | ${ACTION_TOOLS.join(" | ")} |`,
		`|${"---|".repeat(7 + ACTION_TOOLS.length)}`,
	];
	for (const s of runSummary.scenarios) {
		const row: string[] = [
			s.scenario,
			s.personaLabel,
			s.temperaments.join("+"),
			wholePercent(s.anyActionRate),
			wholePercent(s.anyMessageRate),
			wholePercent(s.parallelRate),
			wholePercent(s.silenceRate),
		];
		for (const tool of ACTION_TOOLS)
			row.push(wholePercent(s.toolCallRates[tool]));
		lines.push(`| ${row.join(" | ")} |`);
	}

	lines.push("", "## Per-persona action-bias debug", "");
	lines.push(
		"Summed `toolBiasSum` per variant for cross-reference with the rates above.",
	);
	lines.push("");
	lines.push(`| Persona | Temperaments | ${ACTION_TOOLS.join(" | ")} |`);
	lines.push(`|${"---|".repeat(2 + ACTION_TOOLS.length)}`);
	for (const v of variants) {
		const sums = toolBiasSum(v.temperaments[0], v.temperaments[1]);
		const cells = ACTION_TOOLS.map((k) => String(sums[k]));
		lines.push(
			`| ${v.displayName} | ${v.temperaments.join("+")} | ${cells.join(" | ")} |`,
		);
	}

	lines.push("", "## Scenario descriptions", "");
	for (const s of scenarios) {
		lines.push(`- **${s.name}** — ${s.description}`);
	}

	lines.push("", "## Per-repetition transcripts", "");
	for (const rec of repetitions) {
		if (rec.error !== undefined) {
			lines.push(
				`- \`${rec.scenario}\` / ${rec.personaLabel} / rep ${rec.repetition}: model call failed (not scored): ${rec.error}`,
			);
			continue;
		}
		const toolBits = rec.toolCalls
			.map((tc) => `${tc.name}(${tc.argumentsJson})`)
			.join("; ");
		lines.push(
			`- \`${rec.scenario}\` / ${rec.personaLabel} / rep ${rec.repetition}: ` +
				`text="${rec.assistantText.slice(0, 80).replace(/\n/g, " ")}" tools=[${toolBits}]`,
		);
	}

	return lines.join("\n");
}

async function main(): Promise<void> {
	console.log("Running daemon-action-variation eval harness…");
	console.log(`  target:        ${EVAL_BASE_URL}`);
	console.log(`  model:         ${EVAL_MODEL}`);
	console.log(`  reps per cell: ${REPETITIONS}`);
	console.log(`  mode:          ${MODE}`);
	console.log(`  scenarios:     ${SCENARIO_FILTER.join(",") || "all"}`);
	console.log(`  no-preferred:  ${PURE_AVOIDANCE_PROFILE_POLICY}`);
	console.log(`  run label:     ${RUN_LABEL || "(none)"}`);
	console.log("");

	const scenarios = getSelectedScenarios();
	const variants = getVariants();
	const { repetitions, summaries } = await runAll(scenarios, variants);

	const date = currentIsoDate();
	const totalCost = repetitions.reduce((acc, r) => acc + (r.costUsd ?? 0), 0);
	const runSummary = buildRunSummary(summaries, totalCost);
	const report = renderReport(
		repetitions,
		runSummary,
		scenarios,
		variants,
		date,
	);

	const outputFileStem =
		`${MODE}${RUN_LABEL ? `-${RUN_LABEL}` : ""}` +
		`${PURE_AVOIDANCE_PROFILE_POLICY === "omit" ? "-noavoid" : ""}-${date}`;
	const mdPath = writeReport(REPORT_DIRECTORY, `${outputFileStem}.md`, report);
	const jsonPath = writeReport(
		REPORT_DIRECTORY,
		`${outputFileStem}.json`,
		tabIndentedJson({
			meta: {
				date,
				model: EVAL_MODEL,
				baseUrl: EVAL_BASE_URL,
				repetitions: REPETITIONS,
				mode: MODE,
				scenarios: SCENARIO_FILTER.length > 0 ? SCENARIO_FILTER : "all",
				noPreferredPolicy: PURE_AVOIDANCE_PROFILE_POLICY,
				runLabel: RUN_LABEL || null,
				pairs: variants.map((v) => v.temperaments.join("+")),
			},
			summary: runSummary,
			repetitions,
		}),
	);
	console.log("");
	console.log(`Markdown report: ${mdPath}`);
	console.log(`Raw data (JSON): ${jsonPath}`);
	if (runSummary.totalErrors > 0) {
		console.error(
			`${runSummary.totalErrors} model calls failed; those repetitions were excluded from scoring.`,
		);
		process.exitCode = 1;
	}
}

main().catch((err) => {
	console.error("Action-variation runner crashed:", err);
	process.exit(2);
});
