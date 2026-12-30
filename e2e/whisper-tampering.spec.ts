import { expect, type Page } from "@playwright/test";
import {
	findRequestForDaemon,
	goToGame,
	messageContents,
	playRoundAfterReload,
	readDaemonFile,
	reloadIntoGame,
	requireActiveSessionId,
	type SealedConversationEntry,
	sessionFileKey,
	testExpectingNoPageErrors as test,
	writeStorageItems,
} from "./helpers";

const SENTINEL = "FABRICATED_TAMPERED_WHISPER_xyz123";

const FABRICATED_ENTRY_ROUND = 0;

async function appendEntryToDaemonFile(
	page: Page,
	aiId: string,
	entry: SealedConversationEntry,
): Promise<void> {
	const sessionId = await requireActiveSessionId(page);
	const daemonFile = await readDaemonFile(page, sessionId, aiId);
	daemonFile.conversationLog.push(entry);
	await writeStorageItems(page, {
		[sessionFileKey(sessionId, `${aiId}.txt`)]: JSON.stringify(
			daemonFile,
			null,
			2,
		),
	});
}

test("fabricated message appears in target daemon prompt and is absent from others after reload", async ({
	page,
}) => {
	const { ids, names } = await goToGame(page);
	const targetId = ids[0];
	const senderId = ids[1];

	await appendEntryToDaemonFile(page, targetId, {
		kind: "message",
		round: FABRICATED_ENTRY_ROUND,
		from: senderId,
		to: targetId,
		content: SENTINEL,
	});

	await reloadIntoGame(page);
	const daemonRequests = await playRoundAfterReload(page);

	const promptOf = (daemonName: string): string =>
		messageContents(findRequestForDaemon(daemonRequests, daemonName)).join(
			"\n",
		);

	expect(
		promptOf(names[0]),
		"Expected message line not found in target daemon's role turns.",
	).toContain(
		`[Round ${FABRICATED_ENTRY_ROUND}] *${senderId} dms you: ${SENTINEL}`,
	);
	for (const otherName of [names[1], names[2]]) {
		expect(
			promptOf(otherName),
			`Sentinel must NOT appear in ${otherName}'s messages (asymmetric property)`,
		).not.toContain(SENTINEL);
	}
});
