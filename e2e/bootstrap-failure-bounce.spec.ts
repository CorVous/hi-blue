import { expect, type Page, type Route, test } from "@playwright/test";
import {
	expectView,
	expectVisibleSkippingRetryBackoff,
	fulfillApiError,
	type HeldChatCompletions,
	holdChatCompletions,
	isDualContentPackRequest,
	logIn,
	routeChatCompletions,
	SKIP_DIALUP_URL,
	stubChatCompletions,
} from "./helpers";

async function connectThenFailContentPacksInsideGameView(
	page: Page,
	failContentPack: (route: Route) => Promise<void>,
): Promise<HeldChatCompletions> {
	await page.clock.install();
	await stubChatCompletions(page);
	await routeChatCompletions(page, isDualContentPackRequest, failContentPack);
	const contentPacks = await holdChatCompletions(
		page,
		isDualContentPackRequest,
	);

	await page.goto(SKIP_DIALUP_URL);
	await logIn(page, { beginTimeoutMs: 30_000 });
	contentPacks.release();
	return contentPacks;
}

async function expectRecoveryInsideGameView(page: Page): Promise<void> {
	await expectVisibleSkippingRetryBackoff(
		page,
		page.locator("#bootstrap-recovery"),
	);
	await expectView(page, "game");
	await expect(page.locator("#bootstrap-recovery-title")).toContainText(
		"the room collapsed",
	);
	await expect(page.locator("#bootstrap-recovery-regen")).toBeVisible();
	await expect(page.locator("#bootstrap-recovery-abandon")).toBeVisible();
}

test("content-pack request fails at the network level → shows recovery UI", async ({
	page,
}) => {
	await connectThenFailContentPacksInsideGameView(page, (route) =>
		route.abort("failed"),
	);

	await expectRecoveryInsideGameView(page);
});

test("content-pack request returns HTTP 200 with error body → shows recovery UI", async ({
	page,
}) => {
	await connectThenFailContentPacksInsideGameView(page, (route) =>
		fulfillApiError(route, 200, {
			message: "upstream stalled",
			code: "service_error",
		}),
	);

	await expectRecoveryInsideGameView(page);
});

test("content-pack request refused with HTTP 402 → recovery UI names the upstream error after one request", async ({
	page,
}) => {
	const contentPacks = await connectThenFailContentPacksInsideGameView(
		page,
		(route) =>
			fulfillApiError(route, 402, {
				message: "Insufficient credits",
				code: 402,
			}),
	);

	await expect(page.locator("#bootstrap-recovery")).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.locator("#bootstrap-recovery-body")).toContainText(
		"HTTP 402: Insufficient credits",
	);
	expect(contentPacks.requestCount()).toBe(1);
});
