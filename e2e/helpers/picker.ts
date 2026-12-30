import { expect, type Locator, type Page } from "@playwright/test";
import { expectView } from "./game-page.js";

export async function openPicker(page: Page): Promise<void> {
	await page.locator("#sessions-icon").click();
	await expectView(page, "sessions");
}

export async function closePicker(page: Page): Promise<void> {
	await page.locator("#sessions-icon").click();
	await expectView(page, "game");
}

export function sessionRow(page: Page, sessionId: string): Locator {
	return page.locator(`.session-row[data-session-id="${sessionId}"]`);
}

export function rowButton(
	row: Locator,
	label: "load" | "dup" | "rm" | "confirm rm" | "cancel",
): Locator {
	return row.locator(".ops button", { hasText: `[ ${label} ]` });
}

export async function loadSeededSession(
	page: Page,
	sessionId: string,
): Promise<void> {
	await page.locator("#sessions-icon").click();
	await rowButton(sessionRow(page, sessionId), "load").click();
	await expectView(page, "game");
	await expect(page.locator("#panels")).toContainText("Red");
}
