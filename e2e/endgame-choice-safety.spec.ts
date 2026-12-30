import { expect, type Page } from "@playwright/test";
import {
	ARCHIVE_PREFIX,
	activeSessionId,
	ENDGAME_CHOICES,
	expectView,
	holdChatCompletions,
	isDualContentPackRequest,
	listSessionIds,
	loadSeededSession,
	reachEndgame,
	readSessionFiles,
	releaseAndSettle,
	requireActiveSessionId,
	seedOkSession,
	sessionFileKey,
	storeOpenRouterKeyOnInit,
	testExpectingNoPageErrors as test,
	writeStorageItems,
} from "./helpers";

const SESSION_B = "0xBBBB";

for (const choice of [ENDGAME_CHOICES.sameDaemons, ENDGAME_CHOICES.continue]) {
	test(`${choice.name} leaves a session the player loaded meanwhile untouched`, async ({
		page,
	}) => {
		await storeOpenRouterKeyOnInit(page);

		await reachEndgame(page);
		const endedSessionId = await requireActiveSessionId(page);
		await seedOkSession(page, SESSION_B);
		const sessionBBefore = await readSessionFiles(page, SESSION_B);
		const generation = await holdChatCompletions(
			page,
			isDualContentPackRequest,
		);

		await page.locator(choice.button).click();
		await expect.poll(generation.requestCount).toBeGreaterThan(0);
		await loadSeededSession(page, SESSION_B);

		await releaseAndSettle(page, generation);

		expect(await activeSessionId(page)).toBe(SESSION_B);
		expect(await readSessionFiles(page, SESSION_B)).toEqual(sessionBBefore);
		expect(await listSessionIds(page)).toEqual(
			[endedSessionId, SESSION_B].sort(),
		);
		expect(await listSessionIds(page, ARCHIVE_PREFIX)).toEqual([]);
		await expectView(page, "game");
		await expect(page.locator("#endgame")).toBeHidden();
	});
}

for (const choice of [
	ENDGAME_CHOICES.newDaemons,
	ENDGAME_CHOICES.sameDaemons,
]) {
	test(`${choice.name} keeps the finished game and shows why when archiving fails`, async ({
		page,
	}) => {
		await reachEndgame(page);
		const endedSessionId = await requireActiveSessionId(page);
		await writeStorageItems(page, {
			[sessionFileKey(endedSessionId, "meta.json")]: "{not json",
		});

		await page.locator(choice.button).click();

		await expect(page.locator("#endgame-choice-status")).toContainText(
			"could not archive this game",
			{ timeout: 15_000 },
		);
		await expect(page.locator(choice.button)).toBeEnabled();
		await expect(page.locator("#endgame")).toBeVisible();
		expect(await activeSessionId(page)).toBe(endedSessionId);
		expect(await listSessionIds(page)).toEqual([endedSessionId]);
	});
}

async function reachEndgameWithTornFinalSave(page: Page): Promise<string> {
	await reachEndgame(page);
	const endedSessionId = await requireActiveSessionId(page);
	await writeStorageItems(page, {
		[sessionFileKey(endedSessionId, "saving")]: "stuck",
	});
	return endedSessionId;
}

test("New daemons moves on from a torn final save without archiving it", async ({
	page,
}) => {
	const endedSessionId = await reachEndgameWithTornFinalSave(page);

	await page.locator("#endgame-new-daemons-btn").click();

	await expectView(page, "start", { timeout: 15_000 });
	await expect(page.locator("#endgame")).toBeHidden();
	expect(await listSessionIds(page, ARCHIVE_PREFIX)).toEqual([]);
	expect(await listSessionIds(page)).not.toContain(endedSessionId);
});

test("Same daemons notes a torn final save before building the new room", async ({
	page,
}) => {
	const endedSessionId = await reachEndgameWithTornFinalSave(page);
	const generation = await holdChatCompletions(page, isDualContentPackRequest);

	await page.locator("#endgame-same-daemons-btn").click();
	await expect.poll(generation.requestCount).toBeGreaterThan(0);
	await expect(page.locator("#endgame-choice-status")).toContainText(
		"last save was incomplete, so it was not archived",
	);

	generation.release();
	await expectView(page, "game");
	await expect(page.locator("#endgame")).toBeHidden({ timeout: 15_000 });
	await expect(page.locator("#composer")).toBeVisible();
	expect(await listSessionIds(page, ARCHIVE_PREFIX)).toEqual([]);
	const sessionsAfter = await listSessionIds(page);
	expect(sessionsAfter).not.toContain(endedSessionId);
	expect(sessionsAfter).toHaveLength(1);
	expect(await activeSessionId(page)).toBe(sessionsAfter[0]);
});
