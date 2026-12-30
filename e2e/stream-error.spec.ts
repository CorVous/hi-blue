import { expect, type Page } from "@playwright/test";
import {
	fulfillSse,
	goToGame,
	isGameplayRequest,
	routeChatCompletions,
	sendMessage,
	sseBody,
	testExpectingNoPageErrors as test,
	toolCallChunk,
	transcriptOf,
} from "./helpers";

const REASONING_CHUNK = {
	choices: [{ delta: { reasoning: "thinking about it" } }],
};

const ERROR_CHUNK = {
	error: { code: 502, message: "Provider disconnected mid-stream" },
	choices: [{ delta: { content: "" }, finish_reason: "error" }],
};

function answerDaemonTurnsWith(page: Page, body: string): Promise<void> {
	return routeChatCompletions(page, isGameplayRequest, (route) =>
		fulfillSse(route, body),
	);
}

test("an error chunk before any content or tool call fails the round with #round-error", async ({
	page,
}) => {
	const { names } = await goToGame(page);
	await answerDaemonTurnsWith(page, sseBody(REASONING_CHUNK, ERROR_CHUNK));

	await sendMessage(page, `*${names[0]} hello`);

	const roundError = page.locator("#round-error");
	await expect(roundError).toBeVisible({ timeout: 15_000 });
	await expect(roundError).toContainText("Provider disconnected mid-stream");
});

test("an error chunk after a message tool call keeps the message and completes the round", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page);
	const messageCall = toolCallChunk("message", {
		to: "blue",
		content: "kept before the error",
	});
	await answerDaemonTurnsWith(page, sseBody(messageCall, ERROR_CHUNK));

	await sendMessage(page, `*${names[0]} hello`);

	for (const id of ids) {
		await expect(transcriptOf(page, id)).toContainText(
			"kept before the error",
			{ timeout: 15_000 },
		);
	}
	await expect(page.locator("#round-error")).toBeHidden();
});
