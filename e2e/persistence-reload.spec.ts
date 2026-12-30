import { expect, type Page } from "@playwright/test";
import {
	activePackOf,
	activeSessionId,
	CARDINAL_DIRECTIONS,
	type CardinalDirection,
	cellOneStepFrom,
	deobfuscateEngineBlob,
	expectListingShowsVistaFrom,
	findRequestForDaemon,
	fulfillSse,
	type GridPosition,
	getAiHandles,
	goToGame,
	isGameplayRequest,
	isOpenRoomCell,
	isRequestForDaemon,
	LIVE_SESSION_SCHEMA_VERSION,
	messageContents,
	obstacleCellsOf,
	panelOf,
	playRoundAfterReload,
	readActiveSessionEngine,
	readDaemonFile,
	readSessionFiles,
	readSessionMeta,
	reloadIntoGame,
	reloadWithEditedEngine,
	renderedPlayerLine,
	requireActiveSessionId,
	routeChatCompletions,
	type SealedEngine,
	type SealedEntity,
	sendMessage,
	systemPromptOf,
	testExpectingNoPageErrors as test,
	toolCallSseBody,
	transcriptOf,
	waitForRound,
	waitForSavedPosition,
} from "./helpers";

const STUB_COMPLETION = "stub reply";

const ROUNDS_PLAYED_BY_THE_ROUND_TRIP = 2;

const RETIRED_ORIENTATION_KEY = /facing/i;

const RETIRED_CONTENT_PACK_ANCHOR_KEY = /landmark/i;

function firstLegalCardinalStep(
	start: GridPosition,
	obstacleCells: GridPosition[],
): { direction: CardinalDirection; destination: GridPosition } {
	for (const direction of CARDINAL_DIRECTIONS) {
		const destination = cellOneStepFrom(start, direction);
		if (isOpenRoomCell(destination, obstacleCells)) {
			return { direction, destination };
		}
	}
	throw new Error(`No legal cardinal step from ${JSON.stringify(start)}`);
}

function lineStartingWith(text: string, prefix: string): string {
	return text.split("\n").find((line) => line.startsWith(prefix)) ?? "";
}

function entityIn(sealed: SealedEngine, entityId: string): SealedEntity {
	const entity = sealed.world.entities.find((e) => e.id === entityId);
	if (!entity) throw new Error(`No entity ${entityId} in engine.dat`);
	return entity;
}

async function readPanelBudgets(
	page: Page,
	ids: readonly string[],
): Promise<Map<string, string | null>> {
	const budgets = new Map<string, string | null>();
	for (const id of ids) {
		const budget = panelOf(page, id).locator(".panel-budget");
		budgets.set(id, await budget.getAttribute("data-budget"));
	}
	return budgets;
}

test("game state and transcripts persist across mid-round reload", async ({
	page,
}) => {
	const { names, ids } = await goToGame(page, { sse: [STUB_COMPLETION] });

	await sendMessage(page, `*${names[0]} hello`);
	const sessionId = await requireActiveSessionId(page);
	await waitForRound(page, sessionId, 1, 15_000);

	expect(
		await activeSessionId(page),
		"active-session pointer must be set",
	).not.toBeNull();
	const meta = await readSessionMeta(page, sessionId);
	expect(meta, "meta.json must be written").not.toBeNull();
	expect(meta?.round).toBeGreaterThanOrEqual(1);

	const preReloadTranscript = await transcriptOf(page, ids[0]).textContent();
	expect(preReloadTranscript).toBeTruthy();
	expect(preReloadTranscript).toContain(renderedPlayerLine("hello"));
	expect(preReloadTranscript).toContain(STUB_COMPLETION);

	const preReloadBudgets = await readPanelBudgets(page, ids);

	await reloadIntoGame(page);

	const { ids: reloadIds } = await getAiHandles(page);

	const postReloadTranscript = await transcriptOf(
		page,
		reloadIds[0],
	).textContent();
	expect(postReloadTranscript).toContain(renderedPlayerLine("hello"));
	expect(postReloadTranscript).toContain(STUB_COMPLETION);
	expect(postReloadTranscript).toBe(preReloadTranscript);

	for (const [aiId, budget] of await readPanelBudgets(page, reloadIds)) {
		expect(budget, `${aiId} budget must match after reload`).toBe(
			preReloadBudgets.get(aiId) ?? "",
		);
	}
});

test("a live-schema session reloads with position, inventory, content state, conversation and perception changes intact", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page, { sse: [STUB_COMPLETION] });

	const sessionId = await requireActiveSessionId(page);
	const created = await readActiveSessionEngine(page);
	expect(
		created.schemaVersion,
		"a new session must stamp the live session schema",
	).toBe(LIVE_SESSION_SCHEMA_VERSION);

	const actorId = ids[0];
	const actorName = names[0];
	const actorStart = created.personaSpatial[actorId]?.position;
	expect(
		actorStart,
		`engine.dat must carry a position for ${actorId}`,
	).toBeTruthy();
	if (!actorStart) throw new Error(`No position for ${actorId} in engine.dat`);

	const createdPack = activePackOf(created);
	expect(createdPack.setting.length).toBeGreaterThan(0);

	const { direction, destination } = firstLegalCardinalStep(
		actorStart,
		obstacleCellsOf(createdPack),
	);

	const stubDecoys = created.world.entities.filter(
		(entity) => entity.kind === "interesting_object",
	);
	expect(
		stubDecoys.length,
		"the stub Content Pack places two decoys",
	).toBeGreaterThanOrEqual(2);
	const [heldItem, destinationItem] = stubDecoys;
	if (!heldItem || !destinationItem) {
		throw new Error("the stub Content Pack must place two decoys");
	}
	await reloadWithEditedEngine(page, (sealed) => {
		entityIn(sealed, heldItem.id).holder = actorId;
		entityIn(sealed, destinationItem.id).holder = destination;
	});

	let goToolCallServed = false;
	await routeChatCompletions(
		page,
		(body) =>
			!goToolCallServed &&
			isGameplayRequest(body) &&
			isRequestForDaemon(body, actorName),
		async (route) => {
			goToolCallServed = true;
			await fulfillSse(route, toolCallSseBody("go", { direction }));
		},
	);

	await sendMessage(page, `*${actorName} go ${direction}!`, {
		timeout: 15_000,
	});

	await waitForSavedPosition(page, sessionId, actorId, destination);

	const afterGo = await readActiveSessionEngine(page);
	expect(afterGo.schemaVersion).toBe(LIVE_SESSION_SCHEMA_VERSION);
	expect(
		afterGo.personaSpatial[actorId]?.position,
		"the live step must persist the actor's position",
	).toEqual(destination);

	const actorFile = await readDaemonFile(page, sessionId, actorId);
	const goEntry = actorFile.conversationLog.find(
		(entry) => entry.kind === "tool-call" && entry.toolName === "go",
	);
	expect(
		goEntry,
		`the actor's DaemonFile must record the go tool call: ` +
			`${JSON.stringify(actorFile.conversationLog)}`,
	).toBeTruthy();
	expect(goEntry?.success, "the live step must have succeeded").toBe(true);
	expect(
		goEntry?.diskDelta ?? "",
		"the step must persist its perception change (diskDelta)",
	).toContain(destinationItem.name);

	const packAfterAnySettingShift = activePackOf(afterGo);

	await reloadIntoGame(page);
	const daemonRequests = await playRoundAfterReload(page, { timeout: 15_000 });

	const actorRequest = findRequestForDaemon(daemonRequests, actorName);
	const systemPrompt = systemPromptOf(actorRequest);
	const allContent = messageContents(actorRequest).join("\n");
	const toolResults = messageContents({
		messages: (actorRequest.messages ?? []).filter((m) => m.role === "tool"),
	}).join("\n");

	expectListingShowsVistaFrom(
		allContent,
		destination,
		packAfterAnySettingShift.wallName,
	);

	expect(
		lineStartingWith(allContent, "Your cell contains:"),
		`The restored position must be the cell the step landed on.\n${allContent}`,
	).toContain(destinationItem.name);
	expect(
		lineStartingWith(allContent, "You are holding:"),
		`The held entity must restore as inventory.\n${allContent}`,
	).toContain(heldItem.name);

	const authoredSettings = [
		...created.contentPacksA,
		...created.contentPacksB,
	].map((pack) => pack.setting);
	expect(systemPrompt).toContain("<setting>");
	expect(
		authoredSettings.some((setting) => systemPrompt.includes(setting)),
		`Expected an authored setting in the system prompt.\n` +
			`Settings: ${JSON.stringify(authoredSettings)}\n${systemPrompt}`,
	).toBe(true);

	expect(allContent).toContain(`[Round 0] blue dms you: go ${direction}!`);

	expect(
		toolResults,
		"the persisted perception change must reappear as a <noticed> block",
	).toContain("<noticed>");
	expect(toolResults).toContain(destinationItem.name);

	await waitForRound(page, sessionId, ROUNDS_PLAYED_BY_THE_ROUND_TRIP);
	const { "engine.dat": engineBlob = "", ...plainFiles } =
		await readSessionFiles(page, sessionId);
	const savedText = [
		...Object.values(plainFiles),
		deobfuscateEngineBlob(engineBlob),
	].join("\n");
	expect(savedText).not.toMatch(RETIRED_ORIENTATION_KEY);
	expect(savedText).not.toMatch(RETIRED_CONTENT_PACK_ANCHOR_KEY);

	const resaved = await readActiveSessionEngine(page);
	expect(resaved.schemaVersion).toBe(LIVE_SESSION_SCHEMA_VERSION);
	expect(resaved.personaSpatial[actorId]?.position).toEqual(destination);
	expect(entityIn(resaved, heldItem.id).holder).toBe(actorId);
	expect(entityIn(resaved, destinationItem.id).holder).toEqual(destination);
	expect(
		authoredSettings,
		"the re-saved active pack must still be one of the authored packs",
	).toContain(activePackOf(resaved).setting);
});
