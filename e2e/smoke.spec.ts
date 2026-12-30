import { expect, test } from "@playwright/test";
import {
	collectPageErrors,
	expectNoPageErrors,
	goToGame,
	testExpectingNoPageErrors,
} from "./helpers";

testExpectingNoPageErrors(
	"SPA root renders three AI panels and composer",
	async ({ page }) => {
		await goToGame(page);

		await expect(page.locator("article.ai-panel")).toHaveCount(3);

		const handles = await page
			.locator("article.ai-panel")
			.evaluateAll((els) => els.map((el) => el.getAttribute("data-ai") ?? ""));
		expect(handles).toHaveLength(3);
		for (const handle of handles) {
			expect(handle).toMatch(/^[a-z0-9]{4}$/);
		}

		await expect(page.locator("#composer")).toBeVisible();
	},
);

test("expectNoPageErrors catches late-fired microtask errors (regression)", async ({
	page,
}) => {
	const pageErrors = collectPageErrors(page);

	await goToGame(page);

	await page.evaluate(() => {
		queueMicrotask(() => {
			throw new Error("late pageerror from microtask");
		});
	});

	await expect(expectNoPageErrors(page, pageErrors)).rejects.toThrow(
		"late pageerror from microtask",
	);
});
