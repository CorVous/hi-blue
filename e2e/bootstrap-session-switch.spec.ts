import { expect, type Page } from "@playwright/test";
import {
	ACTIVE_SESSION_KEY,
	expectView,
	holdChatCompletions,
	isDualContentPackRequest,
	listSessionIds,
	logIn,
	openPicker,
	parseRequestBody,
	pickerOkSessionFiles,
	releaseAndSettle,
	SKIP_DIALUP_URL,
	sessionStorageItems,
	stubChatCompletions,
	testExpectingNoPageErrors as test,
} from "./helpers";

const BOOTSTRAP_LOADING_TIMEOUT_MS = 300_000;

const SEEDED_SESSION = "0xAAAA";

async function connect(page: Page): Promise<void> {
	await logIn(page, { beginTimeoutMs: 15_000, gameViewTimeoutMs: 15_000 });
}

async function startNewSessionFromPicker(page: Page): Promise<void> {
	await openPicker(page);
	await page.locator("#sessions-new").click();
	await expectView(page, "start");
}

test("a timed-out loading flow that succeeds after the player abandoned it does not take over the start screen", async ({
	page,
}) => {
	await page.clock.install();
	await stubChatCompletions(page);
	const contentPacks = await holdChatCompletions(
		page,
		isDualContentPackRequest,
	);
	let abortedContentPackRequests = 0;
	page.on("requestfailed", (request) => {
		if (isDualContentPackRequest(parseRequestBody(request))) {
			abortedContentPackRequests++;
		}
	});
	await page.goto(SKIP_DIALUP_URL);
	await connect(page);
	await expect.poll(contentPacks.requestCount).toBeGreaterThan(0);

	await page.clock.fastForward(BOOTSTRAP_LOADING_TIMEOUT_MS + 1_000);
	await expect(page.locator("#bootstrap-recovery")).toBeVisible();
	await expect.poll(() => abortedContentPackRequests).toBe(1);
	await page.locator("#bootstrap-recovery-abandon").click();
	await expectView(page, "start");

	await releaseAndSettle(page, contentPacks);

	await expectView(page, "start");
	await expect(page.locator("#start-screen")).toBeVisible();
	expect(await listSessionIds(page)).toEqual([]);

	await connect(page);
	await expect(page.locator("#composer")).toBeVisible({ timeout: 15_000 });
	await expect(page.locator("#prompt")).toBeEnabled();
	expect(await listSessionIds(page)).toHaveLength(1);
});

test("a new game shows epoch 01 after a session with a later epoch was open", async ({
	page,
}) => {
	await stubChatCompletions(page);
	const files = pickerOkSessionFiles("2025-03-01T10:00:00.000Z");
	const meta = JSON.parse(files["meta.json"] ?? "{}") as Record<
		string,
		unknown
	>;
	await page.addInitScript(
		({ activeKey, items }) => {
			if (localStorage.getItem(activeKey) !== null) return;
			for (const [key, value] of Object.entries(items)) {
				localStorage.setItem(key, value);
			}
		},
		{
			activeKey: ACTIVE_SESSION_KEY,
			items: {
				[ACTIVE_SESSION_KEY]: SEEDED_SESSION,
				...sessionStorageItems(SEEDED_SESSION, {
					...files,
					"meta.json": JSON.stringify({ ...meta, epoch: 3 }),
				}),
			},
		},
	);

	await page.goto(SKIP_DIALUP_URL);
	await expect(page.locator("#topinfo-left")).toContainText("EPOCH 03");

	await startNewSessionFromPicker(page);
	await connect(page);
	await expect(page.locator("#composer")).toBeVisible({ timeout: 15_000 });
	await expect(page.locator("#topinfo-left")).toContainText("EPOCH 01");
});
