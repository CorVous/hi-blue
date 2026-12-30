import { expect, type Page } from "@playwright/test";
import {
	type ChatRequestBody,
	goToGame,
	isGameplayRequest,
	recordChatRequests,
	sendMessage,
	testExpectingNoPageErrors as test,
} from "./helpers";

async function daemonRequestsOfOneRound(
	page: Page,
	url: string,
): Promise<ChatRequestBody[]> {
	const daemonRequests = recordChatRequests(page, isGameplayRequest);
	const { names } = await goToGame(page, { url });
	await sendMessage(page, `*${names[1]} hello`);
	await expect.poll(() => daemonRequests.length).toBeGreaterThan(0);
	return daemonRequests;
}

test("default daemon turns leave thinking on — requests do NOT include the reasoning field", async ({
	page,
}) => {
	for (const body of await daemonRequestsOfOneRound(page, "/")) {
		expect(body).not.toHaveProperty("reasoning");
	}
});

test("?think=0 turns thinking off — requests add reasoning:{enabled:false}", async ({
	page,
}) => {
	for (const body of await daemonRequestsOfOneRound(page, "/?think=0")) {
		expect(body).toMatchObject({ reasoning: { enabled: false } });
	}
});
