import { type BrowserContext, expect, type Page } from "@playwright/test";
import {
	type AiHandles,
	ARCHIVE_PREFIX,
	activeSessionId,
	CHANGED_IN_ANOTHER_TAB,
	collectPageErrors,
	ENDGAME_CHOICES,
	expectNoPageErrors,
	holdChatCompletions,
	isDualContentPackRequest,
	listSessionIds,
	reachEndgame,
	readSessionMeta,
	readStoredDaemonLogs,
	releaseAndSettle,
	renderedPlayerLine,
	requireActiveSessionId,
	SKIP_DIALUP_URL,
	sendMessage,
	storeOpenRouterKeyOnInit,
	stubChatCompletions,
	testExpectingNoPageErrors as test,
	transcriptOf,
	waitForRoundSettled,
} from "./helpers";

const CONTINUED_LINE = "played on after continue";

interface TwoTabs extends AiHandles {
	tabA: Page;
	tabB: Page;
	tabBErrors: Error[];
	sessionId: string;
}

async function openEndgameInTwoTabs(
	context: BrowserContext,
	tabA: Page,
): Promise<TwoTabs> {
	await storeOpenRouterKeyOnInit(tabA);
	const { ids, names } = await reachEndgame(tabA);
	const sessionId = await requireActiveSessionId(tabA);
	await tabA.goto(SKIP_DIALUP_URL);
	await expect(tabA.locator("#endgame")).toBeVisible({ timeout: 15_000 });

	const tabB = await context.newPage();
	await tabB.addInitScript(() => {
		const muteFlag = "__muteStorageEvents";
		window.addEventListener(
			"storage",
			(event) => {
				if ((window as unknown as Record<string, unknown>)[muteFlag]) {
					event.stopImmediatePropagation();
				}
			},
			true,
		);
	});
	await stubChatCompletions(tabB);
	await tabB.goto(SKIP_DIALUP_URL);
	await expect(tabB.locator("#endgame")).toBeVisible({ timeout: 15_000 });
	const tabBErrors = collectPageErrors(tabB);
	return { tabA, tabB, tabBErrors, sessionId, ids, names };
}

function muteStorageEvents(page: Page): Promise<void> {
	return page.evaluate(() => {
		(window as unknown as Record<string, unknown>).__muteStorageEvents = true;
	});
}

async function continueAndPlayRoundInTabA(tabs: TwoTabs): Promise<void> {
	const { tabA, sessionId, names } = tabs;
	await tabA.locator("#endgame-continue-btn").click();
	await expect(tabA.locator("#composer")).toBeVisible({ timeout: 15_000 });
	await expect(tabA.locator("#endgame")).toBeHidden();
	await sendMessage(tabA, `*${names[0]} ${CONTINUED_LINE}`);
	await expect
		.poll(() => readStoredDaemonLogs(tabA, sessionId), { timeout: 15_000 })
		.toContain(CONTINUED_LINE);
	await waitForRoundSettled(tabA);
}

async function expectTabAsGameKept(tabs: TwoTabs): Promise<void> {
	const { tabA, sessionId } = tabs;
	expect(await activeSessionId(tabA)).toBe(sessionId);
	expect(await listSessionIds(tabA)).toEqual([sessionId]);
	expect(await listSessionIds(tabA, ARCHIVE_PREFIX)).toEqual([]);
	expect(await readStoredDaemonLogs(tabA, sessionId)).toContain(CONTINUED_LINE);
	expect((await readSessionMeta(tabA, sessionId))?.epoch).toBe(2);
}

async function expectTabBShowsTabAsGame(tabs: TwoTabs): Promise<void> {
	const { tabB, ids } = tabs;
	await expect(tabB.locator("#endgame")).toBeHidden({ timeout: 15_000 });
	await expect(tabB.locator("#composer")).toBeVisible();
	await expect(transcriptOf(tabB, ids[0])).toContainText(
		renderedPlayerLine(CONTINUED_LINE),
	);
}

async function expectTabBWarnedAndShowingTabAsGame(
	tabs: TwoTabs,
): Promise<void> {
	await expect(tabs.tabB.locator("#persistence-warning")).toContainText(
		CHANGED_IN_ANOTHER_TAB,
		{ timeout: 15_000 },
	);
	await expectTabBShowsTabAsGame(tabs);
	await expectTabAsGameKept(tabs);
}

test("an idle endgame tab re-renders when another tab continues the game", async ({
	context,
	page,
}) => {
	const tabs = await openEndgameInTwoTabs(context, page);

	await continueAndPlayRoundInTabA(tabs);

	await expectTabBShowsTabAsGame(tabs);
	await expect(tabs.tabB.locator("#persistence-warning")).toBeHidden();
	await expectTabAsGameKept(tabs);

	await expectNoPageErrors(tabs.tabB, tabs.tabBErrors);
});

for (const choice of [ENDGAME_CHOICES.newDaemons, ENDGAME_CHOICES.continue]) {
	test(`${choice.name} from a stale endgame tab leaves the other tab's continued game alone`, async ({
		context,
		page,
	}) => {
		const tabs = await openEndgameInTwoTabs(context, page);
		const generation = await holdChatCompletions(
			tabs.tabB,
			isDualContentPackRequest,
		);
		await muteStorageEvents(tabs.tabB);

		await continueAndPlayRoundInTabA(tabs);
		await expect(tabs.tabB.locator("#endgame")).toBeVisible();
		await tabs.tabB.locator(choice.button).click();

		await expectTabBWarnedAndShowingTabAsGame(tabs);
		expect(generation.requestCount()).toBe(0);
		generation.release();

		await expectNoPageErrors(tabs.tabB, tabs.tabBErrors);
	});
}

for (const choice of [ENDGAME_CHOICES.sameDaemons, ENDGAME_CHOICES.continue]) {
	test(`${choice.name} started before another tab continued is refused when its room arrives`, async ({
		context,
		page,
	}) => {
		const tabs = await openEndgameInTwoTabs(context, page);
		const generation = await holdChatCompletions(
			tabs.tabB,
			isDualContentPackRequest,
		);

		await tabs.tabB.locator(choice.button).click();
		await expect.poll(generation.requestCount).toBeGreaterThan(0);

		await continueAndPlayRoundInTabA(tabs);

		await releaseAndSettle(tabs.tabB, generation);

		await expectTabBWarnedAndShowingTabAsGame(tabs);

		await expectNoPageErrors(tabs.tabB, tabs.tabBErrors);
	});
}
