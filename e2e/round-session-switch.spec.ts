import { expect, type Page } from "@playwright/test";
import {
	activeSessionId,
	expectView,
	goToGame,
	type HeldChatCompletions,
	holdChatCompletions,
	isGameplayRequest,
	loadSeededSession,
	NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	readSessionMeta,
	requireActiveSessionId,
	rowButton,
	seedOkSession,
	sendMessage,
	sessionRow,
	testExpectingNoPageErrors as test,
	waitForRound,
	waitForRoundSettled,
} from "./helpers";

const SESSION_B = "0xBBBB";
const ROUND_A_REPLY = "ROUNDAREPLY";

async function startHeldRound(
	page: Page,
): Promise<{ sessionA: string; turn: HeldChatCompletions }> {
	const { names } = await goToGame(page, { sse: [ROUND_A_REPLY] });
	expect(await activeSessionId(page)).not.toBeNull();
	const sessionA = await requireActiveSessionId(page);
	const turn = await holdChatCompletions(page, isGameplayRequest, {
		holdFirst: 1,
	});

	await sendMessage(page, `*${names[0]} hello`, NO_LIMIT_BUT_THE_TEST_TIMEOUT);
	await expect.poll(turn.requestCount).toBe(1);
	return { sessionA, turn };
}

test("a round still running when the player loads another session is saved to its own session", async ({
	page,
}) => {
	const { sessionA, turn } = await startHeldRound(page);

	await seedOkSession(page, SESSION_B);
	await loadSeededSession(page, SESSION_B);

	turn.release();
	await waitForRound(page, sessionA, 1);
	await waitForRoundSettled(page, { timeout: 15_000 });

	await expect(page.locator("#panels")).not.toContainText(ROUND_A_REPLY);
	await expect(page.locator("#endgame")).toBeHidden();
	await expect(page.locator("#round-error")).toBeHidden();
	expect(await activeSessionId(page)).toBe(SESSION_B);
	expect((await readSessionMeta(page, SESSION_B))?.round).toBe(0);

	await page.locator("#sessions-icon").click();
	await rowButton(sessionRow(page, sessionA), "load").click();
	await expect(page.locator("#panels")).toContainText(ROUND_A_REPLY);
});

test("a round still running when the player removes its session is dropped", async ({
	page,
}) => {
	const { sessionA, turn } = await startHeldRound(page);

	await page.locator("#sessions-icon").click();
	const rowA = sessionRow(page, sessionA);
	await rowButton(rowA, "rm").click();
	await rowButton(rowA, "confirm rm").click();
	await expect(rowA).toHaveCount(0);

	turn.release();
	await waitForRoundSettled(page, { timeout: 15_000 });
	await expect.poll(turn.requestCount).toBe(3);
	expect(await readSessionMeta(page, sessionA)).toBeNull();
	await expectView(page, "sessions");
	await expect(page.locator("#persistence-warning")).toBeHidden();
});
