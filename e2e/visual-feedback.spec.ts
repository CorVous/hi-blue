import { expect, type Page, test } from "@playwright/test";
import { type AiHandles, goToGame, panelOf } from "./helpers";

async function expectOnlyAddressed(
	page: Page,
	{ ids, names }: AiHandles,
	addressedIndex: 0 | 1 | 2,
): Promise<void> {
	const addressedId = ids[addressedIndex];
	await expect(panelOf(page, addressedId)).toHaveClass(/panel--addressed/);
	for (const id of ids.filter((other) => other !== addressedId)) {
		await expect(panelOf(page, id)).not.toHaveClass(/panel--addressed/);
	}
	const highlightSpan = page.locator("#prompt-overlay .mention-highlight");
	await expect(highlightSpan).toHaveCount(1);
	await expect(highlightSpan).toHaveText(`*${names[addressedIndex]}`);
}

test("typing '*<ai1> hi' highlights the second panel and its mention; clicking the third panel moves both", async ({
	page,
}) => {
	const handles = await goToGame(page);
	const { ids, names } = handles;

	await page.fill("#prompt", `*${names[1]} hi`);
	await expectOnlyAddressed(page, handles, 1);

	await panelOf(page, ids[2]).click();

	const value = await page.locator("#prompt").inputValue();
	expect(value.startsWith(`*${names[2]}`)).toBe(true);
	await expectOnlyAddressed(page, handles, 2);
});

test("clearing input removes all visual feedback", async ({ page }) => {
	const { names } = await goToGame(page);

	await page.fill("#prompt", `*${names[1]} hi`);
	await expect(page.locator(".panel--addressed")).toHaveCount(1);

	await page.fill("#prompt", "");
	await page.locator("#prompt").dispatchEvent("input");

	await expect(page.locator(".panel--addressed")).toHaveCount(0);

	await expect(page.locator("#prompt-overlay .mention-highlight")).toHaveCount(
		0,
	);
});
