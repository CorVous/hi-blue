import { expect, type Page } from "@playwright/test";
import {
	ACTIVE_SESSION_KEY,
	activeSessionId,
	expectView,
	goToGame,
	obfuscateEngineBlob,
	openPicker,
	readSessionFiles,
	rowButton,
	seedOkSessionOnInit,
	sessionRow,
	sessionStorageItems,
	stubChatCompletions,
	testExpectingNoPageErrors as test,
	writeStorageItemsOnInit,
} from "./helpers";

const SCHEMA_WITHOUT_ARCHIVE_ENTRY = 999;

const RETIRED_SCHEMA_WITH_ARCHIVED_BUILD = 11;

const ARCHIVED_BUILD_VERSION = "0.0.2-beta.2";

const ARCHIVED_BUILD_HREF = `./v/${ARCHIVED_BUILD_VERSION}/`;

const ACTIVE_OK_SESSION = "0xAAAA";

function setActiveSessionOnInit(page: Page, sessionId: string): Promise<void> {
	return writeStorageItemsOnInit(page, { [ACTIVE_SESSION_KEY]: sessionId });
}

function sessionFilesWithoutEngine(
	lastSavedAt: string,
): Record<string, string> {
	return {
		"meta.json": JSON.stringify({
			createdAt: "2025-01-01T00:00:00.000Z",
			lastSavedAt,
			epoch: 1,
			round: 0,
		}),
		"red.txt": "{}",
	};
}

function engineBytesStampedWith(schemaVersion: number): string {
	return obfuscateEngineBlob(JSON.stringify({ schemaVersion }));
}

function seedBrokenSessionOnInit(page: Page, sessionId: string): Promise<void> {
	return writeStorageItemsOnInit(
		page,
		sessionStorageItems(
			sessionId,
			sessionFilesWithoutEngine("2025-01-01T08:00:00.000Z"),
		),
	);
}

function seedVersionMismatchOnInit(
	page: Page,
	sessionId: string,
	schemaVersion = SCHEMA_WITHOUT_ARCHIVE_ENTRY,
): Promise<void> {
	return writeStorageItemsOnInit(
		page,
		sessionStorageItems(sessionId, {
			...sessionFilesWithoutEngine("2025-01-01T06:00:00.000Z"),
			"engine.dat": engineBytesStampedWith(schemaVersion),
		}),
	);
}

async function seedActiveOkSessionOnInit(page: Page): Promise<void> {
	await setActiveSessionOnInit(page, ACTIVE_OK_SESSION);
	await seedOkSessionOnInit(
		page,
		ACTIVE_OK_SESSION,
		"2025-03-01T10:00:00.000Z",
	);
}

async function openPickerFromSeededSession(page: Page): Promise<void> {
	await page.goto("/");
	await page.locator("#sessions-icon").click();
	await expect(page.locator("#sessions-screen")).toBeVisible();
}

test("picker renders ok/broken/version-mismatch rows with correct tags and buttons", async ({
	page,
}) => {
	await seedActiveOkSessionOnInit(page);
	await seedBrokenSessionOnInit(page, "0xBBBB");
	await seedVersionMismatchOnInit(page, "0xCCCC");

	await openPickerFromSeededSession(page);

	const okRow = sessionRow(page, ACTIVE_OK_SESSION);
	await expect(okRow).toBeVisible();
	await expect(rowButton(okRow, "load")).toBeVisible();
	await expect(rowButton(okRow, "dup")).toBeVisible();
	await expect(rowButton(okRow, "rm")).toBeVisible();

	const brokenRow = sessionRow(page, "0xBBBB");
	await expect(brokenRow).toBeVisible();
	await expect(brokenRow.locator(".tag-corrupt")).toBeVisible();
	await expect(rowButton(brokenRow, "rm")).toBeVisible();
	await expect(rowButton(brokenRow, "load")).not.toBeVisible();

	const vmRow = sessionRow(page, "0xCCCC");
	await expect(vmRow).toBeVisible();
	await expect(vmRow.locator(".tag-version-mismatch")).toBeVisible();
	await expect(rowButton(vmRow, "rm")).toBeVisible();
	await expect(rowButton(vmRow, "load")).not.toBeVisible();
});

test("[ load ] flow: click load on non-active row → game view", async ({
	page,
}) => {
	await stubChatCompletions(page);
	await seedActiveOkSessionOnInit(page);
	await seedOkSessionOnInit(page, "0xBBBB");

	await openPickerFromSeededSession(page);

	await rowButton(sessionRow(page, "0xBBBB"), "load").click();

	await expectView(page, "game");
	expect(await activeSessionId(page)).toBe("0xBBBB");
});

test("[ dup ] flow: click dup → two rows, active pointer unchanged", async ({
	page,
}) => {
	await seedActiveOkSessionOnInit(page);

	await openPickerFromSeededSession(page);

	await expect(page.locator(".session-row")).toHaveCount(1);

	await rowButton(sessionRow(page, ACTIVE_OK_SESSION), "dup").click();

	await expect(page.locator(".session-row")).toHaveCount(2);
	expect(await activeSessionId(page)).toBe(ACTIVE_OK_SESSION);
});

test("[ rm ] confirm/cancel flow", async ({ page }) => {
	await seedActiveOkSessionOnInit(page);

	await openPickerFromSeededSession(page);
	await expect(page.locator(".session-row")).toHaveCount(1);

	const row = sessionRow(page, ACTIVE_OK_SESSION);
	await rowButton(row, "rm").click();

	await expect(rowButton(row, "confirm rm")).toBeVisible();
	await expect(rowButton(row, "cancel")).toBeVisible();

	await rowButton(row, "cancel").click();
	await expect(page.locator(".session-row")).toHaveCount(1);
	await expect(rowButton(row, "rm")).toBeVisible();

	await rowButton(row, "rm").click();
	await rowButton(row, "confirm rm").click();

	await expect(page.locator(".session-row")).toHaveCount(0);
});

test("sessions-icon opens the sessions view and toggles back to game on second click", async ({
	page,
}) => {
	await goToGame(page);
	const sessionsIcon = page.locator("#sessions-icon");
	await expect(sessionsIcon).toBeVisible();

	await sessionsIcon.click();
	await expectView(page, "sessions");
	await expect(page.locator("#sessions-screen")).toBeVisible();

	await sessionsIcon.click();
	await expectView(page, "game");
	await expect(page.locator("#composer")).toBeVisible();
});

test("refresh while picker is open lands on the game view (picker state is in-memory)", async ({
	page,
}) => {
	await goToGame(page);
	await openPicker(page);

	await page.reload();
	await expectView(page, "game");
	await expect(page.locator("#composer")).toBeVisible();
	await expect(page.locator("#banner")).not.toBeEmpty();
	await expect(page.locator("#topinfo-left")).toContainText("SESSION 0x");
	await expect(page.locator("#topinfo-left")).toContainText("EPOCH");
	await expect(page.locator("#topinfo-right")).toContainText(
		"connection stable",
	);
});

test("Escape on the picker returns to the game view", async ({ page }) => {
	await goToGame(page);
	await openPicker(page);

	await page.keyboard.press("Escape");
	await expectView(page, "game");
	await expect(page.locator("#composer")).toBeVisible();
});

test("broken-session banner: active session with missing engine.dat → sessions view with reason", async ({
	page,
}) => {
	await setActiveSessionOnInit(page, "0xBROK");
	await seedBrokenSessionOnInit(page, "0xBROK");

	await page.goto("/");

	await expectView(page, "sessions");
	await expect(page.locator("main")).toHaveAttribute("data-reason", "broken");

	const banner = page.locator("#sessions-banner");
	await expect(banner).toBeVisible();
	await expect(banner).toContainText("unreadable");
});

test("version-mismatch banner: active session with stale schema → sessions view with reason", async ({
	page,
}) => {
	await setActiveSessionOnInit(page, "0xSTAL");
	await seedVersionMismatchOnInit(page, "0xSTAL");

	await page.goto("/");

	await expectView(page, "sessions");
	await expect(page.locator("main")).toHaveAttribute(
		"data-reason",
		"version-mismatch",
	);

	const banner = page.locator("#sessions-banner");
	await expect(banner).toBeVisible();
	await expect(banner).toContainText("It has been kept");
});

test("version-mismatch archive link: a session stamped with retired schema 11 links to the archived build", async ({
	page,
}) => {
	await setActiveSessionOnInit(page, "0xV11X");
	await seedVersionMismatchOnInit(
		page,
		"0xV11X",
		RETIRED_SCHEMA_WITH_ARCHIVED_BUILD,
	);

	await page.goto("/");

	await expectView(page, "sessions");
	await expect(page.locator("main")).toHaveAttribute(
		"data-reason",
		"version-mismatch",
	);

	const banner = page.locator("#sessions-banner");
	await expect(banner).toBeVisible();
	await expect(banner).toContainText("Continue it in");
	await expect(banner.locator("a")).toHaveAttribute(
		"href",
		ARCHIVED_BUILD_HREF,
	);

	const row = sessionRow(page, "0xV11X");
	await expect(row.locator(".tag-version-mismatch")).toBeVisible();
	const note = row.locator(".session-version-note");
	await expect(note).toContainText(`v${ARCHIVED_BUILD_VERSION}`);
	await expect(note.locator("a")).toHaveAttribute("href", ARCHIVED_BUILD_HREF);
	await expect(rowButton(row, "load")).toHaveCount(0);

	const filesAfter = await readSessionFiles(page, "0xV11X");
	expect(filesAfter["engine.dat"]).toBe(
		engineBytesStampedWith(RETIRED_SCHEMA_WITH_ARCHIVED_BUILD),
	);
	expect(filesAfter["red.txt"]).toBe("{}");
});

test("[ + new session ] flow: click → start view, new active pointer", async ({
	page,
}) => {
	await stubChatCompletions(page);
	await seedActiveOkSessionOnInit(page);

	await openPickerFromSeededSession(page);

	await page.locator("#sessions-new").click();

	await expectView(page, "start");
	await expect(page.locator("#start-screen")).toBeVisible();

	const activeId = await activeSessionId(page);
	expect(activeId).not.toBe(ACTIVE_OK_SESSION);
	expect(activeId).toMatch(/^0x[0-9A-Fa-f]{4}$/i);
});

test("Escape closes the picker while the hidden prompt still holds focus", async ({
	page,
}) => {
	await goToGame(page);
	await openPicker(page);
	await expect(page.locator("#composer")).toBeHidden();

	await page.evaluate(() => {
		document
			.querySelector("#prompt")
			?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
	});
	await expectView(page, "game");
	await expect(page.locator("#composer")).toBeVisible();
});

test("Escape in a visible text field on the picker leaves the picker open", async ({
	page,
}) => {
	await goToGame(page);
	await openPicker(page);

	await page.evaluate(() => {
		const field = document.createElement("input");
		document.querySelector("#sessions-screen")?.appendChild(field);
		field.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
		);
	});
	await expectView(page, "sessions");
});
