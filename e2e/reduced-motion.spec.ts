import { expect, type Page, test } from "@playwright/test";
import { SKIP_DIALUP_URL } from "./helpers";

function animationNamesOnStageAndCursor(page: Page): Promise<string[]> {
	return page.evaluate(() => {
		const cursor = document.createElement("span");
		cursor.className = "blinkonly";
		document.querySelector("#dial")?.appendChild(cursor);
		return [document.querySelector("#stage"), cursor].map((el) =>
			el ? getComputedStyle(el).animationName : "missing",
		);
	});
}

test("the stage flicker and the blinking cursor stop when the player prefers reduced motion", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto(SKIP_DIALUP_URL);
	expect(await animationNamesOnStageAndCursor(page)).toEqual([
		"crt-flicker",
		"blink",
	]);

	await page.emulateMedia({ reducedMotion: "reduce" });
	expect(await animationNamesOnStageAndCursor(page)).toEqual(["none", "none"]);
});
