import { expect, type Page } from "@playwright/test";
import {
	goToGame,
	nearlySpendBudget,
	reloadIntoGame,
	reloadWithEditedEngine,
	requireActiveSessionId,
	sendMessage,
	testExpectingNoPageErrors as test,
	transcriptOf,
	waitForActiveSessionEngine,
	waitForRound,
	waitForRoundSettled,
} from "./helpers";

async function playRound(
	page: Page,
	sessionId: string,
	text: string,
	round: number,
): Promise<void> {
	await sendMessage(page, text);
	await waitForRound(page, sessionId, round);
	await waitForRoundSettled(page);
}

function transcriptLines(
	page: Page,
	ids: readonly string[],
): Promise<string[][]> {
	return Promise.all(
		ids.map((id) =>
			transcriptOf(page, id).locator(".msg-line").allInnerTexts(),
		),
	);
}

test("an exhausted Daemon's panel reads the same live as after a reload", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page);
	const exhaustedId = ids[0];
	await waitForActiveSessionEngine(page);
	const sessionId = await requireActiveSessionId(page);
	await reloadWithEditedEngine(
		page,
		(sealed) => nearlySpendBudget(sealed, exhaustedId),
		{ timeout: 15_000 },
	);
	expect(await requireActiveSessionId(page)).toBe(sessionId);

	await playRound(page, sessionId, `*${names[1]} spend the last of it`, 1);
	await playRound(page, sessionId, `*${names[1]} anyone there`, 2);

	const unresponsiveLines = transcriptOf(page, exhaustedId).locator(
		".msg-line",
		{ hasText: "is unresponsive" },
	);
	await expect(unresponsiveLines).toHaveCount(1);
	const live = await transcriptLines(page, ids);

	await reloadIntoGame(page, { timeout: 15_000 });
	await expect(unresponsiveLines).toHaveCount(1);

	expect(await transcriptLines(page, ids)).toEqual(live);
});
