import { expect, type Page, test } from "@playwright/test";
import {
	closePicker,
	expectView,
	expectVisibleSkippingRetryBackoff,
	holdChatCompletions,
	isDualContentPackRequest,
	isSynthesisRequest,
	logIn,
	openPicker,
	recordChatRequests,
	routeChatCompletions,
	SKIP_DIALUP_URL,
	stubChatCompletions,
} from "./helpers";

const CONTENT_PACK_OUTER_BUDGET_CALLS = 3;

function logInWhenBeginIsReady(page: Page): Promise<void> {
	return logIn(page, { beginTimeoutMs: 30_000 });
}

async function openGameSkippingRetryBackoff(page: Page): Promise<void> {
	await page.clock.install();
	await page.goto(SKIP_DIALUP_URL);
	await logInWhenBeginIsReady(page);
}

test("regen button: disabled while regenerating, enabled again after a retryable failure, and regenerates without re-resolving personas", async ({
	page,
}) => {
	const FAILED_REGEN_LAST_CALL = 2 * CONTENT_PACK_OUTER_BUDGET_CALLS;
	const synthesisRequests = recordChatRequests(page, isSynthesisRequest);

	await stubChatCompletions(page);
	let contentPackCalls = 0;
	await routeChatCompletions(page, isDualContentPackRequest, async (route) => {
		contentPackCalls++;
		if (contentPackCalls <= FAILED_REGEN_LAST_CALL) await route.abort("failed");
		else await route.fallback();
	});

	await openGameSkippingRetryBackoff(page);

	const recovery = page.locator("#bootstrap-recovery");
	const regenBtn = page.locator("#bootstrap-recovery-regen");
	await expectVisibleSkippingRetryBackoff(page, recovery);
	await expectView(page, "game");
	await expect(regenBtn).toBeEnabled();

	const regeneration = await holdChatCompletions(
		page,
		isDualContentPackRequest,
	);
	await regenBtn.click();
	await regeneration.firstRequestArrived;
	await expect(recovery).toBeHidden();
	await expect(regenBtn).toBeDisabled();

	regeneration.release();

	await expectVisibleSkippingRetryBackoff(page, recovery);
	await expect(regenBtn).toBeEnabled();

	await regenBtn.click();
	await expect(recovery).toBeHidden({ timeout: 5_000 });
	await expect(page.locator("article.ai-panel")).toHaveCount(3, {
		timeout: 30_000,
	});
	await expect(page.locator("#composer")).toBeVisible({ timeout: 30_000 });
	await expectView(page, "game");
	expect(contentPackCalls).toBe(FAILED_REGEN_LAST_CALL + 1);
	expect(synthesisRequests).toHaveLength(1);
});

test("abandon returns to start with the broken reason, and neither banner follows the player into the game", async ({
	page,
}) => {
	let failContentPacks = true;
	await stubChatCompletions(page);
	await routeChatCompletions(
		page,
		(body) => failContentPacks && isDualContentPackRequest(body),
		(route) => route.abort("failed"),
	);

	await openGameSkippingRetryBackoff(page);
	const recovery = page.locator("#bootstrap-recovery");
	await expectVisibleSkippingRetryBackoff(page, recovery);
	await page.locator("#bootstrap-recovery-abandon").click();

	const warning = page.locator("#persistence-warning");
	await expectView(page, "start", { timeout: 5_000 });
	await expect(page.locator("main")).toHaveAttribute("data-reason", "broken");
	await expect(warning).toBeVisible();
	await expect(recovery).toBeHidden();

	failContentPacks = false;
	await logInWhenBeginIsReady(page);
	await expect(page.locator("#composer")).toBeVisible({ timeout: 30_000 });
	await expect(warning).toBeHidden();
	await expect(recovery).toBeHidden();
});

test("the session picker covers the recovery banner, and closing the picker brings it back", async ({
	page,
}) => {
	await stubChatCompletions(page);
	await routeChatCompletions(page, isDualContentPackRequest, (route) =>
		route.abort("failed"),
	);

	await openGameSkippingRetryBackoff(page);
	const recovery = page.locator("#bootstrap-recovery");
	await expectVisibleSkippingRetryBackoff(page, recovery);

	await openPicker(page);
	await expect(recovery).toBeHidden();

	await closePicker(page);
	await expect(recovery).toBeVisible();
	await expect(page.locator("#panels")).toBeHidden();
});
