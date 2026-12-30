import { expect } from "@playwright/test";
import {
	fulfillApiError,
	goToGame,
	isGameplayRequest,
	routeChatCompletions,
	sendMessage,
	testExpectingNoPageErrors as test,
	transcriptOf,
	waitForRoundSettled,
} from "./helpers";

test("a failed round puts the typed message back and drops its transcript line", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page);
	await routeChatCompletions(page, isGameplayRequest, (route) =>
		fulfillApiError(route, 500, { message: "upstream exploded" }),
	);

	const typed = `*${names[0]} please keep this message`;
	await sendMessage(page, typed);

	await expect(page.locator("#round-error")).toBeVisible({ timeout: 30_000 });
	await waitForRoundSettled(page);
	await expect(page.locator("#prompt")).toHaveValue(typed);
	await expect(page.locator("#send")).toBeEnabled();
	await expect(transcriptOf(page, ids[0])).not.toContainText(
		"please keep this message",
	);
	await expect(page.locator(".msg-you")).toHaveCount(0);
});
