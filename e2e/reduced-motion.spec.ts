import { expect, type Page, test } from "@playwright/test";
import { SKIP_DIALUP_URL, stubChatCompletions } from "./helpers";

function addBlinkingCursor(page: Page): Promise<void> {
	return page.locator("#dial").evaluate((dial) => {
		const cursor = document.createElement("span");
		cursor.className = "blinkonly";
		dial.appendChild(cursor);
	});
}

test("the stage flicker and the blinking cursor stop when the player prefers reduced motion", async ({
	page,
}) => {
	await stubChatCompletions(page);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto(SKIP_DIALUP_URL);
	await addBlinkingCursor(page);

	const stage = page.locator("#stage");
	const cursor = page.locator("#dial .blinkonly");
	await expect(stage).toHaveCSS("animation-name", "crt-flicker");
	await expect(cursor).toHaveCSS("animation-name", "blink");

	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect(stage).toHaveCSS("animation-name", "none");
	await expect(cursor).toHaveCSS("animation-name", "none");
});
