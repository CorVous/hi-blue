import { expect } from "@playwright/test";
import {
	goToGame,
	panelOf,
	sendMessage,
	testExpectingNoPageErrors as test,
	transcriptOf,
} from "./helpers";

const TWENTY_WORD_REPLY =
	"one two three four five six seven eight nine ten eleven twelve thirteen " +
	"fourteen fifteen sixteen seventeen eighteen nineteen twenty.";

test("AI message content lands in the addressed panel after the round", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page, { sse: [TWENTY_WORD_REPLY] });

	await expect(panelOf(page, ids[0])).toBeVisible();

	await sendMessage(page, `*${names[0]} Hello`);

	const firstTranscript = transcriptOf(page, ids[0]);

	await expect(firstTranscript).not.toHaveText(/thinking…/, {
		timeout: 15_000,
	});

	await expect(firstTranscript).toContainText(TWENTY_WORD_REPLY, {
		timeout: 20_000,
	});
});
