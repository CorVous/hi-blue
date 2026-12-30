import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFreshGame } from "../persistence/__tests__/make-fresh-game.js";
import { serializeSession } from "../persistence/session-codec.js";
import {
	ACTIVE_KEY,
	ARCHIVE_PREFIX,
	SESSIONS_PREFIX,
} from "../persistence/session-storage.js";
import { getEl, getMain, mountIndexPage } from "./fixtures/index-page";
import {
	installLocalStorageStub,
	type LocalStorageStub,
} from "./fixtures/local-storage";
import {
	storeArchivedSession,
	storeSessionFiles,
	withSealedSchemaVersion,
} from "./fixtures/session-files";
import { holdContentPacks } from "./fixtures/static-content-packs";
import { waitUntilPasses } from "./fixtures/wait-until-passes";

const generateDualContentPacks = vi.hoisted(() => vi.fn());

vi.mock("../../content/content-pack-generator", () => ({
	generateDualContentPacks,
}));

function sessionDirectory(id: string): string {
	return `${SESSIONS_PREFIX}${id}/`;
}

function seedOkSession(
	stub: LocalStorageStub,
	id: string,
	lastSavedAt = "2025-01-01T10:00:00.000Z",
): void {
	storeSessionFiles(
		stub,
		sessionDirectory(id),
		serializeSession(makeFreshGame(), lastSavedAt, "2025-01-01T00:00:00.000Z"),
	);
}

function seedBrokenSession(stub: LocalStorageStub, id: string): void {
	const now = "2025-01-01T08:00:00.000Z";
	storeSessionFiles(stub, sessionDirectory(id), {
		...serializeSession(makeFreshGame(), now, now),
		engine: null,
	});
}

function seedVersionMismatchSession(
	stub: LocalStorageStub,
	id: string,
	schemaVersion = 999,
): void {
	const now = "2025-01-01T06:00:00.000Z";
	const files = serializeSession(makeFreshGame(), now, now);
	storeSessionFiles(stub, sessionDirectory(id), {
		...files,
		engine: withSealedSchemaVersion(files.engine, schemaVersion),
	});
}

function rowOf(sessionId: string): HTMLElement {
	return getEl(`.session-row[data-session-id="${sessionId}"]`);
}

function opButtons(sessionId: string): HTMLButtonElement[] {
	return Array.from(
		rowOf(sessionId).querySelectorAll<HTMLButtonElement>(".ops button"),
	);
}

function opLabels(sessionId: string): (string | null)[] {
	return opButtons(sessionId).map((b) => b.textContent);
}

function clickOp(sessionId: string, label: string): void {
	const btn = opButtons(sessionId).find((b) => b.textContent === label);
	expect(btn, `${label} on ${sessionId}`).toBeTruthy();
	btn?.click();
}

async function renderSessionsView(
	opts?: Parameters<typeof import("../views/sessions.js").renderSessions>[1],
): Promise<void> {
	const { renderSessions } = await import("../views/sessions.js");
	renderSessions(getMain(), opts);
}

beforeEach(() => {
	mountIndexPage();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.resetModules();
	document.body.innerHTML = "";
});

describe("renderSessions — screen visibility", () => {
	beforeEach(() => {
		installLocalStorageStub();
	});

	it("shows #sessions-screen and hides #start-screen, #panels, #composer, #endgame, #cap-hit", async () => {
		await renderSessionsView();

		expect(
			document.querySelector<HTMLElement>("#sessions-screen")?.hidden,
		).toBe(false);
		expect(document.querySelector<HTMLElement>("#start-screen")?.hidden).toBe(
			true,
		);
		expect(document.querySelector<HTMLElement>("#panels")?.hidden).toBe(true);
		expect(document.querySelector<HTMLElement>("#composer")?.hidden).toBe(true);
		expect(document.querySelector<HTMLElement>("#endgame")?.hidden).toBe(true);
		expect(document.querySelector<HTMLElement>("#cap-hit")?.hidden).toBe(true);
	});
});

describe("renderSessions — banner", () => {
	beforeEach(() => {
		installLocalStorageStub();
	});

	it("?reason=broken shows the broken banner", async () => {
		await renderSessionsView({ reason: "broken" });
		const banner = document.querySelector<HTMLElement>("#sessions-banner");
		expect(banner?.hidden).toBe(false);
		expect(banner?.textContent).toContain("unreadable");
	});

	it("?reason=version-mismatch shows the version-mismatch banner", async () => {
		await renderSessionsView({ reason: "version-mismatch" });
		const banner = document.querySelector<HTMLElement>("#sessions-banner");
		expect(banner?.hidden).toBe(false);
		expect(banner?.textContent).toContain("It has been kept");
	});

	it("?reason=version-mismatch with map-hit schemaVersion renders archive link", async () => {
		const archiveMapModule = await import("../persistence/archive-map.js");
		archiveMapModule.SCHEMA_ARCHIVE_MAP[9] = "0.1.1";
		try {
			await renderSessionsView({
				reason: "version-mismatch",
				schemaVersion: 9,
			});
			const banner = document.querySelector<HTMLElement>("#sessions-banner");
			expect(banner?.hidden).toBe(false);
			expect(banner?.textContent).toContain(
				"Your saved Session is from an older version",
			);
			expect(banner?.textContent).toContain("v0.1.1");
			const link = banner?.querySelector("a");
			expect(link).not.toBeNull();
			expect(link?.getAttribute("href")).toBe("./v/0.1.1/");
		} finally {
			delete archiveMapModule.SCHEMA_ARCHIVE_MAP[9];
		}
	});

	it("no reason param => banner hidden", async () => {
		await renderSessionsView();
		const banner = document.querySelector<HTMLElement>("#sessions-banner");
		expect(banner?.hidden).toBe(true);
	});
});

describe("renderSessions — row rendering", () => {
	it("renders 4 rows: 2 ok + 1 broken + 1 version-mismatch", async () => {
		const stub = installLocalStorageStub();

		seedOkSession(stub, "0xAAAA", "2025-03-01T10:00:00.000Z");
		seedOkSession(stub, "0xBBBB", "2025-02-01T10:00:00.000Z");
		seedBrokenSession(stub, "0xCCCC");
		seedVersionMismatchSession(stub, "0xDDDD");

		await renderSessionsView();

		const rows = document.querySelectorAll(".session-row");
		expect(rows).toHaveLength(4);
	});

	it("ok rows show [ load ] [ dup ] [ rm ] buttons", async () => {
		const stub = installLocalStorageStub();
		seedOkSession(stub, "0xAAAA", "2025-03-01T10:00:00.000Z");
		stub._store[ACTIVE_KEY] = "0xAAAA";

		await renderSessionsView();

		const row = rowOf("0xAAAA");
		expect(row).toBeTruthy();
		const btnTexts = opLabels("0xAAAA");
		expect(btnTexts).toContain("[ load ]");
		expect(btnTexts).toContain("[ dup ]");
		expect(btnTexts).toContain("[ rm ]");
	});

	it("broken row shows [ corrupt ] tag and [ rm ] only", async () => {
		const stub = installLocalStorageStub();
		seedBrokenSession(stub, "0xCCCC");

		await renderSessionsView();

		const row = rowOf("0xCCCC");
		expect(row).toBeTruthy();
		expect(row?.querySelector(".tag-corrupt")).toBeTruthy();
		const btnTexts = opLabels("0xCCCC");
		expect(btnTexts).not.toContain("[ load ]");
		expect(btnTexts).not.toContain("[ dup ]");
		expect(btnTexts).toContain("[ rm ]");
	});

	it("version-mismatch row shows [ version mismatch ] tag and [ rm ] only", async () => {
		const stub = installLocalStorageStub();
		seedVersionMismatchSession(stub, "0xDDDD");

		await renderSessionsView();

		const row = rowOf("0xDDDD");
		expect(row).toBeTruthy();
		expect(row?.querySelector(".tag-version-mismatch")).toBeTruthy();
		const btnTexts = opLabels("0xDDDD");
		expect(btnTexts).not.toContain("[ load ]");
		expect(btnTexts).not.toContain("[ dup ]");
		expect(btnTexts).toContain("[ rm ]");
	});

	it("version-mismatch row with a mapped schema renders the archived-build note", async () => {
		const stub = installLocalStorageStub();
		seedVersionMismatchSession(stub, "0xDDDD", 11);

		await renderSessionsView();

		const row = rowOf("0xDDDD");
		expect(row).toBeTruthy();
		const note = row?.querySelector<HTMLElement>(".session-version-note");
		expect(note).toBeTruthy();
		expect(note?.textContent).toContain("v0.0.2-beta.2");
		const link = note?.querySelector("a");
		expect(link).not.toBeNull();
		expect(link?.getAttribute("href")).toBe("./v/0.0.2-beta.2/");
	});

	it("version-mismatch row with an unmapped schema renders no archived-build note", async () => {
		const stub = installLocalStorageStub();
		seedVersionMismatchSession(stub, "0xEEEE", 999);

		await renderSessionsView();

		const row = rowOf("0xEEEE");
		expect(row?.querySelector(".tag-version-mismatch")).toBeTruthy();
		expect(row?.querySelector(".session-version-note")).toBeNull();
	});

	it("broken row shows <corrupted> placeholder text", async () => {
		const stub = installLocalStorageStub();
		seedBrokenSession(stub, "0xCCCC");

		await renderSessionsView();

		const row = rowOf("0xCCCC");
		expect(row?.textContent).toContain("<corrupted>");
	});
});

describe("renderSessions — [ rm ] confirm/cancel", () => {
	it("[ rm ] click swaps to [ confirm rm ] + [ cancel ]", async () => {
		const stub = installLocalStorageStub();
		seedOkSession(stub, "0xAAAA");

		await renderSessionsView();

		clickOp("0xAAAA", "[ rm ]");

		const btnsAfter = opLabels("0xAAAA");
		expect(btnsAfter).toContain("[ confirm rm ]");
		expect(btnsAfter).toContain("[ cancel ]");
		expect(btnsAfter).not.toContain("[ rm ]");
	});

	it("[ cancel ] restores the original [ rm ] button", async () => {
		const stub = installLocalStorageStub();
		seedOkSession(stub, "0xAAAA");

		await renderSessionsView();

		clickOp("0xAAAA", "[ rm ]");

		clickOp("0xAAAA", "[ cancel ]");

		const btnsRestored = opLabels("0xAAAA");
		expect(btnsRestored).toContain("[ rm ]");
		expect(btnsRestored).not.toContain("[ confirm rm ]");
		expect(btnsRestored).not.toContain("[ cancel ]");
	});

	it("[ confirm rm ] removes the row and storage keys", async () => {
		const stub = installLocalStorageStub();
		seedOkSession(stub, "0xAAAA");

		await renderSessionsView();

		expect(document.querySelectorAll(".session-row")).toHaveLength(1);

		clickOp("0xAAAA", "[ rm ]");
		clickOp("0xAAAA", "[ confirm rm ]");

		expect(document.querySelectorAll(".session-row")).toHaveLength(0);

		const remaining = Object.keys(stub._store).filter((k) =>
			k.startsWith(`${SESSIONS_PREFIX}0xAAAA/`),
		);
		expect(remaining).toHaveLength(0);
	});
});

describe("renderSessions — [ + new session ] button", () => {
	it("mints a new session and transitions the view to start", async () => {
		const stub = installLocalStorageStub();

		await renderSessionsView();

		const newBtn = document.querySelector<HTMLButtonElement>("#sessions-new");
		expect(newBtn).toBeTruthy();
		newBtn?.click();

		const activeId = stub._store[ACTIVE_KEY];
		expect(activeId).toMatch(/^0x[0-9A-F]{4}$/);

		expect(getMain().dataset.view).toBe("start");
	});
});

describe("renderSessions — [ load ] button", () => {
	it("sets active pointer and transitions the view to game when loading a non-active session", async () => {
		const stub = installLocalStorageStub();

		seedOkSession(stub, "0xAAAA");
		seedOkSession(stub, "0xBBBB", "2025-02-01T10:00:00.000Z");
		stub._store[ACTIVE_KEY] = "0xAAAA";

		await renderSessionsView();

		clickOp("0xBBBB", "[ load ]");

		expect(stub._store[ACTIVE_KEY]).toBe("0xBBBB");
		expect(getMain().dataset.view).toBe("game");
	});
});

function seedArchivedSession(stub: LocalStorageStub, id: string): void {
	storeArchivedSession(stub, id, makeFreshGame());
}

describe("renderSessions — archived sessions section", () => {
	it("renders both 'active sessions' and 'archived sessions' headings with one of each", async () => {
		const stub = installLocalStorageStub();
		seedOkSession(stub, "0xAAAA");
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const headings = Array.from(
			document.querySelectorAll(".sessions-section-heading"),
		).map((h) => h.textContent);
		expect(headings).toContain("active sessions");
		expect(headings).toContain("archived sessions");

		const archivedRow = rowOf("0xARCH");
		expect(archivedRow).toBeTruthy();
	});

	it("archived version-mismatch row with a mapped schema renders the archived-build note", async () => {
		const stub = installLocalStorageStub();
		seedArchivedSession(stub, "0xVMAR");

		const engineKey = `${ARCHIVE_PREFIX}0xVMAR/engine.dat`;
		stub._store[engineKey] = withSealedSchemaVersion(
			stub._store[engineKey] ?? "",
			11,
		);

		await renderSessionsView();

		const row = rowOf("0xVMAR");
		expect(row).toBeTruthy();
		const note = row?.querySelector<HTMLElement>(".session-version-note");
		expect(note).toBeTruthy();
		expect(note?.textContent).toContain("v0.0.2-beta.2");
		const link = note?.querySelector("a");
		expect(link).not.toBeNull();
		expect(link?.getAttribute("href")).toBe("./v/0.0.2-beta.2/");
	});

	it("archived row textContent contains 'epoch 1' and 'last played'", async () => {
		const stub = installLocalStorageStub();
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const archivedRow = rowOf("0xARCH");
		expect(archivedRow?.textContent).toContain("epoch 1");
		expect(archivedRow?.textContent).toContain("last played");
	});

	it("archived row has NO [ load ] or [ dup ] button; has [ rm ] button", async () => {
		const stub = installLocalStorageStub();
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const buttons = opLabels("0xARCH");
		expect(buttons).not.toContain("[ load ]");
		expect(buttons).not.toContain("[ dup ]");
		expect(buttons).toContain("[ rm ]");
	});

	it("archived row contains '[ readonly ]' text", async () => {
		const stub = installLocalStorageStub();
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const archivedRow = rowOf("0xARCH");
		expect(archivedRow?.textContent).toContain("[ readonly ]");
	});

	it("active ok row meta-line says 'last played' (not 'saved')", async () => {
		const stub = installLocalStorageStub();
		seedOkSession(stub, "0xAAAA");

		await renderSessionsView();

		const activeRow = rowOf("0xAAAA");
		const metaLine = activeRow?.querySelector(".session-meta");
		expect(metaLine?.textContent).toContain("last played");
		expect(metaLine?.textContent).not.toContain(" saved ");
	});

	it("with zero active sessions and one archived: both headings render; archived row present", async () => {
		const stub = installLocalStorageStub();
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const headings = Array.from(
			document.querySelectorAll(".sessions-section-heading"),
		).map((h) => h.textContent);
		expect(headings).toContain("active sessions");
		expect(headings).toContain("archived sessions");

		const archivedRow = rowOf("0xARCH");
		expect(archivedRow).toBeTruthy();
	});
});

describe("renderSessions — archived Continue button", () => {
	it("button visible when openrouter_key present", async () => {
		const stub = installLocalStorageStub({ openrouter_key: "sk-or-test" });
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const archivedRow = rowOf("0xARCH");
		expect(archivedRow).toBeTruthy();
		const buttons = opLabels("0xARCH");
		expect(buttons).toContain("[ continue with new room ]");
	});

	it("button absent when openrouter_key absent", async () => {
		const stub = installLocalStorageStub();
		seedArchivedSession(stub, "0xARCH");

		await renderSessionsView();

		const archivedRow = rowOf("0xARCH");
		expect(archivedRow).toBeTruthy();
		const buttons = opLabels("0xARCH");
		expect(buttons).not.toContain("[ continue with new room ]");
	});
});

function archivedContinueButton(archiveId: string): HTMLButtonElement {
	return getEl(
		`.session-row[data-session-id="${archiveId}"] .session-continue-btn`,
	);
}

function archivedContinueStatus(archiveId: string): string {
	return (
		rowOf(archiveId).querySelector(".session-continue-status")?.textContent ??
		""
	);
}

function landOnSessionsWithBrokenActive(): LocalStorageStub {
	const stub = installLocalStorageStub({
		openrouter_key: "sk-or-test",
		[ACTIVE_KEY]: "0xBROK",
	});
	seedBrokenSession(stub, "0xBROK");
	seedArchivedSession(stub, "0xARCH");
	return stub;
}

describe("renderSessions — continue with new room from a forced sessions view", () => {
	beforeEach(() => {
		generateDualContentPacks.mockReset();
	});

	it("takes the player into the new room when a broken active session forced the picker open", async () => {
		const stub = landOnSessionsWithBrokenActive();
		const releasePacks = holdContentPacks(generateDualContentPacks);
		const { registerView, renderApp } = await import("../render-app.js");
		const { renderSessions } = await import("../views/sessions.js");
		registerView("sessions", renderSessions);
		renderApp(getMain());
		expect(getMain().dataset.view).toBe("sessions");

		archivedContinueButton("0xARCH").click();
		await waitUntilPasses(() =>
			expect(generateDualContentPacks).toHaveBeenCalled(),
		);
		releasePacks();

		await waitUntilPasses(() =>
			expect(stub._store[ACTIVE_KEY]).not.toBe("0xBROK"),
		);
		expect(stub._store[ACTIVE_KEY]).toMatch(/^0x/);
		expect(getMain().dataset.view).toBe("game");
	});

	it("keeps the reason banner when the pointer moved while the sessions screen stays up", async () => {
		const stub = landOnSessionsWithBrokenActive();
		seedOkSession(stub, "0xOKAY");
		const releasePacks = holdContentPacks(generateDualContentPacks);
		const { renderSessions } = await import("../views/sessions.js");
		const root = getMain();
		root.dataset.view = "sessions";
		renderSessions(root, { reason: "broken" });

		archivedContinueButton("0xARCH").click();
		await waitUntilPasses(() =>
			expect(generateDualContentPacks).toHaveBeenCalled(),
		);
		stub._store[ACTIVE_KEY] = "0xOKAY";
		releasePacks();

		await waitUntilPasses(() =>
			expect(archivedContinueStatus("0xARCH")).toContain("new room ready"),
		);
		expect(stub._store[ACTIVE_KEY]).toBe("0xOKAY");
		const banner = document.querySelector<HTMLElement>("#sessions-banner");
		expect(banner?.hidden).toBe(false);
		expect(banner?.textContent).toContain("unreadable");
	});

	it("gives up on a build that never finishes, says so on the row and re-enables the button", async () => {
		vi.useFakeTimers();
		const stub = landOnSessionsWithBrokenActive();
		generateDualContentPacks.mockReturnValue(new Promise(() => undefined));
		const { BOOTSTRAP_LOADING_TIMEOUT_MS } = await import(
			"../game/bootstrap.js"
		);
		const { renderSessions } = await import("../views/sessions.js");
		const root = getMain();
		root.dataset.view = "sessions";
		renderSessions(root, { reason: "broken" });

		archivedContinueButton("0xARCH").click();
		await waitUntilPasses(() =>
			expect(generateDualContentPacks).toHaveBeenCalled(),
		);
		expect(archivedContinueButton("0xARCH").disabled).toBe(true);
		const provider = generateDualContentPacks.mock.calls[0]?.[3] as {
			signal?: AbortSignal;
		};

		await vi.advanceTimersByTimeAsync(BOOTSTRAP_LOADING_TIMEOUT_MS + 1);

		expect(archivedContinueStatus("0xARCH")).toContain(
			"could not spin up a new room: content-pack generation timed out",
		);
		expect(archivedContinueButton("0xARCH").disabled).toBe(false);
		expect(provider.signal?.aborted).toBe(true);
		expect(stub._store[ACTIVE_KEY]).toBe("0xBROK");

		renderSessions(root, { reason: "broken" });
		expect(archivedContinueButton("0xARCH").disabled).toBe(false);
	});
});
