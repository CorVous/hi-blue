import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_KEY, LEGACY_KEY } from "../persistence/session-storage.js";
import { awaitIgnoringRejection } from "./fixtures/await-ignoring-rejection";
import { getMain, mountIndexPage } from "./fixtures/index-page";
import { installLocalStorageStub } from "./fixtures/local-storage";
import { STATIC_DUAL_PACKS } from "./fixtures/static-content-packs";
import { STATIC_PERSONAS } from "./fixtures/static-personas";

vi.mock("../../content/persona-generator", () => ({
	generatePersonas: async () => STATIC_PERSONAS,
}));

vi.mock("../../content/content-pack-generator", () => ({
	generateDualContentPacks: async () => STATIC_DUAL_PACKS,
}));

describe("renderStart — legacy-save-discarded banner (via reason param)", () => {
	beforeEach(() => {
		mountIndexPage();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.resetModules();
		document.body.innerHTML = "";
	});

	it("shows legacy-save-discarded banner when reason=legacy-save-discarded is passed", async () => {
		installLocalStorageStub();
		vi.spyOn(Math, "random").mockReturnValue(0.9);

		vi.resetModules();
		const { renderStart } = await import("../views/start.js");

		await awaitIgnoringRejection(
			renderStart(getMain(), { reason: "legacy-save-discarded" }),
		);

		const warningEl = document.querySelector<HTMLElement>(
			"#persistence-warning",
		);
		expect(warningEl?.hasAttribute("hidden")).toBe(false);
		expect(warningEl?.textContent).toContain(
			"Saved game data from an older format has been discarded",
		);
	});

	it("does NOT show legacy banner when reason param is absent", async () => {
		installLocalStorageStub();
		vi.spyOn(Math, "random").mockReturnValue(0.9);

		vi.resetModules();
		const { renderStart } = await import("../views/start.js");

		await awaitIgnoringRejection(renderStart(getMain()));

		const warningEl = document.querySelector<HTMLElement>(
			"#persistence-warning",
		);
		expect(warningEl?.hasAttribute("hidden")).toBe(true);
	});
});

describe("session-storage — legacy save detection and deletion", () => {
	it("deleteLegacySaveKey removes the legacy key", async () => {
		const LEGACY_GAME_STATE = JSON.stringify({ schemaVersion: 5 });
		const stub = installLocalStorageStub({ [LEGACY_KEY]: LEGACY_GAME_STATE });

		const { deleteLegacySaveKey, hasLegacySave } = await import(
			"../persistence/session-storage.js"
		);

		expect(hasLegacySave()).toBe(true);
		deleteLegacySaveKey();
		expect(stub._store[LEGACY_KEY]).toBeUndefined();
		expect(hasLegacySave()).toBe(false);

		vi.unstubAllGlobals();
	});

	it("mintAndActivateNewSession sets the active session pointer", async () => {
		const stub = installLocalStorageStub();

		const { mintAndActivateNewSession } = await import(
			"../persistence/session-storage.js"
		);

		mintAndActivateNewSession();
		expect(stub._store[ACTIVE_KEY]).toMatch(/^0x[0-9A-F]{4}$/);

		vi.unstubAllGlobals();
	});
});
