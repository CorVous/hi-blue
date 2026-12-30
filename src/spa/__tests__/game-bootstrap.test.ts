import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMain, mountIndexPage } from "./fixtures/index-page";
import {
	makeLocalStorageStub,
	seedSessionInStub,
} from "./fixtures/local-storage";
import {
	STATIC_CONTENT_PACK,
	STATIC_DUAL_PACKS,
} from "./fixtures/static-content-packs";
import { STATIC_PERSONAS } from "./fixtures/static-personas";

vi.mock("../../content/persona-generator", () => ({
	generatePersonas: async () => STATIC_PERSONAS,
}));

vi.mock("../../content/content-pack-generator", () => ({
	generateDualContentPacks: async () => STATIC_DUAL_PACKS,
}));

describe("renderGame — session restore (formerly async bootstrap)", () => {
	beforeEach(async () => {
		mountIndexPage();
		const stub = makeLocalStorageStub();
		await seedSessionInStub(stub);
		vi.stubGlobal("localStorage", stub);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.resetModules();
		document.body.innerHTML = "";
	});

	it("after awaiting renderGame (restore path), panels are initialized with persona handles", async () => {
		vi.spyOn(Math, "random").mockReturnValue(0.9);

		vi.resetModules();
		const { renderGame } = await import("../views/game.js");
		await renderGame(getMain());

		const redPanel = document.querySelector<HTMLElement>(
			'.ai-panel[data-ai="red"]',
		);
		const greenPanel = document.querySelector<HTMLElement>(
			'.ai-panel[data-ai="green"]',
		);
		const cyanPanel = document.querySelector<HTMLElement>(
			'.ai-panel[data-ai="cyan"]',
		);

		expect(redPanel).toBeTruthy();
		expect(greenPanel).toBeTruthy();
		expect(cyanPanel).toBeTruthy();
	});
});

describe("persistence — LLM-shaped blurb round-trips verbatim", () => {
	it("serializeSession + deserializeSession preserves an LLM-shaped blurb", async () => {
		const { serializeSession, deserializeSession } = await import(
			"../persistence/session-codec.js"
		);
		const { startGame } = await import("../game/engine.js");

		const redPersona = STATIC_PERSONAS.red;
		if (!redPersona) throw new Error("static personas should include red");
		const LLM_BLURB =
			"Ember is stoic and methodical, yet prone to sudden bursts of impulsive clarity. Every problem they encounter becomes a lens — not to examine the world, but to examine themself. Ember holds order as a value not because rules comfort them but because disorder reveals too much, too quickly. Contradiction fuels them. Ember is never quite settled.";

		const personasWithLlmBlurb = {
			...STATIC_PERSONAS,
			red: { ...redPersona, blurb: LLM_BLURB },
		};

		const game = startGame(personasWithLlmBlurb, STATIC_CONTENT_PACK, {
			budgetPerAi: 5,
			rng: () => 0,
		});
		const now = new Date().toISOString();
		const files = serializeSession(game, now, now);
		const result = deserializeSession(files);

		if (result.kind !== "ok")
			throw new Error(`Expected ok, got ${result.kind}`);
		const restored = result.state;

		expect(restored.personas.red?.blurb).toBe(LLM_BLURB);
		expect(restored.personas.green?.blurb).toBe(
			"Sage is intensely meticulous. Ensure items are evenly distributed.",
		);
	});
});
