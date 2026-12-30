import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEl, getMain, mountIndexPage } from "./fixtures/index-page";

import {
	makeLocalStorageStub,
	seedSessionInStub,
} from "./fixtures/local-storage";
import {
	STATIC_CONTENT_PACK,
	STATIC_DUAL_PACKS,
} from "./fixtures/static-content-packs";
import { STATIC_PERSONAS } from "./fixtures/static-personas";
import { waitUntilPasses } from "./fixtures/wait-until-passes";

async function buildEngineState() {
	const { startGame } = await import("../game/engine.js");
	return startGame(STATIC_PERSONAS, STATIC_CONTENT_PACK, {
		budgetPerAi: 5,
		rng: () => 0,
	});
}

vi.mock("../../content/persona-generator", () => ({
	generatePersonas: async () => STATIC_PERSONAS,
}));

vi.mock("../../content/content-pack-generator", () => ({
	generateDualContentPacks: async () => STATIC_DUAL_PACKS,
}));

const AI_BUDGET = { remaining: 4, total: 5 };

const FAKE_GAME_STATE = {
	isComplete: true,
	outcome: "win" as const,
	personas: STATIC_PERSONAS,
	contentPack: STATIC_CONTENT_PACK,
	setting: "",
	weather: "",
	timeOfDay: "",
	round: 1,
	budgets: { red: AI_BUDGET, green: AI_BUDGET, cyan: AI_BUDGET },
	conversationLogs: { red: [], green: [], cyan: [] },
	exhausted: new Set<string>(),
	world: { entities: [] },
	personaSpatial: {},
	complicationSchedule: { countdown: 0, settingShiftFired: false },
	activeComplications: [],
	objectives: [],
};

const IN_PROGRESS_GAME_STATE = {
	...FAKE_GAME_STATE,
	isComplete: false,
	outcome: undefined,
	round: 0,
};

const GAME_ENDED_RESULT = {
	result: {
		round: 1,
		actions: [],
		gameEnded: true,
	},
	nextState: FAKE_GAME_STATE,
};

vi.mock("../game/game-session.js", () => {
	class MockGameSession {
		submitMessage = vi
			.fn()
			.mockImplementation(() => Promise.resolve(GAME_ENDED_RESULT));
		getState = vi.fn().mockImplementation(() => IN_PROGRESS_GAME_STATE);
		static restore = vi.fn().mockImplementation(() => ({
			submitMessage: vi
				.fn()
				.mockImplementation(() => Promise.resolve(GAME_ENDED_RESULT)),
			getState: vi.fn().mockImplementation(() => IN_PROGRESS_GAME_STATE),
		}));
	}
	return { GameSession: MockGameSession };
});

describe("renderGame — game_ended disables #send permanently (regression #89)", () => {
	beforeEach(async () => {
		mountIndexPage();
		const stub = makeLocalStorageStub();
		await seedSessionInStub(stub, { buildState: buildEngineState });
		vi.stubGlobal("localStorage", stub);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.resetModules();
		document.body.innerHTML = "";
	});

	it("#send stays disabled after game_ended fires (finally block must not re-enable it)", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.9);

		vi.resetModules();
		const { renderGame } = await import("../views/game.js");
		await renderGame(getMain());

		const form = getEl<HTMLFormElement>("#composer");
		const promptInput = getEl<HTMLInputElement>("#prompt");
		promptInput.value = "*Sage finish the game";
		promptInput.dispatchEvent(new Event("input"));
		form.dispatchEvent(
			new Event("submit", { bubbles: true, cancelable: true }),
		);

		await waitUntilPasses(() => {
			expect(getEl<HTMLButtonElement>("#send").disabled).toBe(true);
		});

		const sendBtn = getEl<HTMLButtonElement>("#send");
		expect(sendBtn.disabled).toBe(true);

		const promptEl = getEl<HTMLInputElement>("#prompt");
		expect(promptEl.disabled).toBe(true);
	});
});
