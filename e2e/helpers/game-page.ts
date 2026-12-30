import { expect, type Page } from "@playwright/test";
import { type AiHandles, getAiHandles } from "./handles.js";
import { editActiveSessionEngine, type SealedEngine } from "./saved-engine.js";
import {
	type ChatRequestBody,
	isGameplayRequest,
	recordChatRequests,
	stubChatCompletions,
	type WordsFactory,
} from "./stubs.js";

type AssertionTimeout = { timeout?: number };

export const SKIP_DIALUP_URL = "/?skipDialup=1";
export const WIN_IMMEDIATELY_URL = "/?winImmediately=1";

export const COMPLICATION_COUNTDOWN_BEYOND_ANY_SPEC = 100;

export const NO_LIMIT_BUT_THE_TEST_TIMEOUT: AssertionTimeout = { timeout: 0 };

export const CHANGED_IN_ANOTHER_TAB = "changed in another tab";

export const TURN_ONE = /TURN 0*1\b/;

export const ENDGAME_CHOICES = {
	newDaemons: { name: "New daemons", button: "#endgame-new-daemons-btn" },
	sameDaemons: { name: "Same daemons", button: "#endgame-same-daemons-btn" },
	continue: { name: "Continue", button: "#endgame-continue-btn" },
} as const;

export async function expectView(
	page: Page,
	view: "start" | "game" | "sessions",
	options?: AssertionTimeout,
): Promise<void> {
	await expect(page.locator(`main[data-view="${view}"]`)).toBeAttached(options);
}

export async function logIn(
	page: Page,
	{
		beginTimeoutMs = 10_000,
		gameViewTimeoutMs = 10_000,
	}: { beginTimeoutMs?: number; gameViewTimeoutMs?: number } = {},
): Promise<void> {
	await expect(page.locator("#begin")).toBeEnabled({ timeout: beginTimeoutMs });
	await page.locator("#password").fill("password");
	await page.locator("#begin").click();
	await expectView(page, "game", { timeout: gameViewTimeoutMs });
}

type GoToGameOptions = {
	sse?: string[] | WordsFactory;
	blurbFor?: (personaId: string) => string;
	url?: string;
};

export async function goToGame(
	page: Page,
	{ sse, blurbFor, url = "/" }: GoToGameOptions = {},
): Promise<AiHandles> {
	await stubChatCompletions(page, sse, blurbFor);
	const querySeparator = url.includes("?") ? "&" : "?";
	await page.goto(`${url}${querySeparator}skipDialup=1`);
	await logIn(page);
	await expect(page.locator("#composer")).toBeVisible();
	return getAiHandles(page);
}

export async function sendMessage(
	page: Page,
	text: string,
	sendEnabledOptions?: AssertionTimeout,
): Promise<void> {
	await page.fill("#prompt", text);
	await expect(page.locator("#send")).toBeEnabled(sendEnabledOptions);
	await page.click("#send");
}

export async function waitForRoundSettled(
	page: Page,
	options?: AssertionTimeout,
): Promise<void> {
	await expect(page.locator("#stage")).not.toHaveAttribute(
		"data-round-in-flight",
		"true",
		options,
	);
}

export async function reachEndgame(page: Page): Promise<AiHandles> {
	const handles = await goToGame(page, { url: WIN_IMMEDIATELY_URL });
	await sendMessage(page, `*${handles.names[0]} hello`);
	await expect(page.locator("#endgame")).toBeVisible({ timeout: 15_000 });
	return handles;
}

export async function reloadIntoGame(
	page: Page,
	composerVisibleOptions?: AssertionTimeout,
): Promise<void> {
	await page.reload();
	await expect(page.locator("#composer")).toBeVisible(composerVisibleOptions);
}

export async function reloadWithEditedEngine(
	page: Page,
	edit: (sealed: SealedEngine) => void,
	composerVisibleOptions?: AssertionTimeout,
): Promise<void> {
	await editActiveSessionEngine(page, edit);
	await reloadIntoGame(page, composerVisibleOptions);
}

export async function setComplicationCountdown(
	page: Page,
	countdown: number,
): Promise<void> {
	await reloadWithEditedEngine(page, (sealed) => {
		sealed.complicationSchedule.countdown = countdown;
	});
}

export async function playRoundAfterReload(
	page: Page,
	sendEnabledOptions?: AssertionTimeout,
): Promise<ChatRequestBody[]> {
	const { names } = await getAiHandles(page);
	const daemonRequests = recordChatRequests(page, isGameplayRequest);
	await sendMessage(page, `*${names[0]} hi`, sendEnabledOptions);
	await expect
		.poll(() => daemonRequests.length, { timeout: 30_000 })
		.toBeGreaterThanOrEqual(names.length);
	return daemonRequests;
}
