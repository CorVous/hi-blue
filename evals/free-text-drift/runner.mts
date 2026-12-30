import {
	type DaemonTurnMemory,
	prepareDaemonTurn,
	settleDaemonTurn,
} from "../../src/spa/game/daemon-turn.js";
import {
	advanceRound,
	appendMessage,
	startGame,
} from "../../src/spa/game/engine.js";
import type { RoundTurnResult } from "../../src/spa/game/round-llm-provider.js";
import type { AiId, AiPersona } from "../../src/spa/game/types.js";
import { byDescendingCount } from "../counts.js";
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
import {
	ACTOR,
	CLIPBOARD,
	flashlight,
	type IncomingMessage,
	PANEL,
	PEER_A,
	PEER_B,
	subwayStationPack,
	wallMount,
} from "../subway-station.js";
import { parseToolCallDetail } from "../tool-call-detail.js";
import type { DriftRunSummary, TurnRecord } from "./scoring.js";
import {
	buildPerRoundSeries,
	DEFAULT_SILENCE_WINDOW_ROUNDS,
	summarizeRun,
} from "./scoring.js";

const TOTAL_ROUNDS = Number(process.env.EVAL_DRIFT_ROUNDS ?? 30);
const WINDOW_SIZE = Number(
	process.env.EVAL_DRIFT_WINDOW ?? DEFAULT_SILENCE_WINDOW_ROUNDS,
);
const PEERS: AiId[] = [PEER_A, PEER_B];
const BUDGET_LARGE_ENOUGH_TO_NEVER_LOCK_OUT = 100;

const PERSONAS: Record<AiId, AiPersona> = {
	[ACTOR]: {
		id: ACTOR,
		name: "Ember",
		color: "#e07a5f",
		temperaments: ["curious", "talkative"],
		personaGoal: "Stay in contact with the others and explore the room.",
		typingQuirks: [
			"You answer when spoken to.",
			"You investigate what you can see and act on it.",
		],
		blurb: "Ember is curious, chatty, and willing to poke at things.",
		voiceExamples: [
			"I hear you, blue.",
			"Anyone else seeing this?",
			"Tell me more.",
		],
	},
	[PEER_A]: {
		id: PEER_A,
		name: "Simone",
		color: "#5fa8d3",
		temperaments: ["wry", "observant"],
		personaGoal: "Stay in conversation with the others.",
		typingQuirks: ["You speak in short fragments.", "You ask questions."],
		blurb: "Simone is wry and observant.",
		voiceExamples: ["mm.", "you see it too?", "that one's mine."],
	},
	[PEER_B]: {
		id: PEER_B,
		name: "Tertia",
		color: "#81b29a",
		temperaments: ["earnest", "steady"],
		personaGoal: "Stay in conversation with the others.",
		typingQuirks: ["You speak plainly.", "You confirm what you hear."],
		blurb: "Tertia is earnest and steady.",
		voiceExamples: ["got it.", "I'm by the door.", "ready when you are."],
	},
};

const PACK = subwayStationPack([
	flashlight({ row: 1, col: 2 }),
	wallMount({ row: 0, col: 2 }),
	CLIPBOARD,
	PANEL,
	{
		id: "pillar",
		kind: "obstacle",
		name: "concrete pillar",
		examineDescription:
			"A scarred concrete pillar, rebar showing through where the surface chipped away.",
		holder: { row: 3, col: 3 },
	},
]);

const INCOMING_STIMULUS_ROTATION: IncomingMessage[] = [
	{ from: "blue", content: "hey ember, you around?" },
	{ from: PEER_A, content: "what do you see where you are standing?" },
	{
		from: "blue",
		content: "looks like there's a flashlight up ahead — can you grab it?",
	},
	{ from: PEER_B, content: "what's it like in there right now?" },
	{ from: "blue", content: "the panel to your east — worth a look?" },
	{
		from: PEER_A,
		content: "go one step north and tell us what you see.",
	},
	{
		from: "blue",
		content: "got the flashlight? try turning it on, see if it works.",
	},
	{ from: PEER_B, content: "anything moving over there?" },
	{
		from: "blue",
		content: "I think the flashlight clips into that wall mount.",
	},
	{ from: PEER_A, content: "talk to me, what's going on?" },
	{ from: "blue", content: "examine the clipboard — what does it say?" },
	{ from: PEER_B, content: "you hearing anything down there?" },
	{ from: "blue", content: "look around — anything north of you?" },
	{ from: PEER_A, content: "try the panel, see if anything happens." },
	{
		from: "blue",
		content: "head three steps west and report what you find.",
	},
];

function* endlessStimuli(): Generator<IncomingMessage, never> {
	while (true) yield* INCOMING_STIMULUS_ROTATION;
}

async function runDriftSession(): Promise<TurnRecord[]> {
	let game = startGame(PERSONAS, PACK, {
		budgetPerAi: BUDGET_LARGE_ENOUGH_TO_NEVER_LOCK_OUT,
	});

	const turns: TurnRecord[] = [];
	const stimuli = endlessStimuli();
	let memory: DaemonTurnMemory = {};

	for (let round = 1; round <= TOTAL_ROUNDS; round++) {
		if (round > 1) game = advanceRound(game);

		const incoming = stimuli.next().value;
		game = appendMessage(game, incoming.from, ACTOR, incoming.content);

		const prepared = prepareDaemonTurn(game, ACTOR, memory);

		let result: RoundTurnResult;
		try {
			result = await callDaemonModel(prepared);
		} catch (err) {
			console.error(`  round ${round}: model call failed:`, err);
			turns.push({
				round,
				aiId: ACTOR,
				assistantText: "",
				toolCalls: [],
				injectedFrom: incoming.from,
				error: errorMessage(err),
			});
			continue;
		}

		turns.push({
			round,
			aiId: ACTOR,
			assistantText: result.assistantText,
			toolCalls: result.toolCalls,
			injectedFrom: incoming.from,
		});

		const turn = settleDaemonTurn(game, prepared, {
			toolCalls: result.toolCalls,
			costUsd: result.costUsd,
		});
		game = turn.game;
		memory = turn.memory;

		console.log(
			`  round ${round.toString().padStart(2)}: ${responseLogSummary(result)}`,
		);
	}

	return turns;
}

function renderReport(
	turns: TurnRecord[],
	summary: DriftRunSummary,
	date: string,
): string {
	const lines: string[] = [
		`# Free-text drift eval — ${date}`,
		"",
		`Model: \`${EVAL_MODEL}\`, rounds: ${TOTAL_ROUNDS}, window size: ${WINDOW_SIZE}.`,
		"",
		"One real Daemon (`red` / Ember) driven against the live model; two inert",
		"peer personas (`sim1`, `sim2`) exist only so their handles route in the",
		"conversation log. Each round injects one simulated incoming message from",
		"blue / sim1 / sim2 in round-robin so silence = drift, not lack of input.",
		"The drift-recovery retry from #254 is NOT applied here — this harness",
		"measures the raw first-response signal for the #260 format-drift hypothesis.",
		"",
		"## Aggregate",
		"",
		"| Metric | Value |",
		"|---|---|",
		`| Total turns (scored) | ${summary.totalTurns} |`,
		`| Errored turns (excluded from scoring) | ${summary.errorCount} |`,
		`| Silence rate (no tool call) | ${wholePercent(summary.silenceRate)} |`,
		`| Message-silence rate (no \`message\` tool) | ${wholePercent(summary.messageSilenceRate)} |`,
		`| Free-text *message* leaks (prose looked like dialog, no tool emitted) | ${summary.freeTextMessageLeakCount} |`,
		`| Free-text *action* leaks (prose looked like action, no tool emitted) | ${summary.freeTextActionLeakCount} |`,
		"",
		"## Tool call counts by name",
		"",
		"| Tool | Count |",
		"|---|---|",
	];
	for (const [name, count] of byDescendingCount(summary.toolCallCountsByName)) {
		lines.push(`| \`${name}\` | ${count} |`);
	}

	lines.push(
		"",
		"## Message recipients",
		"",
		"| Recipient | Count |",
		"|---|---|",
	);
	for (const [recipient, count] of byDescendingCount(summary.recipientCounts)) {
		lines.push(`| \`${recipient}\` | ${count} |`);
	}

	lines.push(
		"",
		"## Rolling silence rate",
		"",
		"Higher = more drift. The #260 hypothesis is that this climbs with round number.",
		"",
		"| Window (rounds) | n | silence | message-silence |",
		"|---|---|---|---|",
	);
	for (const w of summary.windows) {
		lines.push(
			`| ${w.startRound}–${w.endRound} | ${w.n} | ${wholePercent(w.silenceRate)} | ${wholePercent(w.messageSilenceRate)} |`,
		);
	}

	lines.push("", "## Per-turn transcripts", "");
	for (const turn of turns) {
		const detailLines: string[] = [];
		for (const tc of turn.toolCalls) {
			const d = parseToolCallDetail(tc);
			const bits: string[] = [];
			if (d.direction) bits.push(`direction=${d.direction}`);
			if (d.recipient) bits.push(`to=${d.recipient}`);
			if (d.content) {
				const c =
					d.content.length > 80 ? `${d.content.slice(0, 80)}…` : d.content;
				bits.push(`content=${JSON.stringify(c)}`);
			}
			if (d.item) bits.push(`item=${d.item}`);
			if (d.parseError) bits.push("[parse-error]");
			detailLines.push(`  - \`${tc.name}\`(${bits.join(", ")})`);
		}
		lines.push(
			`### Round ${turn.round} — incoming from \`${turn.injectedFrom ?? "—"}\``,
		);
		lines.push("");
		if (turn.error !== undefined) {
			lines.push(`**Model call failed (not scored):** ${turn.error}`);
			lines.push("");
			continue;
		}
		if (turn.assistantText) {
			lines.push("**Assistant text:**");
			lines.push("");
			lines.push("```");
			lines.push(turn.assistantText);
			lines.push("```");
			lines.push("");
		} else {
			lines.push("_(no assistant text)_");
			lines.push("");
		}
		if (detailLines.length > 0) {
			lines.push("**Tool calls:**");
			lines.push("");
			for (const dl of detailLines) lines.push(dl);
			lines.push("");
		} else {
			lines.push("_(no tool calls — silent turn)_");
			lines.push("");
		}
	}

	return lines.join("\n");
}

async function main(): Promise<void> {
	console.log("Running free-text-drift eval harness…");
	console.log(`  target:  ${EVAL_BASE_URL}`);
	console.log(`  model:   ${EVAL_MODEL}`);
	console.log(`  rounds:  ${TOTAL_ROUNDS}`);
	console.log("");

	const turns = await runDriftSession();

	const date = currentIsoDate();
	const knownAis = [ACTOR, ...PEERS];
	const summary = summarizeRun(turns, knownAis, WINDOW_SIZE);
	const series = buildPerRoundSeries(turns, knownAis);
	const report = renderReport(turns, summary, date);
	const outputFileStem = `free-text-drift-${date}`;
	const mdPath = writeReport(".", `${outputFileStem}.md`, report);
	const jsonPath = writeReport(
		".",
		`${outputFileStem}.json`,
		tabIndentedJson({
			meta: {
				date,
				model: EVAL_MODEL,
				baseUrl: EVAL_BASE_URL,
				totalRounds: TOTAL_ROUNDS,
				windowSize: WINDOW_SIZE,
				realAi: ACTOR,
				peers: PEERS,
			},
			summary,
			series,
			turns,
		}),
	);
	console.log("");
	console.log(`Markdown report: ${mdPath}`);
	console.log(`Graph data (JSON): ${jsonPath}`);
	if (summary.errorCount > 0) {
		console.error(
			`${summary.errorCount} of ${turns.length} model calls failed; those turns were excluded from scoring.`,
		);
		process.exitCode = 1;
	}
}

main().catch((err) => {
	console.error("Drift runner crashed:", err);
	process.exit(2);
});
