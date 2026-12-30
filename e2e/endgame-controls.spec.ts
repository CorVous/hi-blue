import { expect, type Page } from "@playwright/test";
import {
	closePicker,
	holdChatCompletions,
	isDualContentPackRequest,
	OPENROUTER_KEY_STORAGE_KEY,
	openPicker,
	reachEndgame,
	TEST_OPENROUTER_KEY,
	testExpectingNoPageErrors as test,
	writeStorageItems,
} from "./helpers";

async function togglePickerOpenAndClosed(page: Page): Promise<void> {
	await openPicker(page);
	await closePicker(page);
	await expect(page.locator("#endgame")).toBeVisible();
}

async function recordDiagnosticsPosts(page: Page): Promise<string[]> {
	const posts: string[] = [];
	await page.route("**/diagnostics", async (route, request) => {
		posts.push(request.postData() ?? "");
		await route.fulfill({ status: 204, body: "" });
	});
	return posts;
}

test("toggling the picker during a Same daemons generation keeps the choices locked and the status shown", async ({
	page,
}) => {
	await reachEndgame(page);
	const generation = await holdChatCompletions(page, isDualContentPackRequest);

	const status = page.locator("#endgame-choice-status");
	await page.locator("#endgame-same-daemons-btn").click();
	await expect.poll(generation.requestCount).toBeGreaterThan(0);
	await expect(status).toContainText("spinning up a new room");

	await togglePickerOpenAndClosed(page);

	await expect(page.locator("#endgame-same-daemons-btn")).toBeDisabled();
	await expect(page.locator("#endgame-new-daemons-btn")).toBeDisabled();
	await expect(status).toContainText("spinning up a new room");
	expect(generation.requestCount()).toBe(1);

	generation.release();
	await expect(page.locator("#endgame")).toBeHidden({ timeout: 15_000 });
	await expect(page.locator("#composer")).toBeVisible();
	expect(generation.requestCount()).toBe(1);
});

test("a triple-clicked diagnostics submit sends one request", async ({
	page,
}) => {
	await reachEndgame(page);
	const posts = await recordDiagnosticsPosts(page);

	await page.locator("#diagnostics-summary").fill("great");
	await page.locator("#submit-diagnostics-btn").click({ clickCount: 3 });

	await expect(page.locator("#diagnostics-status")).toHaveText(
		"Diagnostics submitted.",
	);
	await expect(page.locator("#submit-diagnostics-btn")).toBeDisabled();
	await expect(page.locator("#diagnostics-summary")).toBeDisabled();
	expect(posts).toHaveLength(1);
});

test("re-entering the same ended game keeps download and diagnostics used", async ({
	page,
}) => {
	await reachEndgame(page);
	const posts = await recordDiagnosticsPosts(page);

	const download = page.waitForEvent("download");
	await page.locator("#download-ais-btn").click();
	await download;
	await expect(page.locator("#download-ais-btn")).toBeDisabled();

	await togglePickerOpenAndClosed(page);
	await expect(page.locator("#download-ais-btn")).toBeDisabled();
	await expect(page.locator("#download-status")).toHaveText("Saved.");

	await page.locator("#diagnostics-summary").fill("great");
	await page.locator("#submit-diagnostics-btn").click();
	await expect(page.locator("#diagnostics-status")).toHaveText(
		"Diagnostics submitted.",
	);
	expect(posts).toHaveLength(1);
	expect(JSON.parse(posts[0] ?? "{}")).toMatchObject({ downloaded: true });

	await togglePickerOpenAndClosed(page);
	await expect(page.locator("#submit-diagnostics-btn")).toBeDisabled();
	await expect(page.locator("#diagnostics-summary")).toBeDisabled();
	await expect(page.locator("#diagnostics-status")).toHaveText(
		"Diagnostics submitted.",
	);
	await expect(page.locator("#download-ais-btn")).toBeDisabled();
	expect(posts).toHaveLength(1);
});

test("Continue hides again once the stored OpenRouter key is cleared", async ({
	page,
}) => {
	await reachEndgame(page);
	await writeStorageItems(page, {
		[OPENROUTER_KEY_STORAGE_KEY]: TEST_OPENROUTER_KEY,
	});
	await togglePickerOpenAndClosed(page);
	await expect(page.locator("#endgame-continue-btn")).toBeVisible();

	await page.locator("#byok-cog").click();
	await page.locator("#byok-clear").click();
	await expect(page.locator("#byok-dialog")).not.toBeVisible();
	await togglePickerOpenAndClosed(page);
	await expect(page.locator("#endgame-continue-btn")).toBeHidden();
});
