import { expect } from "@playwright/test";
import {
	goToGame,
	NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	readTranscripts,
	renderedPlayerLine,
	sendMessage,
	testExpectingNoPageErrors as test,
} from "./helpers";

const COMPLETIONS_IN_CALL_ORDER = [
	"alpha beta gamma",
	"one two",
	"x y z",
] as const;

test("addressed message lands only on first panel; each call-order completion lands in exactly one panel", async ({
	page,
}) => {
	let callIndex = 0;
	const { ids, names } = await goToGame(page, {
		sse: () => {
			const completion =
				COMPLETIONS_IN_CALL_ORDER[
					callIndex++ % COMPLETIONS_IN_CALL_ORDER.length
				] ?? "";
			return completion.split(" ").map((word) => `${word} `);
		},
	});

	const messageAfterMention = "hello first panel";
	await sendMessage(
		page,
		`*${names[0]} ${messageAfterMention}`,
		NO_LIMIT_BUT_THE_TEST_TIMEOUT,
	);

	await page.waitForFunction(
		({ completions, aiIds }) => {
			const texts = aiIds.map(
				(ai) =>
					document.querySelector(`[data-transcript="${ai}"]`)?.textContent ??
					"",
			);
			return completions.every((c) => texts.some((t) => t.includes(c)));
		},
		{ completions: COMPLETIONS_IN_CALL_ORDER, aiIds: ids },
		{ timeout: 30_000 },
	);

	const transcripts = await readTranscripts(page, ids);
	const [firstTranscript = "", secondTranscript, thirdTranscript] = transcripts;

	const playerLine = renderedPlayerLine(messageAfterMention);
	const playerLineOccurrences = firstTranscript.split(playerLine).length - 1;
	expect(playerLineOccurrences).toBe(1);
	expect(secondTranscript).not.toContain(playerLine);
	expect(thirdTranscript).not.toContain(playerLine);

	for (const completion of COMPLETIONS_IN_CALL_ORDER) {
		const count = transcripts.filter((t) => t.includes(completion)).length;
		expect(
			count,
			`Completion "${completion}" should appear in exactly 1 transcript`,
		).toBe(1);
	}
});
