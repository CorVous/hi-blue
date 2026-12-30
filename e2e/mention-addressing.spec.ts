import { expect, test } from "@playwright/test";
import {
	goToGame,
	readTranscripts,
	renderedPlayerLine,
	sendMessage,
	testExpectingNoPageErrors,
	transcriptOf,
} from "./helpers";

test("the address dropdown is gone and Send stays disabled without a mention", async ({
	page,
}) => {
	await goToGame(page);
	await expect(page.locator("#address")).toHaveCount(0);
	await expect(page.locator("#prompt")).toHaveValue("");
	await expect(page.locator("#send")).toBeDisabled();

	await page.fill("#prompt", "hi");
	await expect(page.locator("#send")).toBeDisabled();
});

testExpectingNoPageErrors(
	"typing '*<ai1> hi' enables Send and submits to that transcript only",
	async ({ page }) => {
		const { ids, names } = await goToGame(page, { sse: ["greetings"] });

		await sendMessage(page, `*${names[1]} hi`);

		await expect(transcriptOf(page, ids[1])).toContainText("greetings", {
			timeout: 30_000,
		});

		const playerLine = renderedPlayerLine("hi");
		const transcripts = await readTranscripts(page, ids);
		expect(transcripts[1]).toContain(playerLine);
		expect(transcripts[0]).not.toContain(playerLine);
		expect(transcripts[2]).not.toContain(playerLine);
	},
);
