import { expect, type Page } from "@playwright/test";
import {
	ARCHIVE_PREFIX,
	activeSessionId,
	expectView,
	fulfillApiError,
	holdChatCompletions,
	isDualContentPackRequest,
	listSessionIds,
	logIn,
	openPicker,
	reachEndgame,
	releaseAndSettle,
	requireActiveSessionId,
	routeChatCompletions,
	SKIP_DIALUP_URL,
	sessionFileKey,
	sessionRow,
	storeOpenRouterKeyOnInit,
	testExpectingNoPageErrors as test,
} from "./helpers";

const SPINNING_UP = "spinning up a new room…";

interface ArchivedAndPlaying {
	archivedId: string;
	playingId: string;
}

async function archiveOneGameAndStartAnother(
	page: Page,
): Promise<ArchivedAndPlaying> {
	await storeOpenRouterKeyOnInit(page);
	await reachEndgame(page);
	const archivedId = await requireActiveSessionId(page);
	await page.locator("#endgame-new-daemons-btn").click();
	await expectView(page, "start", { timeout: 15_000 });
	await logIn(page, { beginTimeoutMs: 15_000, gameViewTimeoutMs: 15_000 });
	await expect(page.locator("#composer")).toBeVisible();
	expect(await listSessionIds(page, ARCHIVE_PREFIX)).toEqual([archivedId]);
	return { archivedId, playingId: await requireActiveSessionId(page) };
}

async function closePickerWithEscape(page: Page): Promise<void> {
	await page.keyboard.press("Escape");
	await expectView(page, "game");
}

test("continue with new room runs once, survives the picker closing, and does not take over the game the player went back to", async ({
	page,
}) => {
	const { archivedId, playingId } = await archiveOneGameAndStartAnother(page);
	const generation = await holdChatCompletions(page, isDualContentPackRequest);

	await openPicker(page);
	const row = sessionRow(page, archivedId);
	const continueBtn = row.locator(".session-continue-btn");
	const status = row.locator(".session-continue-status");
	await continueBtn.click();
	await expect.poll(generation.requestCount).toBe(1);
	await expect(status).toHaveText(SPINNING_UP);

	await closePickerWithEscape(page);
	await openPicker(page);
	await expect(continueBtn).toBeDisabled();
	await expect(status).toHaveText(SPINNING_UP);
	await continueBtn.click({ force: true });
	await closePickerWithEscape(page);

	await releaseAndSettle(page, generation);

	expect(generation.requestCount()).toBe(1);
	expect(await activeSessionId(page)).toBe(playingId);
	await expectView(page, "game");
	await expect(page.locator("#composer")).toBeVisible();
	const sessionIds = await listSessionIds(page);
	expect(sessionIds).toHaveLength(2);
	expect(sessionIds).toContain(playingId);
	const seededId = sessionIds.find((id) => id !== playingId) ?? "";

	await openPicker(page);
	await expect(sessionRow(page, seededId)).toBeVisible();
	await expect(status).toContainText("new room ready");
	await expect(continueBtn).toBeEnabled();
});

test("continue with new room says why on the row when the content pack is refused", async ({
	page,
}) => {
	const { archivedId, playingId } = await archiveOneGameAndStartAnother(page);
	let contentPackRequests = 0;
	await routeChatCompletions(page, isDualContentPackRequest, async (route) => {
		contentPackRequests += 1;
		await fulfillApiError(route, 402, {
			message: "Insufficient credits",
			code: 402,
		});
	});

	await openPicker(page);
	const row = sessionRow(page, archivedId);
	await row.locator(".session-continue-btn").click();

	const status = row.locator(".session-continue-status");
	await expect(status).toContainText("could not spin up a new room", {
		timeout: 15_000,
	});
	await expect(status).toContainText("Insufficient credits");
	await expect(row.locator(".session-continue-btn")).toBeEnabled();
	expect(contentPackRequests).toBe(1);
	expect(await activeSessionId(page)).toBe(playingId);
	expect(await listSessionIds(page)).toEqual([playingId]);
	await expectView(page, "sessions");
});

test("continue with new room takes the player in when a broken active session forced the sessions screen", async ({
	page,
}) => {
	const { archivedId, playingId } = await archiveOneGameAndStartAnother(page);
	await page.evaluate(
		(key) => localStorage.removeItem(key),
		sessionFileKey(playingId, "engine.dat"),
	);
	await page.goto(SKIP_DIALUP_URL);
	await expectView(page, "sessions");
	await expect(page.locator("main")).toHaveAttribute("data-reason", "broken");
	await expect(page.locator("#sessions-banner")).toContainText("unreadable");

	await sessionRow(page, archivedId).locator(".session-continue-btn").click();

	await expectView(page, "game", { timeout: 15_000 });
	await expect(page.locator("#composer")).toBeVisible();
	const enteredId = await requireActiveSessionId(page);
	expect(enteredId).not.toBe(playingId);
	expect(await listSessionIds(page)).toEqual(
		expect.arrayContaining([playingId, enteredId]),
	);
	expect(await listSessionIds(page, ARCHIVE_PREFIX)).toEqual([archivedId]);
});
