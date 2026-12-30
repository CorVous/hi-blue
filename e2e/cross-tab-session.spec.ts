import { type BrowserContext, expect, type Page } from "@playwright/test";
import {
	type AiHandles,
	CHANGED_IN_ANOTHER_TAB,
	COMPLICATION_COUNTDOWN_BEYOND_ANY_SPEC,
	expectView,
	goToGame,
	holdChatCompletions,
	isGameplayRequest,
	readStoredDaemonLogs,
	renderedPlayerLine,
	requireActiveSessionId,
	SESSIONS_PREFIX,
	SKIP_DIALUP_URL,
	sendMessage,
	setComplicationCountdown,
	stubChatCompletions,
	testExpectingNoPageErrors as test,
	transcriptOf,
	waitForRound,
	waitForRoundSettled,
} from "./helpers";

async function openSecondTab(context: BrowserContext): Promise<Page> {
	const second = await context.newPage();
	await stubChatCompletions(second);
	await second.goto(SKIP_DIALUP_URL);
	await expectView(second, "game");
	await expect(second.locator("#composer")).toBeVisible();
	return second;
}

async function goToGameWithoutComplications(page: Page): Promise<AiHandles> {
	const handles = await goToGame(page);
	await setComplicationCountdown(page, COMPLICATION_COUNTDOWN_BEYOND_ANY_SPEC);
	return handles;
}

test("an idle tab reloads the session when another tab saves a round into it", async ({
	context,
	page,
}) => {
	const { ids, names } = await goToGameWithoutComplications(page);
	const sessionId = await requireActiveSessionId(page);
	await sendMessage(page, `*${names[0]} first from tab a`);
	await waitForRound(page, sessionId, 1);
	await waitForRoundSettled(page);

	const second = await openSecondTab(context);
	await sendMessage(second, `*${names[1]} second from tab b`);
	await waitForRound(second, sessionId, 2);

	await expect(transcriptOf(page, ids[1])).toContainText(
		renderedPlayerLine("second from tab b"),
	);
	await expect(page.locator("#persistence-warning")).toBeHidden();

	await sendMessage(page, `*${names[2]} third from tab a`);
	await waitForRound(page, sessionId, 3);
	const stored = await readStoredDaemonLogs(page, sessionId);
	expect(stored).toContain("first from tab a");
	expect(stored).toContain("second from tab b");
	expect(stored).toContain("third from tab a");
	await expect(page.locator("#persistence-warning")).toBeHidden();
});

test("a round that finishes after another tab saved is refused, warned about, and reloaded", async ({
	context,
	page,
}) => {
	const { ids, names } = await goToGameWithoutComplications(page);
	const sessionId = await requireActiveSessionId(page);
	const held = await holdChatCompletions(page, isGameplayRequest);
	await sendMessage(page, `*${names[0]} lost from tab a`);
	await expect.poll(held.requestCount).toBeGreaterThan(0);

	const second = await openSecondTab(context);
	await sendMessage(second, `*${names[1]} kept from tab b`);
	await waitForRound(second, sessionId, 1);

	held.release();
	const warning = page.locator("#persistence-warning");
	await expect(warning).toBeVisible({ timeout: 15_000 });
	await expect(warning).toContainText(CHANGED_IN_ANOTHER_TAB);
	await expect(transcriptOf(page, ids[1])).toContainText(
		renderedPlayerLine("kept from tab b"),
	);
	await expect(transcriptOf(page, ids[0])).not.toContainText("lost from tab a");

	const stored = await readStoredDaemonLogs(page, sessionId);
	expect(stored).toContain("kept from tab b");
	expect(stored).not.toContain("lost from tab a");
});

async function failNextDaemonFileWrite(page: Page): Promise<void> {
	await page.evaluate((sessionsPrefix) => {
		const originalSetItem = Storage.prototype.setItem;
		let armed = true;
		Storage.prototype.setItem = function setItemFailingOnce(
			key: string,
			value: string,
		) {
			if (armed && key.startsWith(sessionsPrefix) && key.endsWith(".txt")) {
				armed = false;
				throw new DOMException("quota", "QuotaExceededError");
			}
			originalSetItem.call(this, key, value);
		};
	}, SESSIONS_PREFIX);
}

test("a save that fails part-way does not make the next save in the same tab stale", async ({
	context,
	page,
}) => {
	const { ids, names } = await goToGameWithoutComplications(page);
	const sessionId = await requireActiveSessionId(page);
	const warning = page.locator("#persistence-warning");
	await sendMessage(page, `*${names[0]} first from tab a`);
	await waitForRound(page, sessionId, 1);
	await waitForRoundSettled(page);

	await failNextDaemonFileWrite(page);
	await sendMessage(page, `*${names[0]} torn from tab a`);
	await expect(warning).toContainText("browser storage is full");
	await waitForRoundSettled(page);

	await sendMessage(page, `*${names[0]} recovered in tab a`);
	await waitForRound(page, sessionId, 3);
	await waitForRoundSettled(page);
	await expect(warning).not.toContainText(CHANGED_IN_ANOTHER_TAB);
	await expect(transcriptOf(page, ids[0])).toContainText(
		renderedPlayerLine("recovered in tab a"),
	);
	const stored = await readStoredDaemonLogs(page, sessionId);
	expect(stored).toContain("torn from tab a");
	expect(stored).toContain("recovered in tab a");

	const second = await openSecondTab(context);
	await expect(transcriptOf(second, ids[0])).toContainText(
		renderedPlayerLine("recovered in tab a"),
	);
	await sendMessage(second, `*${names[1]} from tab b after recovery`);
	await waitForRound(second, sessionId, 4);
	await expect(transcriptOf(page, ids[1])).toContainText(
		renderedPlayerLine("from tab b after recovery"),
	);
});
