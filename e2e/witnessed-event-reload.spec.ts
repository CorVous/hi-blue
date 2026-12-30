import { expect } from "@playwright/test";
import {
	activePackOf,
	CARDINAL_DIRECTIONS,
	type CardinalDirection,
	cellOneStepFrom,
	expectListingShowsVistaFrom,
	findRequestForDaemon,
	fulfillSse,
	type GridPosition,
	goToGame,
	inVista,
	isGameplayRequest,
	isOpenRoomCell,
	isRequestForDaemon,
	messageContents,
	obstacleCellsOf,
	playRoundAfterReload,
	readActiveSessionEngine,
	readDaemonFile,
	reloadIntoGame,
	reloadWithEditedEngine,
	requireActiveSessionId,
	routeChatCompletions,
	type SealedEngine,
	sendMessage,
	sseBody,
	stubChatCompletions,
	testExpectingNoPageErrors as test,
	toolCallSseBody,
	waitForRound,
} from "./helpers";

const FIRST_ROUND_AFTER_RELOAD = 0;

const REPLY_THAT_LOGS_NOTHING = sseBody({
	choices: [{ delta: { content: "stub reply" } }],
});

type SpatialByDaemon = SealedEngine["personaSpatial"];

interface Step {
	actorId: string;
	direction: CardinalDirection;
	start: GridPosition;
	destination: GridPosition;
}

interface WalkPlan extends Step {
	witnessId: string;
	witnessPosition: GridPosition;
}

function legalSteps(
	spatials: SpatialByDaemon,
	obstacles: GridPosition[],
): Step[] {
	return Object.entries(spatials).flatMap(([actorId, { position: start }]) =>
		CARDINAL_DIRECTIONS.map((direction) => ({
			actorId,
			direction,
			start,
			destination: cellOneStepFrom(start, direction),
		})).filter(({ destination }) => isOpenRoomCell(destination, obstacles)),
	);
}

function findStepSomeoneAlreadySees(
	steps: Step[],
	spatials: SpatialByDaemon,
): WalkPlan | null {
	for (const step of steps) {
		for (const [witnessId, { position }] of Object.entries(spatials)) {
			if (witnessId === step.actorId) continue;
			if (inVista(position, step.destination)) {
				return { ...step, witnessId, witnessPosition: position };
			}
		}
	}
	return null;
}

function cellBehind({ start, destination }: Step): GridPosition {
	return {
		row: 2 * start.row - destination.row,
		col: 2 * start.col - destination.col,
	};
}

function findStepWithRoomForAWitnessBehind(
	steps: Step[],
	spatials: SpatialByDaemon,
	obstacles: GridPosition[],
): WalkPlan | null {
	for (const step of steps) {
		const witnessPosition = cellBehind(step);
		const witnessId = Object.keys(spatials).find((id) => id !== step.actorId);
		if (witnessId && isOpenRoomCell(witnessPosition, obstacles)) {
			return { ...step, witnessId, witnessPosition };
		}
	}
	return null;
}

function planWitnessedStep(
	spatials: SpatialByDaemon,
	obstacles: GridPosition[],
): WalkPlan {
	const steps = legalSteps(spatials, obstacles);
	const plan =
		findStepSomeoneAlreadySees(steps, spatials) ??
		findStepWithRoomForAWitnessBehind(steps, spatials, obstacles);
	if (!plan) {
		throw new Error(
			`Could not find any walk another Daemon can witness.\n` +
				`Spatial layout: ${JSON.stringify(spatials, null, 2)}\n` +
				`Obstacles: ${JSON.stringify(obstacles, null, 2)}`,
		);
	}
	return plan;
}

test("live go tool-call produces witnessed-event that survives reload and appears in witness system prompt", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page);

	const sessionId = await requireActiveSessionId(page);
	const created = await readActiveSessionEngine(page);
	const createdPack = activePackOf(created);
	if (Object.keys(created.personaSpatial ?? {}).length === 0)
		throw new Error("No initial spatial data in engine.dat");

	const plan = planWitnessedStep(
		created.personaSpatial,
		obstacleCellsOf(createdPack),
	);
	const { actorId, direction, witnessId } = plan;
	const nameOf = (aiId: string): string => {
		const name = names[ids.indexOf(aiId)];
		if (!name) throw new Error(`Could not resolve a name for ${aiId}`);
		return name;
	};
	const actorName = nameOf(actorId);
	const witnessName = nameOf(witnessId);

	await reloadWithEditedEngine(page, (sealed) => {
		const witness = sealed.personaSpatial[witnessId];
		if (!witness) throw new Error(`No position for ${witnessId}`);
		witness.position = plan.witnessPosition;
	});

	await routeChatCompletions(page, isGameplayRequest, (route, body) =>
		fulfillSse(
			route,
			isRequestForDaemon(body, actorName)
				? toolCallSseBody("go", { direction })
				: REPLY_THAT_LOGS_NOTHING,
		),
	);

	await sendMessage(page, `*${actorName} go ${direction}!`, {
		timeout: 15_000,
	});

	await waitForRound(page, sessionId, FIRST_ROUND_AFTER_RELOAD + 1);

	const { conversationLog } = await readDaemonFile(page, sessionId, witnessId);
	const witnessedStep = conversationLog.find(
		(entry) => entry.kind === "witnessed-event" && entry.actor === actorId,
	);
	expect(
		witnessedStep,
		`Expected a witnessed-event entry in witness's DaemonFile before reload. ` +
			`conversationLog: ${JSON.stringify(conversationLog, null, 2)}`,
	).toBeDefined();
	expect(
		witnessedStep?.actionKind,
		"the witnessed event must record the observable action kind",
	).toBe("go");
	expect(
		witnessedStep?.direction,
		`the witnessed movement must record the cardinal step ` +
			`(planned ${direction}); entry: ${JSON.stringify(witnessedStep)}`,
	).toBe(direction);

	await reloadIntoGame(page);
	await stubChatCompletions(page);
	const daemonRequests = await playRoundAfterReload(page, { timeout: 15_000 });

	const witnessPrompt = messageContents(
		findRequestForDaemon(daemonRequests, witnessName),
	).join("\n");
	const actorPrompt = messageContents(
		findRequestForDaemon(daemonRequests, actorName),
	).join("\n");

	const expectedLine = `[Round ${FIRST_ROUND_AFTER_RELOAD}] You watch *${actorId} walk ${direction}.`;
	expect(
		witnessPrompt,
		`Expected witnessed-event line not found in witness messages. ` +
			`plan: ${JSON.stringify(plan)}`,
	).toContain(expectedLine);
	expect(
		actorPrompt,
		"Actor must not have the witnessed-event line in their messages",
	).not.toContain(expectedLine);

	expectListingShowsVistaFrom(
		actorPrompt,
		plan.destination,
		createdPack.wallName,
	);
});
