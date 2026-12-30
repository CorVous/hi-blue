import { expect } from "@playwright/test";
import {
	getAiHandles,
	goToGame,
	lockChatWith,
	panelOf,
	reloadWithEditedEngine,
	testExpectingNoPageErrors as test,
	transcriptOf,
} from "./helpers";

test("a lockout restored from storage mutes the panel before any typing, disables send for that AI, and is silent to the player", async ({
	page,
}) => {
	const { ids } = await goToGame(page);
	const lockedId = ids[0];

	await reloadWithEditedEngine(page, (sealed) =>
		lockChatWith(sealed, lockedId),
	);
	const { names: reloadNames } = await getAiHandles(page);

	await expect(panelOf(page, lockedId)).toHaveClass(/panel--locked/);
	await expect(panelOf(page, lockedId)).toHaveAttribute(
		"aria-disabled",
		"true",
	);

	await page.fill("#prompt", `*${reloadNames[0]} hi`);
	await expect(page.locator("#send")).toBeDisabled();

	await expect(transcriptOf(page, lockedId)).not.toContainText("unresponsive");

	await page.fill("#prompt", `*${reloadNames[1]} hi`);
	await expect(page.locator("#send")).toBeEnabled();
});
