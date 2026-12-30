import { expect } from "@playwright/test";
import {
	closePicker,
	goToGame,
	holdChatCompletions,
	isGameplayRequest,
	NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	openPicker,
	renderedPlayerLine,
	sendMessage,
	testExpectingNoPageErrors as test,
	waitForRoundSettled,
} from "./helpers";

test("toggling the session picker mid-round keeps Send disabled and runs one round", async ({
	page,
}) => {
	const { names } = await goToGame(page);

	const turns = await holdChatCompletions(page, isGameplayRequest, {
		holdFirst: 1,
	});

	await sendMessage(page, `*${names[0]} first`, NO_LIMIT_BUT_THE_TEST_TIMEOUT);
	await expect(page.locator("#stage")).toHaveAttribute(
		"data-round-in-flight",
		"true",
	);
	await expect.poll(turns.requestCount).toBe(1);

	await openPicker(page);
	await closePicker(page);
	await expect(page.locator("#composer")).toBeVisible();

	const secondMessage = `*${names[0]} second`;
	await page.fill("#prompt", secondMessage);
	await expect(page.locator("#send")).toBeDisabled();
	await page.evaluate(() => {
		document.querySelector<HTMLFormElement>("#composer")?.requestSubmit();
	});
	await expect(page.locator("#prompt")).toHaveValue(secondMessage);

	turns.release();
	await waitForRoundSettled(page, { timeout: 15_000 });
	expect(turns.requestCount()).toBe(3);
	await expect(page.locator("#panels")).not.toContainText(
		renderedPlayerLine("second"),
	);
	await expect(page.locator("#send")).toBeEnabled();
});
