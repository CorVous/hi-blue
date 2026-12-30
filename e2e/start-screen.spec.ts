import { expect, type Page, test as playwrightTest } from "@playwright/test";
import {
	ACTIVE_SESSION_KEY,
	activeSessionId,
	collectPageErrors,
	expectView,
	fulfillApiError,
	holdChatCompletions,
	isJsonModeRequest,
	isSynthesisRequest,
	logIn,
	PHONE_VIEWPORT,
	readSessionFiles,
	recordChatRequests,
	routeChatCompletions,
	SKIP_DIALUP_URL,
	stubChatCompletions,
	testExpectingNoPageErrors as test,
	waitForStartScreenReady,
	writeStorageItemsOnInit,
} from "./helpers";

const MISSING_CREDENTIALS = {
	message: "No auth credentials found",
	code: 401,
};

async function expectNewVisitorSeesOnlyTheStartScreen(
	page: Page,
): Promise<void> {
	await stubChatCompletions(page);

	await page.goto("/");

	await expect(page.locator("#start-screen")).toBeVisible();
	await expect(page.locator("#panels")).toBeHidden();
	await expect(page.locator("#composer")).toBeHidden();
}

test("new visitor sees the start screen with panels and composer hidden", async ({
	page,
}) => {
	await expectNewVisitorSeesOnlyTheStartScreen(page);
});

test.describe("mobile viewport", () => {
	test.use({ viewport: PHONE_VIEWPORT });

	test("start screen keeps panels and composer hidden on mobile", async ({
		page,
	}) => {
		await expectNewVisitorSeesOnlyTheStartScreen(page);
	});
});

test("password input disables ligatures so masked `***` doesn't shift mid-char", async ({
	page,
}) => {
	await stubChatCompletions(page);

	await page.goto(SKIP_DIALUP_URL);
	await expect(page.locator("#password")).toBeVisible();

	const passwordLigatures = await page
		.locator("#password")
		.evaluate((el) => getComputedStyle(el).fontVariantLigatures);
	expect(passwordLigatures).toBe("none");
});

async function expectGameInsteadOfStartScreen(page: Page): Promise<void> {
	await expectView(page, "game");
	await expect(page.locator("#panels")).toBeVisible();
	await expect(page.locator("#composer")).toBeVisible();
	await expect(page.locator("#start-screen")).toBeHidden();
}

test("[ BEGIN ] logs in to the game view, and a refresh with the active session stays on it", async ({
	page,
}) => {
	await stubChatCompletions(page);

	await page.goto(SKIP_DIALUP_URL);
	await waitForStartScreenReady(page);
	await logIn(page, { beginTimeoutMs: 5_000 });
	await expectGameInsteadOfStartScreen(page);

	await expect
		.poll(() => activeSessionId(page), { timeout: 15_000 })
		.not.toBeNull();

	await page.reload();
	await expectGameInsteadOfStartScreen(page);
});

playwrightTest(
	"CapHit during generation surfaces #cap-hit",
	async ({ page }) => {
		const pageErrors = collectPageErrors(page);

		await routeChatCompletions(page, isSynthesisRequest, (route) =>
			fulfillApiError(route, 429, {
				message: "You have exceeded your daily spend limit.",
				type: "rate_limit_exceeded",
				code: "per-ip-daily",
			}),
		);

		await page.goto("/");

		await expect(page.locator("#cap-hit")).toBeVisible({ timeout: 10_000 });

		await expect(page.locator("#start-screen")).toBeHidden();

		const errorsOtherThanRethrownCapHit = pageErrors.filter(
			(e) => e.name !== "CapHitError",
		);
		expect(
			errorsOtherThanRethrownCapHit,
			errorsOtherThanRethrownCapHit.map((e) => e.message).join("\n"),
		).toEqual([]);
	},
);

test("an upstream provider 429 during generation is retried, not shown as #cap-hit", async ({
	page,
}) => {
	await stubChatCompletions(page);

	let providerRateLimitsSent = 0;
	await routeChatCompletions(
		page,
		(body) => isSynthesisRequest(body) && providerRateLimitsSent === 0,
		async (route) => {
			providerRateLimitsSent += 1;
			await fulfillApiError(
				route,
				429,
				{ message: "Provider rate limited", code: 429 },
				{ "Retry-After": "1" },
			);
		},
	);

	await page.goto(SKIP_DIALUP_URL);

	await waitForStartScreenReady(page);
	await expect(page.locator("#begin")).toBeEnabled();
	await expect(page.locator("#cap-hit")).toBeHidden();
	expect(providerRateLimitsSent).toBe(1);
});

test("a non-cap generation failure shows a retryable error on the start screen, not #cap-hit", async ({
	page,
}) => {
	await stubChatCompletions(page);

	let rejectSynthesis = true;
	const synthesisRequests = recordChatRequests(page, isSynthesisRequest);
	await routeChatCompletions(
		page,
		(body) => rejectSynthesis && isSynthesisRequest(body),
		(route) => fulfillApiError(route, 401, MISSING_CREDENTIALS),
	);

	await page.goto(SKIP_DIALUP_URL);

	const errorEl = page.locator("#start-bootstrap-error");
	await expect(errorEl).toBeVisible({ timeout: 10_000 });
	await expect(errorEl).toContainText("HTTP 401: No auth credentials found");
	await expect(page.locator("#cap-hit")).toBeHidden();
	await expect(page.locator("#start-screen")).toBeVisible();
	expect(synthesisRequests).toHaveLength(1);

	rejectSynthesis = false;
	await page.locator("#start-bootstrap-retry").click();
	await expect(errorEl).toBeHidden();

	await page.locator("#password").fill("password");
	await page.locator("#begin").click();
	await expect(page.locator("#composer")).toBeVisible({ timeout: 15_000 });
	await expect(page.locator("#prompt")).toBeEnabled({ timeout: 15_000 });
	expect(synthesisRequests).toHaveLength(2);
});

const RERENDER_SETTLE_MS = 500;

test("toggling the session picker after a generation failure sends no new request", async ({
	page,
}) => {
	let completionRequests = 0;
	await routeChatCompletions(
		page,
		() => true,
		async (route) => {
			completionRequests += 1;
			await fulfillApiError(route, 401, MISSING_CREDENTIALS);
		},
	);

	await page.goto(SKIP_DIALUP_URL);

	await expect(page.locator("#start-bootstrap-error")).toBeVisible({
		timeout: 10_000,
	});
	const requestsAfterFailure = completionRequests;
	expect(requestsAfterFailure).toBeGreaterThan(0);

	const toggleSessionPicker = () =>
		page.evaluate(() =>
			document.querySelector<HTMLButtonElement>("#sessions-icon")?.click(),
		);

	const recoveryEl = page.locator("#bootstrap-recovery");

	await toggleSessionPicker();
	await expect(page.locator("#sessions-screen")).toBeVisible();
	await toggleSessionPicker();
	await expect(recoveryEl).toBeVisible();
	await expect(recoveryEl).toContainText("HTTP 401: No auth credentials found");

	await toggleSessionPicker();
	await expect(page.locator("#sessions-screen")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(recoveryEl).toBeVisible();

	await page.waitForTimeout(RERENDER_SETTLE_MS);
	expect(completionRequests).toBe(requestsAfterFailure);
});

test("refresh during generation re-enters start screen and restarts generation", async ({
	page,
}) => {
	await holdChatCompletions(page, isJsonModeRequest);

	await page.goto(SKIP_DIALUP_URL);

	await expect(page.locator("#start-screen")).toBeVisible();
	await waitForStartScreenReady(page);

	await stubChatCompletions(page);

	await page.reload();

	await expect(page.locator("#start-screen")).toBeVisible();

	const files = await readSessionFiles(
		page,
		(await activeSessionId(page)) ?? "",
	);
	expect(files).not.toHaveProperty(["engine.dat"]);

	await waitForStartScreenReady(page);
});

test("empty active-session pointer surfaces the start screen on load", async ({
	page,
}) => {
	await stubChatCompletions(page);
	await writeStorageItemsOnInit(page, {
		[ACTIVE_SESSION_KEY]: "test-empty-session-id",
	});

	await page.goto("/");

	await expectView(page, "start", { timeout: 10_000 });
	await expect(page.locator("#start-screen")).toBeVisible();
});
