import { expect, test } from "@playwright/test";
import {
	goToGame,
	recordChatRequests,
	sendMessage,
	systemPromptOf,
} from "./helpers";

function blurbSentinelFor(personaId: string): string {
	return `Synthesized blurb sentinel for ${personaId}.`;
}

test("new-game synthesis blurbs land in turn-stream system prompts", async ({
	page,
}) => {
	const streamingBodies = recordChatRequests(
		page,
		(body) => body?.stream === true,
	);

	const { ids, names } = await goToGame(page, { blurbFor: blurbSentinelFor });

	for (const id of ids) {
		expect(id).toMatch(/^[a-z0-9]{4}$/);
	}

	await sendMessage(page, `*${names[0]} hi`);

	await expect
		.poll(() => streamingBodies.length, { timeout: 30_000 })
		.toBeGreaterThanOrEqual(3);

	for (const id of ids) {
		const sentinel = blurbSentinelFor(id);
		const matchingBody = streamingBodies.find(
			(body) =>
				systemPromptOf(body).includes(sentinel) ||
				body.messages?.some(
					(m) => m.role === "system" && (m.content ?? "").includes(sentinel),
				),
		);
		expect(
			matchingBody,
			`expected SSE body whose system prompt embeds synthesized blurb for ${id} (sentinel: "${sentinel}"). Observed ${streamingBodies.length} bodies.`,
		).toBeDefined();
	}
});
