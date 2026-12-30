import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOTSTRAP_LOADING_TIMEOUT_MS } from "../game/bootstrap.js";
import { startGame } from "../game/engine.js";
import type { GameState } from "../game/types.js";
import {
	saveActiveSession,
	setActiveSessionId,
} from "../persistence/session-storage.js";
import { type SessionSave, showEndgame } from "../views/game-endgame.js";
import { getEl, getMain, mountIndexPage } from "./fixtures/index-page";
import { installLocalStorageStub } from "./fixtures/local-storage";
import {
	holdContentPacks,
	STATIC_CONTENT_PACK,
} from "./fixtures/static-content-packs";
import { STATIC_PERSONAS } from "./fixtures/static-personas";
import { waitUntilPasses } from "./fixtures/wait-until-passes";

const generateDualContentPacks = vi.hoisted(() => vi.fn());

vi.mock("../../content/content-pack-generator", () => ({
	generateDualContentPacks,
}));

const UNSAVED: SessionSave = { sessionId: null, lastSavedAt: null };

function endedGame(): GameState {
	return {
		...startGame(STATIC_PERSONAS, STATIC_CONTENT_PACK, {
			budgetPerAi: 5,
			rng: () => 0,
		}),
		isComplete: true,
		outcome: "win",
	};
}

function show(state: GameState, save: SessionSave): void {
	showEndgame(getMain(), state, save, () => undefined);
}

function useBothControls(): void {
	getEl<HTMLButtonElement>("#download-ais-btn").click();
	getEl<HTMLInputElement>("#diagnostics-summary").value = "curious";
	getEl<HTMLButtonElement>("#submit-diagnostics-btn").click();
}

function controlsUsed(): { download: boolean; diagnostics: boolean } {
	return {
		download: getEl<HTMLButtonElement>("#download-ais-btn").disabled,
		diagnostics: getEl<HTMLButtonElement>("#submit-diagnostics-btn").disabled,
	};
}

describe("showEndgame — download and diagnostics belong to one ended game", () => {
	beforeEach(() => {
		installLocalStorageStub();
		mountIndexPage();
		getMain().dataset.view = "game";
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
		vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		document.body.innerHTML = "";
	});

	it("keeps both controls used when the same unsaved game is shown again", () => {
		const game = endedGame();
		show(game, UNSAVED);
		useBothControls();

		show(game, UNSAVED);

		expect(controlsUsed()).toEqual({ download: true, diagnostics: true });
	});

	it("starts a later unsaved game with both controls fresh", () => {
		show(endedGame(), UNSAVED);
		useBothControls();

		show(endedGame(), UNSAVED);

		expect(controlsUsed()).toEqual({ download: false, diagnostics: false });
		expect(document.querySelector("#download-status")?.textContent).toBe("");
	});

	it("keeps both controls used when the same save is restored again", () => {
		const save = { sessionId: "0xAAAA", lastSavedAt: "2026-01-01T00:00:00Z" };
		show(endedGame(), save);
		useBothControls();

		show(endedGame(), { ...save });

		expect(controlsUsed()).toEqual({ download: true, diagnostics: true });
	});

	it("starts a later game that ended under the same session id fresh", () => {
		show(endedGame(), {
			sessionId: "0xBBBB",
			lastSavedAt: "2026-01-01T00:00:00Z",
		});
		useBothControls();

		show(endedGame(), {
			sessionId: "0xBBBB",
			lastSavedAt: "2026-01-02T00:00:00Z",
		});

		expect(controlsUsed()).toEqual({ download: false, diagnostics: false });
	});
});

describe("showEndgame — a choice that outlives the endgame screen", () => {
	beforeEach(() => {
		installLocalStorageStub();
		mountIndexPage();
		getMain().dataset.view = "game";
		generateDualContentPacks.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		document.body.innerHTML = "";
	});

	async function continueWithHeldPacks(sessionId: string) {
		const game = endedGame();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
		setActiveSessionId(sessionId);
		const firstSave = saveActiveSession(game, { sessionId });
		if (!firstSave.ok) throw new Error("test: could not save the ended game");
		const releasePacks = holdContentPacks(generateDualContentPacks);
		const releaseEndedGame = vi.fn();
		showEndgame(
			getMain(),
			game,
			{ sessionId, lastSavedAt: firstSave.lastSavedAt },
			releaseEndedGame,
		);
		getEl("#endgame-continue-btn").click();
		await waitUntilPasses(() =>
			expect(generateDualContentPacks).toHaveBeenCalled(),
		);
		const saveFromOtherTab = (ended: GameState): void => {
			vi.setSystemTime(new Date("2026-01-01T00:01:00.000Z"));
			const otherTabSave = saveActiveSession(
				{ ...ended, isComplete: false },
				{ sessionId, createdAt: "2026-01-01T00:00:00.000Z" },
			);
			if (!otherTabSave.ok) throw new Error("test: other tab could not save");
		};
		return { game, releasePacks, releaseEndedGame, saveFromOtherTab };
	}

	it("leaves the room another tab continued alone when a stale Continue lands after the endgame was replaced", async () => {
		const { game, releasePacks, releaseEndedGame, saveFromOtherTab } =
			await continueWithHeldPacks("0xCCCC");
		saveFromOtherTab(game);
		getEl("#endgame").hidden = true;
		releasePacks();

		await waitUntilPasses(() =>
			expect(
				document.querySelector<HTMLElement>("#persistence-warning")?.hidden,
			).toBe(false),
		);
		expect(releaseEndedGame).not.toHaveBeenCalled();
		expect(getMain().dataset.view).toBe("game");
	});

	it("releases the stale ended game when a refused Continue lands while the sessions picker covers it", async () => {
		const { game, releasePacks, releaseEndedGame, saveFromOtherTab } =
			await continueWithHeldPacks("0xCCCD");
		getMain().dataset.view = "sessions";
		saveFromOtherTab(game);
		releasePacks();

		await waitUntilPasses(() =>
			expect(releaseEndedGame).toHaveBeenCalledTimes(1),
		);
		expect(getMain().dataset.view).toBe("sessions");
	});

	it("gives up on a same-daemons build that never finishes and offers the choices again", async () => {
		vi.useFakeTimers();
		generateDualContentPacks.mockReturnValue(new Promise(() => undefined));
		show(endedGame(), UNSAVED);

		getEl<HTMLButtonElement>("#endgame-same-daemons-btn").click();
		await waitUntilPasses(() =>
			expect(generateDualContentPacks).toHaveBeenCalled(),
		);
		expect(getEl<HTMLButtonElement>("#endgame-new-daemons-btn").disabled).toBe(
			true,
		);
		const provider = generateDualContentPacks.mock.calls[0]?.[3] as {
			signal?: AbortSignal;
		};

		await vi.advanceTimersByTimeAsync(BOOTSTRAP_LOADING_TIMEOUT_MS + 1);

		expect(document.querySelector("#endgame-choice-status")?.textContent).toBe(
			"could not spin up a new room: content-pack generation timed out",
		);
		expect(provider.signal?.aborted).toBe(true);
		for (const selector of [
			"#endgame-new-daemons-btn",
			"#endgame-same-daemons-btn",
			"#endgame-continue-btn",
		]) {
			expect(getEl<HTMLButtonElement>(selector).disabled).toBe(false);
		}
	});
});
