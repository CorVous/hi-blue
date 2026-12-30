import { expect, type Page } from "@playwright/test";
import {
	type AiHandles,
	ARCHIVE_PREFIX,
	activeSessionId,
	COMPLICATION_COUNTDOWN_BEYOND_ANY_SPEC,
	expectView,
	goToGame,
	isGameplayRequest,
	isRequestForDaemon,
	listSessionIds,
	logIn,
	messageContents,
	reachEndgame,
	readDaemonFile,
	readSessionFiles,
	recordChatRequests,
	renderedPlayerLine,
	requireActiveSessionId,
	sendMessage,
	setComplicationCountdown,
	storeOpenRouterKeyOnInit,
	TURN_ONE,
	testExpectingNoPageErrors as test,
	transcriptOf,
	WIN_IMMEDIATELY_URL,
} from "./helpers";

const NEW_ROOM_BROADCAST = "The sysadmin has created a new room.";
const WEATHER_BROADCAST = "The weather has changed.";

async function reachEndgameAfterFinalRound(
	page: Page,
	finalRound: "quiet" | "weather-change",
): Promise<AiHandles> {
	const handles = await goToGame(page, { url: WIN_IMMEDIATELY_URL });
	await setComplicationCountdown(
		page,
		finalRound === "weather-change"
			? 1
			: COMPLICATION_COUNTDOWN_BEYOND_ANY_SPEC,
	);

	if (finalRound === "weather-change") {
		await page.evaluate(() => {
			const pinned = window as unknown as { e2eUnpinnedRandom?: () => number };
			pinned.e2eUnpinnedRandom = Math.random;
			Math.random = () => 0;
		});
	}
	await sendMessage(page, `*${handles.names[0]} hello`);
	await expect(page.locator("#endgame")).toBeVisible({ timeout: 15_000 });
	if (finalRound === "weather-change") {
		await page.evaluate(() => {
			const pinned = window as unknown as { e2eUnpinnedRandom?: () => number };
			if (pinned.e2eUnpinnedRandom) Math.random = pinned.e2eUnpinnedRandom;
		});
	}
	return handles;
}

test("game_ended disables the composer, shows endgame choices without Continue, and keeps the session pointer and URL", async ({
	page,
}) => {
	const { names } = await goToGame(page, { url: WIN_IMMEDIATELY_URL });

	const urlBefore = page.url();

	await sendMessage(page, `*${names[0]} hello`);

	await expect(page.locator("#send")).toBeDisabled({ timeout: 30_000 });
	await expect(page.locator("#prompt")).toBeDisabled();

	await expect(page.locator("#endgame")).toBeVisible();
	await expect(page.locator("#endgame-new-daemons-btn")).toBeVisible();
	await expect(page.locator("#endgame-same-daemons-btn")).toBeVisible();
	await expect(page.locator("#endgame-continue-btn")).toBeHidden();

	expect(
		await activeSessionId(page),
		"active-session pointer must be kept after game_ended",
	).not.toBeNull();
	expect(page.url(), "URL must not change after game_ended").toBe(urlBefore);
});

async function expectPlayableGameAfterEndgame(page: Page) {
	await expectView(page, "game", { timeout: 15_000 });
	await expect(page.locator("#composer")).toBeVisible({ timeout: 15_000 });
	await expect(page.locator("#endgame")).toBeHidden();
	await expect(page.locator("#prompt")).toBeEnabled();
}

test("Same Daemons leaves the endgame screen and re-enables the prompt", async ({
	page,
}) => {
	await reachEndgame(page);
	await page.locator("#endgame-same-daemons-btn").click();

	await expectPlayableGameAfterEndgame(page);
});

test("Continue leaves the endgame screen and re-enables the prompt", async ({
	page,
}) => {
	await storeOpenRouterKeyOnInit(page);

	const { ids } = await reachEndgame(page);
	await expect(page.locator("#endgame-continue-btn")).toBeVisible();
	await expect(page.locator("#topinfo-left")).toContainText("EPOCH 01");
	const transcript = transcriptOf(page, ids[0]);
	await expect(transcript).toContainText(renderedPlayerLine("hello"));
	const endedTranscript = (await transcript.textContent()) ?? "";
	await page.locator("#endgame-continue-btn").click();

	await expectPlayableGameAfterEndgame(page);

	await expect(page.locator("#topinfo-left")).toContainText("EPOCH 02");
	await expect(transcript).toHaveText(endedTranscript);

	const files = await readSessionFiles(
		page,
		await requireActiveSessionId(page),
	);
	const storedDaemonLog = files[`${ids[0]}.txt`] ?? "";
	expect(storedDaemonLog).toContain("hello");
	expect(storedDaemonLog).toContain(NEW_ROOM_BROADCAST);
});

for (const finalRound of ["quiet", "weather-change"] as const) {
	test(`the first request after Continue ends with the new-room broadcast and the new player message (final round ${finalRound})`, async ({
		page,
	}) => {
		await storeOpenRouterKeyOnInit(page);

		const { names, ids } = await reachEndgameAfterFinalRound(page, finalRound);
		const daemonName = names[0];
		const { conversationLog: endedLog } = await readDaemonFile(
			page,
			await requireActiveSessionId(page),
			ids[0],
		);
		const weatherChange = endedLog.filter((entry) =>
			entry.content?.includes(WEATHER_BROADCAST),
		);
		expect(weatherChange).toEqual(
			finalRound === "weather-change"
				? [expect.objectContaining({ round: 1 })]
				: [],
		);
		await expect(page.locator("#topinfo-left")).toHaveText(TURN_ONE);
		await page.locator("#endgame-continue-btn").click();
		await expectPlayableGameAfterEndgame(page);
		await expect(page.locator("#topinfo-left")).toHaveText(TURN_ONE);

		const daemonRequests = recordChatRequests(
			page,
			(body) => isGameplayRequest(body) && isRequestForDaemon(body, daemonName),
		);

		await sendMessage(page, `*${daemonName} new room hello`);
		await expect.poll(() => daemonRequests.length).toBeGreaterThan(0);

		const contents = messageContents(daemonRequests[0] ?? null);
		const currentState = contents[contents.length - 1] ?? "";
		const logTail = contents.slice(0, -1);
		expect(logTail[logTail.length - 1]).toContain("new room hello");
		expect(logTail[logTail.length - 2]).toContain(NEW_ROOM_BROADCAST);
		const oldHello = logTail.findIndex((c) => c.includes("dms you: hello"));
		expect(oldHello).toBeGreaterThan(0);
		expect(oldHello).toBeLessThan(logTail.length - 2);
		const oldWeather = logTail.findIndex((c) => c.includes(WEATHER_BROADCAST));
		if (finalRound === "weather-change") {
			expect(oldWeather).toBeGreaterThan(oldHello);
			expect(oldWeather).toBeLessThan(logTail.length - 2);
		} else {
			expect(oldWeather).toBe(-1);
		}
		expect(currentState).toContain(`[announcement] ${NEW_ROOM_BROADCAST}`);
		expect(currentState.match(/\[announcement\]/g)).toHaveLength(1);
	});
}

test("New Daemons archives the session, mints a new one, and hides the endgame on the start screen and in the next game", async ({
	page,
}) => {
	await reachEndgame(page);
	const sessionBefore = await requireActiveSessionId(page);
	await page.locator("#endgame-new-daemons-btn").click();

	await expectView(page, "start", { timeout: 15_000 });
	await expect(page.locator("#endgame")).toBeHidden();
	const sessionAfter = await activeSessionId(page);
	expect(sessionAfter).not.toBeNull();
	expect(sessionAfter).not.toBe(sessionBefore);
	expect(await listSessionIds(page, ARCHIVE_PREFIX)).toEqual([sessionBefore]);

	await logIn(page, { beginTimeoutMs: 15_000, gameViewTimeoutMs: 15_000 });
	await expectPlayableGameAfterEndgame(page);
});
