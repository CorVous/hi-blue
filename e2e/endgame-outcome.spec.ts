import { expect, type Page } from "@playwright/test";
import {
	goToGame,
	isDualContentPackRequest,
	NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	nearlySpendBudget,
	openPicker,
	readActiveSessionEngine,
	recordChatRequests,
	reloadWithEditedEngine,
	sendMessage,
	TURN_ONE,
	testExpectingNoPageErrors as test,
	WIN_IMMEDIATELY_URL,
	waitForActiveSessionEngine,
} from "./helpers";

const WIN_LINE = "You have completed the objectives.";
const BUDGET_EXHAUSTED_LINE = "You have hit your budget.";

async function expectEndedOnTurnOne(
	page: Page,
	subtitle: string,
): Promise<void> {
	await expect(page.locator("#endgame-subtitle")).toHaveText(subtitle);
	await expect(page.locator("#topinfo-left")).toHaveText(TURN_ONE);
}

test("a win shows the win line, the final turn and the final round's lines, and survives a reload", async ({
	page,
}) => {
	const { names } = await goToGame(page, {
		url: WIN_IMMEDIATELY_URL,
		sse: ["final ", "words"],
	});

	await sendMessage(page, `*${names[0]} hello`, NO_LIMIT_BUT_THE_TEST_TIMEOUT);

	await expect(page.locator("#endgame")).toBeVisible({ timeout: 30_000 });
	await expectEndedOnTurnOne(page, WIN_LINE);
	await expect(page.locator("#endgame-final-round")).toBeVisible();
	await expect(
		page.locator("#endgame-final-lines .msg-line", { hasText: "final words" }),
	).toHaveCount(3);

	expect((await readActiveSessionEngine(page)).isComplete).toBe(true);

	await page.reload();

	await expect(page.locator("#endgame")).toBeVisible({ timeout: 15_000 });
	await expect(page.locator("#composer")).toBeHidden();
	await expectEndedOnTurnOne(page, WIN_LINE);
});

test("a budget-exhausted ending shows its own line", async ({ page }) => {
	const { ids, names } = await goToGame(page);

	await waitForActiveSessionEngine(page);
	await reloadWithEditedEngine(
		page,
		(sealed) => {
			for (const id of ids) nearlySpendBudget(sealed, id);
		},
		{ timeout: 15_000 },
	);

	await sendMessage(page, `*${names[0]} spend it`);

	await expect(page.locator("#endgame")).toBeVisible({ timeout: 30_000 });
	await expectEndedOnTurnOne(page, BUDGET_EXHAUSTED_LINE);

	await page.reload();

	await expect(page.locator("#endgame")).toBeVisible({ timeout: 15_000 });
	await expectEndedOnTurnOne(page, BUDGET_EXHAUSTED_LINE);
});

test("re-entering the endgame without a reload does not stack its button handlers", async ({
	page,
}) => {
	const { names } = await goToGame(page, { url: WIN_IMMEDIATELY_URL });
	await sendMessage(page, `*${names[0]} hello`, NO_LIMIT_BUT_THE_TEST_TIMEOUT);
	await expect(page.locator("#endgame")).toBeVisible({ timeout: 30_000 });

	await openPicker(page);
	await page.locator("#sessions-icon").click();
	await expect(page.locator("#endgame")).toBeVisible({ timeout: 15_000 });
	await expect(page.locator("#endgame-subtitle")).toHaveText(WIN_LINE);

	let downloads = 0;
	page.on("download", () => {
		downloads++;
	});
	await page.locator("#download-ais-btn").click();
	await expect(page.locator("#download-status")).toHaveText("Saved.");
	await expect.poll(() => downloads).toBe(1);

	const contentPackRequests = recordChatRequests(
		page,
		isDualContentPackRequest,
	);
	await page.locator("#endgame-same-daemons-btn").click();
	await expect(page.locator("#composer")).toBeVisible({ timeout: 15_000 });
	expect(contentPackRequests).toHaveLength(1);
	expect(downloads).toBe(1);
});
