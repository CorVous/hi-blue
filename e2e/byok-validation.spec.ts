import { expect, type Page, type Route } from "@playwright/test";
import {
	goToGame,
	OPENROUTER_KEY_STORAGE_KEY,
	readStorageItem,
	testExpectingNoPageErrors as test,
} from "./helpers";

const AUTH_KEY_URL = "https://openrouter.ai/api/v1/auth/key";

const KEY_VALIDATION_TIMEOUT_MS = 15_000;

async function submitKeyInDialog(page: Page, key: string): Promise<void> {
	await page.click("#byok-cog");
	await expect(page.locator("#byok-dialog")).toBeVisible();
	await page.fill("#byok-key-input", key);
	await page.click("#byok-validate-save");
}

test("a stalled key validation says it is in progress, then times out and frees the button", async ({
	page,
}) => {
	const authKeyRoutes: Route[] = [];
	await page.route(AUTH_KEY_URL, (route) => {
		authKeyRoutes.push(route);
	});

	await page.clock.install();
	await goToGame(page);

	const status = page.locator("#byok-status");
	await submitKeyInDialog(page, "sk-or-v1-stalledkey");
	await expect(status).toHaveText("Validating…");
	await expect.poll(() => authKeyRoutes.length).toBe(1);

	await page.click("#byok-validate-save");
	await expect(status).toHaveText("Validation in progress…");
	expect(authKeyRoutes.length).toBe(1);

	await page.clock.runFor(KEY_VALIDATION_TIMEOUT_MS);
	await expect(status).toContainText("Couldn't reach OpenRouter");
	await expect(page.locator("#byok-save-unverified")).toBeVisible();

	await page.click("#byok-validate-save");
	await expect(status).toHaveText("Validating…");
	await expect.poll(() => authKeyRoutes.length).toBe(2);
});

test("a validated key that the browser refuses to store says so instead of hanging on Validating…", async ({
	page,
}) => {
	await page.addInitScript((refusedKey) => {
		const realSetItem = Storage.prototype.setItem;
		Storage.prototype.setItem = function (key: string, value: string) {
			if (key === refusedKey) {
				throw new DOMException("quota exceeded", "QuotaExceededError");
			}
			realSetItem.call(this, key, value);
		};
	}, OPENROUTER_KEY_STORAGE_KEY);
	await page.route(AUTH_KEY_URL, (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			headers: { "Access-Control-Allow-Origin": "*" },
			body: JSON.stringify({ data: {} }),
		}),
	);

	await goToGame(page);
	await submitKeyInDialog(page, "sk-or-v1-blockedkey");

	await expect(page.locator("#byok-status")).toContainText(
		"Couldn't store the key",
	);
	await expect(page.locator("#byok-dialog")).toBeVisible();
	expect(await readStorageItem(page, OPENROUTER_KEY_STORAGE_KEY)).toBeNull();
});
