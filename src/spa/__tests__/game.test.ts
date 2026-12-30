import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GAME_SAVE_VERSION } from "../../save-serializer";
import { BOOTSTRAP_LOADING_TIMEOUT_MS } from "../game/bootstrap.js";
import type { RoundResult } from "../game/types.js";
import { obfuscate } from "../persistence/sealed-blob-codec.js";
import { ACTIVE_KEY, SESSIONS_PREFIX } from "../persistence/session-storage.js";

import {
	getEl,
	getMain,
	mountIndexPage,
	setSearch,
} from "./fixtures/index-page";
import {
	buildStaticSessionState,
	installLocalStorageStub,
	type LocalStorageStub,
	makeLocalStorageStub,
	type SeedSessionOptions,
	seedSessionInStub,
} from "./fixtures/local-storage";
import {
	assetSplit,
	hangingSplit,
	mockBootstrap,
} from "./fixtures/mock-bootstrap";
import {
	contentEvent,
	okStreamResponse,
	SSE_DONE,
	sseEvent,
	toolCallsEvent,
} from "./fixtures/sse";
import {
	STATIC_DUAL_PACKS,
	STATIC_GENERATED_PACKS,
	STATIC_OBJECTIVE_TYPES,
} from "./fixtures/static-content-packs";
import { STATIC_PERSONAS } from "./fixtures/static-personas";
import { waitUntilPasses } from "./fixtures/wait-until-passes";

vi.mock("../../content/persona-generator", () => ({
	generatePersonas: async () => STATIC_PERSONAS,
}));

vi.mock("../../content/content-pack-generator", () => ({
	generateDualContentPacks: async () => STATIC_DUAL_PACKS,
}));

const IDENTITY_SHUFFLE_RANDOM = 0.9;

async function waitForRoundToSettle(): Promise<void> {
	await waitUntilPasses(() =>
		expect(getEl("#stage").hasAttribute("data-round-in-flight")).toBe(false),
	);
}

type DaemonId = "red" | "green" | "cyan";

function transcriptOf(aiId: DaemonId): HTMLElement {
	return getEl(`[data-transcript="${aiId}"]`);
}

function panelOf(aiId: DaemonId): HTMLElement {
	return getEl(`.ai-panel[data-ai="${aiId}"]`);
}

function budgetOf(aiId: DaemonId): HTMLElement {
	return getEl(`.ai-panel[data-ai="${aiId}"] .panel-budget`);
}

function typePrompt(text: string): void {
	const promptInput = getEl<HTMLInputElement>("#prompt");
	promptInput.value = text;
	promptInput.dispatchEvent(new Event("input"));
}

function submitComposer(): void {
	getEl("#composer").dispatchEvent(
		new Event("submit", { bubbles: true, cancelable: true }),
	);
}

function submitPrompt(text: string): void {
	typePrompt(text);
	submitComposer();
}

async function submitUntilEndgame(text: string): Promise<void> {
	submitPrompt(text);
	await waitUntilPasses(() =>
		expect(getEl("#endgame").hasAttribute("hidden")).toBe(false),
	);
}

function savedEngineKey(stub: LocalStorageStub): string | undefined {
	return Object.keys(stub._store).find((k) => k.endsWith("/engine.dat"));
}

function savedDaemonText(stub: LocalStorageStub): string {
	return Object.keys(stub._store)
		.filter((k) => k.endsWith(".txt"))
		.map((k) => stub._store[k] ?? "")
		.join("");
}

async function renderGameView(): Promise<void> {
	const { renderGame } = await import("../views/game.js");
	await renderGame(getMain());
}

const USAGE_EVENT = sseEvent({
	choices: [],
	usage: { cost: 0.01, total_tokens: 100 },
});

function passResponse(): Response {
	return okStreamResponse([contentEvent(""), USAGE_EVENT, SSE_DONE]);
}

function messageResponse(content: string, to = "blue"): Response {
	return okStreamResponse([
		toolCallsEvent([
			{
				index: 0,
				id: "call_msg",
				function: { name: "message", arguments: "" },
			},
		]),
		toolCallsEvent(
			[
				{
					index: 0,
					function: { arguments: JSON.stringify({ to, content }) },
				},
			],
			"tool_calls",
		),
		USAGE_EVENT,
		SSE_DONE,
	]);
}

function makeScriptedFetchMock(responses: Response[]) {
	const fetchMock = vi.fn();
	for (const response of responses) fetchMock.mockResolvedValueOnce(response);
	return fetchMock;
}

function makeThreeAiPassFetchMock() {
	return makeScriptedFetchMock([
		passResponse(),
		passResponse(),
		passResponse(),
	]);
}

function makeMessageToolCallFetchMock() {
	return makeScriptedFetchMock([
		messageResponse("RED_RESPONSE_UNIQUE_TAG"),
		messageResponse("GREEN_RESPONSE_UNIQUE_TAG"),
		messageResponse("CYAN_RESPONSE_UNIQUE_TAG"),
	]);
}

function stubRound<T>(fetchMock: T): T {
	vi.stubGlobal("fetch", fetchMock);
	vi.spyOn(Math, "random").mockReturnValue(IDENTITY_SHUFFLE_RANDOM);
	return fetchMock;
}

async function patchRoundResults(
	patchFor: (roundIndex: number) => Partial<RoundResult>,
): Promise<void> {
	const { GameSession } = await import("../game/game-session.js");
	const originalSubmit = GameSession.prototype.submitMessage;
	let roundIndex = 0;
	vi.spyOn(GameSession.prototype, "submitMessage").mockImplementation(
		async function (this: InstanceType<typeof GameSession>, ...args) {
			const real = await originalSubmit.apply(this, args);
			return {
				...real,
				result: { ...real.result, ...patchFor(roundIndex++) },
			};
		},
	);
}

function lockOutEveryRound(aiId: DaemonId, message: string): Promise<void> {
	return patchRoundResults(() => ({ chatLockoutTriggered: { aiId, message } }));
}

async function reloadPage(): Promise<void> {
	mountIndexPage();
	vi.resetModules();
	await renderGameView();
}

async function startLoadingFlow() {
	const storage = await import("../persistence/session-storage.js");
	storage.mintAndActivateNewSession();
	const pendingBootstrap = await import("../game/pending-bootstrap.js");
	const bootstrap = pendingBootstrap.startBootstrap();
	const game = await import("../views/game.js");
	const flowPromise = game.renderGame(getMain());
	return { storage, pendingBootstrap, bootstrap, flowPromise };
}

async function installSeededLocalStorage(
	options: SeedSessionOptions = { objectiveTypes: STATIC_OBJECTIVE_TYPES },
): Promise<LocalStorageStub> {
	const stub = makeLocalStorageStub();
	await seedSessionInStub(stub, options);
	vi.stubGlobal("localStorage", stub);
	return stub;
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.resetModules();
	document.body.innerHTML = "";
});

describe("renderGame (game route — three-AI)", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("after one submit, all three transcript panels have content", async () => {
		stubRound(makeMessageToolCallFetchMock());

		await renderGameView();

		submitPrompt("*Sage hello world");

		const redTranscript = transcriptOf("red");
		const greenTranscript = transcriptOf("green");
		const cyanTranscript = transcriptOf("cyan");

		await waitUntilPasses(() => {
			expect(redTranscript.textContent?.trim()).toBeTruthy();
			expect(greenTranscript.textContent?.trim()).toBeTruthy();
			expect(cyanTranscript.textContent?.trim()).toBeTruthy();
		});
	});

	it("each panel only contains its own AI's completion text", async () => {
		stubRound(makeMessageToolCallFetchMock());

		await renderGameView();

		submitPrompt("*Sage hi");
		const redTranscript = transcriptOf("red");
		const greenTranscript = transcriptOf("green");
		const cyanTranscript = transcriptOf("cyan");

		await waitUntilPasses(() => {
			expect(redTranscript.textContent).toContain("RED_RESPONSE_UNIQUE_TAG");
			expect(greenTranscript.textContent).toContain(
				"GREEN_RESPONSE_UNIQUE_TAG",
			);
			expect(cyanTranscript.textContent).toContain("CYAN_RESPONSE_UNIQUE_TAG");
		});

		expect(redTranscript.textContent).not.toContain(
			"GREEN_RESPONSE_UNIQUE_TAG",
		);
		expect(redTranscript.textContent).not.toContain("CYAN_RESPONSE_UNIQUE_TAG");
	});

	it("budgets decrement after a round (5 -> 4 for all AIs)", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		const redBudget = budgetOf("red");
		const greenBudget = budgetOf("green");
		const cyanBudget = budgetOf("cyan");
		expect(redBudget?.textContent).toContain("5");

		submitPrompt("*Sage test");
		await waitUntilPasses(() => expect(redBudget?.textContent).toContain("4"));
		expect(greenBudget?.textContent).toContain("4");
		expect(cyanBudget?.textContent).toContain("4");
	});

	it("fetch is called exactly three times per round (once per AI)", async () => {
		const mockFetch = stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		submitPrompt("*Sage test");
		await waitUntilPasses(() => expect(mockFetch).toHaveBeenCalledTimes(3));
	});

	it("shows per-daemon braille spinners during the round, stripped after responses arrive", async () => {
		stubRound(makeMessageToolCallFetchMock());

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		submitPrompt("*Sage hello");

		const redPanel = panelOf("red");
		const greenPanel = panelOf("green");
		const cyanPanel = panelOf("cyan");
		expect(redPanel.querySelector(".panel-name .panel-spinner")).not.toBeNull();
		expect(
			greenPanel.querySelector(".panel-name .panel-spinner"),
		).not.toBeNull();
		expect(
			cyanPanel.querySelector(".panel-name .panel-spinner"),
		).not.toBeNull();

		expect(promptInput.value).toBe("*Sage ");
		const greenTranscript = transcriptOf("green");
		expect(greenTranscript.textContent).toContain("> hello");
		expect(greenTranscript.textContent).not.toContain("> *Sage hello");

		await waitUntilPasses(() =>
			expect(redPanel.querySelector(".panel-spinner")).toBeNull(),
		);
		expect(greenPanel.querySelector(".panel-spinner")).toBeNull();
		expect(cyanPanel.querySelector(".panel-spinner")).toBeNull();
		expect(greenTranscript.textContent).toContain("GREEN_RESPONSE_UNIQUE_TAG");
	});

	it("daemon→daemon peer-to-peer message is silent in all panels (AC #2)", async () => {
		stubRound(
			vi
				.fn()
				.mockResolvedValueOnce(messageResponse("PEER_PEER_TAG", "green"))
				.mockResolvedValueOnce(messageResponse("GREEN_RESPONSE_UNIQUE_TAG"))
				.mockResolvedValueOnce(messageResponse("CYAN_RESPONSE_UNIQUE_TAG")),
		);

		await renderGameView();

		submitPrompt("*Sage hello");
		const redTranscript = transcriptOf("red");
		const greenTranscript = transcriptOf("green");
		const cyanTranscript = transcriptOf("cyan");

		await waitUntilPasses(() =>
			expect(greenTranscript.textContent).toContain(
				"GREEN_RESPONSE_UNIQUE_TAG",
			),
		);
		expect(redTranscript.textContent).not.toContain("PEER_PEER_TAG");
		expect(greenTranscript.textContent).not.toContain("PEER_PEER_TAG");
		expect(cyanTranscript.textContent).not.toContain("PEER_PEER_TAG");

		expect(greenTranscript.textContent).toContain("GREEN_RESPONSE_UNIQUE_TAG");
		expect(cyanTranscript.textContent).toContain("CYAN_RESPONSE_UNIQUE_TAG");
	});

	it("player outgoing message renders without blue: prefix (AC #3)", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		submitPrompt("*Sage hello");
		const greenTranscript = transcriptOf("green");

		await waitUntilPasses(() => {
			const occurrences =
				(greenTranscript.textContent ?? "").split("> hello").length - 1;
			expect(occurrences).toBe(1);
		});
		expect(greenTranscript.textContent).not.toContain("blue:");
		expect(greenTranscript.textContent).not.toContain("blue: hello");
	});

	it("after a winImmediately win, endgame screen shown and chat hidden; download button has parseable GameSave", async () => {
		stubRound(vi.fn().mockResolvedValue(passResponse()));

		setSearch("winImmediately=1");
		await renderGameView();

		submitPrompt("*Sage one");
		const panelsEl = document.querySelector<HTMLElement>("#panels");
		await waitUntilPasses(() => expect(panelsEl?.hidden).toBe(true));

		const composerEl = document.querySelector<HTMLElement>("#composer");
		expect(composerEl?.hidden).toBe(true);

		const endgameEl = getEl("#endgame");
		expect(endgameEl.hasAttribute("hidden")).toBe(false);

		const downloadBtn = getEl<HTMLButtonElement>("#download-ais-btn");
		const saveJson = downloadBtn.dataset.savePayload;
		expect(saveJson).toBeTruthy();
		const save = JSON.parse(saveJson as string);
		expect(save.version).toBe(GAME_SAVE_VERSION);
		expect(save.ais).toHaveLength(3);
	});

	it("clicking download button triggers blob download, disables button, shows 'Saved.'", async () => {
		stubRound(vi.fn().mockResolvedValue(passResponse()));

		const createObjectURLSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:http://localhost/test");
		const revokeObjectURLSpy = vi
			.spyOn(URL, "revokeObjectURL")
			.mockReturnValue(undefined);

		setSearch("winImmediately=1");
		await renderGameView();

		await submitUntilEndgame("*Sage one");

		const downloadBtn = getEl<HTMLButtonElement>("#download-ais-btn");
		const downloadStatus = getEl("#download-status");
		downloadBtn.click();

		expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
		expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
		expect(downloadBtn.disabled).toBe(true);
		expect(downloadStatus.textContent).toBe("Saved.");
	});

	it("clicking submit-diagnostics with empty summary shows validation message and does NOT POST", async () => {
		const mockFetch = stubRound(vi.fn().mockResolvedValue(passResponse()));

		setSearch("winImmediately=1");
		await renderGameView();

		await submitUntilEndgame("*Sage one");

		const callCountBeforeDiagnostics = mockFetch.mock.calls.length;

		const submitDiagnosticsBtn = getEl<HTMLButtonElement>(
			"#submit-diagnostics-btn",
		);
		const diagnosticsStatus = getEl("#diagnostics-status");

		submitDiagnosticsBtn.click();
		expect(diagnosticsStatus.textContent).toContain(
			"Please enter a one-word summary first.",
		);
		expect(mockFetch.mock.calls.length).toBe(callCountBeforeDiagnostics);
	});

	it("clicking submit-diagnostics with a summary POSTs to /diagnostics with mode: no-cors", async () => {
		const mockFetch = stubRound(vi.fn().mockResolvedValue(passResponse()));

		setSearch("winImmediately=1");
		await renderGameView();

		await submitUntilEndgame("*Sage one");

		const callCountBeforeDiagnostics = mockFetch.mock.calls.length;

		const submitDiagnosticsBtn = getEl<HTMLButtonElement>(
			"#submit-diagnostics-btn",
		);
		const diagnosticsStatusEl = getEl("#diagnostics-status");
		const diagnosticsSummaryInput = getEl<HTMLInputElement>(
			"#diagnostics-summary",
		);

		diagnosticsSummaryInput.value = "curious";
		submitDiagnosticsBtn.click();

		await waitUntilPasses(() =>
			expect(mockFetch.mock.calls.length).toBe(callCountBeforeDiagnostics + 1),
		);
		const [diagnosticsUrl, diagnosticsOptions] = mockFetch.mock.calls[
			callCountBeforeDiagnostics
		] as [string, RequestInit];
		expect(diagnosticsUrl).toBe("http://localhost:8787/diagnostics");
		expect(diagnosticsOptions.method).toBe("POST");
		expect(diagnosticsOptions.mode).toBe("no-cors");
		const body = JSON.parse(diagnosticsOptions.body as string) as {
			summary: string;
			downloaded: boolean;
		};
		expect(body.summary).toBe("curious");

		expect(diagnosticsStatusEl.textContent).toBe("Diagnostics submitted.");
	});
});

describe("renderGame — localStorage persistence", () => {
	beforeEach(() => {
		mountIndexPage();
	});

	it("state is saved to localStorage after a successful round", async () => {
		const stub = await installSeededLocalStorage();
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		submitPrompt("*Sage test");
		const engineKey = await waitUntilPasses(() => {
			const key = savedEngineKey(stub);
			expect(key).toBeDefined();
			return key;
		});
		if (!engineKey) throw new Error("engineKey should be defined");
		expect(stub._store[engineKey]).toMatch(/^[A-Za-z0-9+/=]+$/);
	});

	it("state is restored from localStorage on renderGame when saved state exists", async () => {
		const stub = await installSeededLocalStorage();
		stubRound(makeMessageToolCallFetchMock());

		await renderGameView();

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => {
			expect(stub.setItem).toHaveBeenCalled();
			const key = savedEngineKey(stub);
			expect(key).toBeDefined();
		});

		await waitUntilPasses(() => {
			expect(savedDaemonText(stub)).toContain("RED_RESPONSE_UNIQUE_TAG");
		});

		await reloadPage();

		const redBudget = budgetOf("red");
		expect(redBudget?.textContent).toBe("49.000¢");

		const redTranscript = transcriptOf("red");
		const greenTranscript = transcriptOf("green");
		const cyanTranscript = transcriptOf("cyan");
		expect(redTranscript?.textContent).toContain("RED_RESPONSE_UNIQUE_TAG");
		expect(greenTranscript?.textContent).toContain("GREEN_RESPONSE_UNIQUE_TAG");
		expect(cyanTranscript?.textContent).toContain("CYAN_RESPONSE_UNIQUE_TAG");
	});

	it("quota-exceeded localStorage write surfaces the warning banner without breaking the round", async () => {
		const stub = await installSeededLocalStorage();
		stub.setItem.mockImplementation((key: string, value: string) => {
			if (key.endsWith("/engine.dat")) {
				throw new DOMException("quota", "QuotaExceededError");
			}
			stub._store[key] = value;
		});
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		submitPrompt("*Sage test");
		const sendBtn = getEl<HTMLButtonElement>("#send");
		await waitUntilPasses(() => {
			typePrompt("*Sage hi");
			expect(sendBtn.disabled).toBe(false);
		});

		const warningEl = document.querySelector<HTMLElement>(
			"#persistence-warning",
		);
		expect(warningEl?.hasAttribute("hidden")).toBe(false);
		expect(warningEl?.textContent).toBeTruthy();
	});

	it("localStorage disabled shows warning banner (gameplay not possible without storage)", async () => {
		const deny = vi.fn(() => {
			throw new DOMException("denied", "SecurityError");
		});
		vi.stubGlobal("localStorage", {
			getItem: deny,
			setItem: deny,
			removeItem: deny,
			clear: deny,
			length: 0,
			key: vi.fn(() => null),
		});
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		const warningEl = document.querySelector<HTMLElement>(
			"#persistence-warning",
		);
		expect(warningEl?.hasAttribute("hidden")).toBe(false);
		expect(warningEl?.textContent).toBeTruthy();
	});

	it("chat message content is preserved across a fresh renderGame via chatHistories", async () => {
		const stub = await installSeededLocalStorage();
		stubRound(makeMessageToolCallFetchMock());

		await renderGameView();

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => {
			expect(savedDaemonText(stub)).toContain("RED_RESPONSE_UNIQUE_TAG");
		});

		const engineKey = savedEngineKey(stub);
		expect(engineKey).toBeDefined();

		await reloadPage();

		const redTextRestored = transcriptOf("red").textContent;
		expect(redTextRestored).toContain("RED_RESPONSE_UNIQUE_TAG");
	});

	it("transcripts swap to the new session when the active pointer moves mid-SPA (no page refresh, #203 [ load ] regression)", async () => {
		await installSeededLocalStorage();
		stubRound(makeMessageToolCallFetchMock());

		await renderGameView();

		submitPrompt("*Sage hello");
		await waitUntilPasses(() =>
			expect(transcriptOf("red").textContent).toContain(
				"RED_RESPONSE_UNIQUE_TAG",
			),
		);

		const { setActiveSessionId, saveActiveSession } = await import(
			"../persistence/session-storage.js"
		);
		setActiveSessionId("0xB000");
		saveActiveSession(await buildStaticSessionState());

		await renderGameView();

		expect(transcriptOf("red").textContent).not.toContain(
			"RED_RESPONSE_UNIQUE_TAG",
		);
		expect(transcriptOf("green").textContent).not.toContain(
			"GREEN_RESPONSE_UNIQUE_TAG",
		);
		expect(transcriptOf("cyan").textContent).not.toContain(
			"CYAN_RESPONSE_UNIQUE_TAG",
		);
	});
});

describe("renderGame — a round still in flight when the player loads another session", () => {
	beforeEach(() => {
		mountIndexPage();
	});

	function makeHeldMessageToolCallFetchMock() {
		let releaseRound: () => void = () => undefined;
		const roundReleased = new Promise<void>((resolve) => {
			releaseRound = resolve;
		});
		const replies = makeMessageToolCallFetchMock();
		const fetchMock = vi.fn(async (...args: unknown[]) => {
			await roundReleased;
			return replies(...args);
		});
		return { fetchMock, releaseRound };
	}

	async function startHeldRoundThenLoadSessionB() {
		await installSeededLocalStorage();
		const { fetchMock, releaseRound } = makeHeldMessageToolCallFetchMock();
		stubRound(fetchMock);

		const storage = await import("../persistence/session-storage.js");
		const sessionAId = storage.getActiveSessionId();
		await renderGameView();
		getMain().dataset.view = "game";

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => expect(fetchMock).toHaveBeenCalled());

		storage.setActiveSessionId("0xB000");
		storage.saveActiveSession(await buildStaticSessionState());
		await renderGameView();
		return { storage, sessionAId, releaseRound };
	}

	it("saves the round under its own session and paints nothing into the loaded one", async () => {
		const { storage, sessionAId, releaseRound } =
			await startHeldRoundThenLoadSessionB();

		releaseRound();
		await waitForRoundToSettle();

		for (const aiId of ["red", "green", "cyan"] as const) {
			expect(transcriptOf(aiId).textContent).not.toMatch(
				/RESPONSE_UNIQUE_TAG|hello/,
			);
		}
		expect(storage.getActiveSessionId()).toBe("0xB000");
		const sessionB = storage.loadSession("0xB000");
		expect(sessionB.kind === "ok" && sessionB.state.round).toBe(0);
		const sessionA = storage.loadSession(sessionAId ?? "");
		expect(sessionA.kind === "ok" && sessionA.state.round).toBe(1);
		expect(getEl("#round-error").hasAttribute("hidden")).toBe(true);
	});

	it("drops the round when its session was removed meanwhile", async () => {
		const { storage, sessionAId, releaseRound } =
			await startHeldRoundThenLoadSessionB();
		storage.rmSession(sessionAId ?? "");

		releaseRound();
		await waitForRoundToSettle();

		expect(storage.listSessions()).toEqual(["0xB000"]);
		const sessionB = storage.loadSession("0xB000");
		expect(sessionB.kind === "ok" && sessionB.state.round).toBe(0);
	});
});

describe("renderGame — chat_lockout event", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("chat_lockout silently locks the panel without appending a transcript message", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("red", "Ember is unresponsive…");

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		submitPrompt("*Sage hello");

		const redTranscript = transcriptOf("red");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		await waitUntilPasses(() => expect(promptInput.value).toBe("*Sage "));
		await waitForRoundToSettle();

		const redPanel = panelOf("red");
		await waitUntilPasses(() => {
			expect(redPanel?.classList.contains("panel--locked")).toBe(true);
		});

		expect(redTranscript.textContent).not.toContain("[Ember is unresponsive…]");

		typePrompt("*Ember hi");
		expect(sendBtn.disabled).toBe(true);
	});
});

describe("renderGame — mention-based addressing", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("empty input on initial load leaves Send disabled", async () => {
		await renderGameView();

		const sendBtn = getEl<HTMLButtonElement>("#send");
		expect(sendBtn.disabled).toBe(true);
	});

	it("typing 'hi' (no mention) leaves Send disabled", async () => {
		await renderGameView();

		const sendBtn = getEl<HTMLButtonElement>("#send");
		typePrompt("hi");
		expect(sendBtn.disabled).toBe(true);
	});

	it("typing '*Sage hi' enables Send", async () => {
		await renderGameView();

		const sendBtn = getEl<HTMLButtonElement>("#send");
		typePrompt("*Sage hi");
		expect(sendBtn.disabled).toBe(false);
	});

	it("submit with '*Sage hi' routes '> hi' message (mention stripped) to green panel", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		submitPrompt("*Sage hi");
		const greenTranscript = transcriptOf("green");
		const redTranscript = transcriptOf("red");
		const cyanTranscript = transcriptOf("cyan");

		await waitUntilPasses(() =>
			expect(greenTranscript.textContent).toContain("> hi"),
		);
		expect(greenTranscript.textContent).not.toContain("> *Sage hi");
		expect(redTranscript.textContent).not.toContain("> *Sage");
		expect(cyanTranscript.textContent).not.toContain("> *Sage");
	});

	it("*Sage while green locked leaves Send disabled", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("green", "Sage is unresponsive…");

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");

		await waitUntilPasses(() => expect(promptInput.value).toBe("*Sage "));
		await waitForRoundToSettle();

		typePrompt("*Sage hi");
		expect(sendBtn.disabled).toBe(true);
	});
});

describe("renderGame — panel-click addressee", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("empty input + click red panel → '*Ember ', Send stays disabled (no body)", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");
		const redPanel = panelOf("red");

		expect(promptInput.value).toBe("");
		redPanel.click();

		expect(promptInput.value).toBe("*Ember ");
		expect(sendBtn.disabled).toBe(true);
	});

	it("'*Sage hi' in input + click red panel → '*Ember hi'", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const redPanel = panelOf("red");

		typePrompt("*Sage hi");
		redPanel.click();

		expect(promptInput.value).toBe("*Ember hi");
	});

	it("multi-mention '*Sage tell *Frost go' + click red → only first mention replaced", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const redPanel = panelOf("red");

		typePrompt("*Sage tell *Frost go");
		redPanel.click();

		expect(promptInput.value).toBe("*Ember tell *Frost go");
	});

	it("cursor is preserved after mention mutation (after the mention)", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const redPanel = panelOf("red");

		promptInput.value = "*Sage hi";
		promptInput.setSelectionRange(8, 8);
		redPanel.click();

		expect(promptInput.selectionStart).toBe(9);
	});

	it("clicking a locked panel is a no-op (input unchanged)", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("red", "Ember is unresponsive…");

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => {
			const panel = panelOf("red");
			expect(panel?.classList.contains("panel--locked")).toBe(true);
		});

		promptInput.value = "";
		const redPanel = panelOf("red");
		redPanel.click();

		expect(promptInput.value).toBe("");
	});

	it("'*Nonpersona hi' + click cyan → prepends '*Frost '", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const cyanPanel = panelOf("cyan");

		typePrompt("*nonpersona hi");
		cyanPanel.click();

		expect(promptInput.value).toBe("*Frost *nonpersona hi");
	});
});

describe("renderGame — addressee persistence after send", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("first-load: input empty and Send disabled (#107 preserved)", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		expect(promptInput.value).toBe("");
		expect(sendBtn.disabled).toBe(true);
	});

	it("after a successful send: input contains '*Sage ' and Send is disabled", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => expect(promptInput.value).toBe("*Sage "));
		await waitForRoundToSettle();
		expect(promptInput.selectionStart).toBe(6);
		expect(promptInput.selectionEnd).toBe(6);
		expect(sendBtn.disabled).toBe(true);
	});

	it("re-entering the game route mid-round keeps Send disabled and ignores a second submit", async () => {
		let releaseFirstCall: () => void = () => undefined;
		const firstCallHeld = new Promise<void>((resolve) => {
			releaseFirstCall = resolve;
		});
		const mockFetch = stubRound(
			vi.fn(async () => {
				if (mockFetch.mock.calls.length === 1) await firstCallHeld;
				return passResponse();
			}),
		);

		vi.resetModules();
		const { renderGame } = await import("../views/game.js");
		const root = getMain();
		await renderGame(root);

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => expect(mockFetch).toHaveBeenCalledTimes(1));

		await renderGame(root);
		typePrompt("*Sage again");
		expect(sendBtn.disabled).toBe(true);

		submitComposer();
		expect(promptInput.value).toBe("*Sage again");

		releaseFirstCall();
		await waitForRoundToSettle();
		expect(mockFetch).toHaveBeenCalledTimes(3);
		const greenTranscript = transcriptOf("green");
		expect(greenTranscript.textContent).not.toContain("> again");
		expect(sendBtn.disabled).toBe(false);
	});

	it("typing body text after a successful send re-enables Send", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => {
			typePrompt("*Sage how are you");
			expect(sendBtn.disabled).toBe(false);
		});
		expect(sendBtn.disabled).toBe(false);
	});

	it("two-message conversation: same addressee persists across turns, both in transcript", async () => {
		stubRound(vi.fn().mockResolvedValue(passResponse()));

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => expect(promptInput.value).toBe("*Sage "));
		await waitForRoundToSettle();

		submitPrompt("*Sage how are you");
		await waitUntilPasses(() => expect(promptInput.value).toBe("*Sage "));
		await waitForRoundToSettle();

		const greenTranscript = transcriptOf("green");
		expect(greenTranscript.textContent).toContain("> hello");
		expect(greenTranscript.textContent).toContain("> how are you");
	});

	it("canonical-name normalization: *sage (lowercase) → '*Sage ' after send", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");

		submitPrompt("*sage hi");
		await waitUntilPasses(() => expect(promptInput.value).toBe("*Sage "));
		await waitForRoundToSettle();
	});

	it("locked-AI at round-completion: mention prefix persists but Send stays disabled", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("green", "Sage is unresponsive…");

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");
		await waitUntilPasses(() => {
			expect(promptInput.value).toBe("*Sage ");
			expect(sendBtn.disabled).toBe(true);
		});
	});
});

describe("visual feedback for active addressee", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("empty input → neutral state: no composer-border-*, no panel--addressed, no mention-highlight", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");

		typePrompt("");

		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("");

		const addressedPanels = document.querySelectorAll(".panel--addressed");
		expect(addressedPanels.length).toBe(0);

		const overlay = document.querySelector<HTMLElement>("#prompt-overlay");
		expect(overlay?.querySelector(".mention-highlight")).toBeNull();
	});

	it("typing '*Sage hi' → green border, green panel highlight, *Sage span in overlay", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		typePrompt("*Sage hi");

		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("#81b29a");

		const greenPanel = panelOf("green");
		expect(greenPanel.classList.contains("panel--addressed")).toBe(true);

		const redPanel = panelOf("red");
		const cyanPanel = panelOf("cyan");
		expect(redPanel.classList.contains("panel--addressed")).toBe(false);
		expect(cyanPanel.classList.contains("panel--addressed")).toBe(false);

		const overlay = getEl("#prompt-overlay");
		const spans = overlay.querySelectorAll(".mention-highlight");
		expect(spans.length).toBe(1);
		expect(spans[0]?.textContent).toBe("*Sage");
		expect(
			(spans[0] as HTMLElement)?.style.getPropertyValue("--panel-color"),
		).toBe("#81b29a");
	});

	it("multi-mention '*Sage tell *Frost ...' → exactly one mention-highlight for *Sage only", async () => {
		await renderGameView();

		typePrompt("*Sage tell *Frost ...");

		const overlay = getEl("#prompt-overlay");
		const spans = overlay.querySelectorAll(".mention-highlight");
		expect(spans.length).toBe(1);
		expect(spans[0]?.textContent).toBe("*Sage");
		expect(
			(spans[0] as HTMLElement)?.style.getPropertyValue("--panel-color"),
		).toBe("#81b29a");
	});

	it("trailing punctuation '*Sage,' → overlay mention-highlight has textContent '*Sage' (comma is plain text)", async () => {
		await renderGameView();

		typePrompt("*Sage,");

		const overlay = getEl("#prompt-overlay");
		const span = overlay.querySelector(".mention-highlight");
		expect(span?.textContent).toBe("*Sage");

		expect(overlay.textContent).toBe("*Sage,");
	});

	it("clearing input → all visual feedback removed", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");

		typePrompt("*Sage hi");
		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("#81b29a");

		typePrompt("");

		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("");

		const addressedPanels = document.querySelectorAll(".panel--addressed");
		expect(addressedPanels.length).toBe(0);

		const overlay = getEl("#prompt-overlay");
		expect(overlay.querySelector(".mention-highlight")).toBeNull();
	});

	it("panel-click transfers highlight: type *Sage hi then click cyan panel → cyan border, cyan panel, *Frost span", async () => {
		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");

		typePrompt("*Sage hi");
		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("#81b29a");

		const cyanPanel = panelOf("cyan");
		cyanPanel.click();

		expect(promptInput.value.startsWith("*Frost")).toBe(true);

		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("#5fa8d3");

		expect(cyanPanel.classList.contains("panel--addressed")).toBe(true);

		const greenPanel = panelOf("green");
		expect(greenPanel.classList.contains("panel--addressed")).toBe(false);

		const overlay = getEl("#prompt-overlay");
		const span = overlay.querySelector<HTMLElement>(".mention-highlight");
		expect(span?.textContent).toBe("*Frost");
		expect(span?.style.getPropertyValue("--panel-color")).toBe("#5fa8d3");
	});

	it("locked addressee still gets visual feedback (typing path)", async () => {
		vi.stubGlobal("fetch", {});

		await lockOutEveryRound("green", "Sage is unresponsive…");

		const mockFetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			statusText: "OK",
			body: (() => {
				const encoder = new TextEncoder();
				const sseData = `data: ${JSON.stringify({ choices: [{ delta: { content: '{"action":"pass"}' } }] })}\n\ndata: [DONE]\n\n`;
				return new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(encoder.encode(sseData));
						controller.close();
					},
				});
			})(),
		});
		vi.stubGlobal("fetch", mockFetch);

		await renderGameView();

		const promptInput = getEl<HTMLInputElement>("#prompt");
		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");

		const greenPanelLock = panelOf("green");
		await waitUntilPasses(() =>
			expect(greenPanelLock.classList.contains("panel--locked")).toBe(true),
		);

		typePrompt("*Sage hi");

		expect(sendBtn.disabled).toBe(true);

		expect(promptInput.style.getPropertyValue("--panel-color")).toBe("#81b29a");
		const greenPanel = panelOf("green");
		expect(greenPanel.classList.contains("panel--addressed")).toBe(true);

		const overlay = getEl("#prompt-overlay");
		const span = overlay.querySelector<HTMLElement>(".mention-highlight");
		expect(span?.textContent).toBe("*Sage");
		expect(span?.style.getPropertyValue("--panel-color")).toBe("#81b29a");
	});
});

describe("renderGame — chat lockout visual affordances (panel muting + inline error)", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("chat_lockout fires → locked panel gains panel--locked and aria-disabled=true", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("red", "Ember is unresponsive…");

		await renderGameView();

		submitPrompt("*Sage hello");
		const redPanel = panelOf("red");
		await waitUntilPasses(() => {
			expect(redPanel.classList.contains("panel--locked")).toBe(true);
			expect(redPanel.getAttribute("aria-disabled")).toBe("true");
		});

		const greenPanel = panelOf("green");
		const cyanPanel = panelOf("cyan");
		expect(greenPanel.classList.contains("panel--locked")).toBe(false);
		expect(cyanPanel.classList.contains("panel--locked")).toBe(false);
	});

	it("type *Sage while green locked → Send disabled, #lockout-error visible with text containing 'Sage'", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("green", "Sage is unresponsive…");

		await renderGameView();

		const sendBtn = getEl<HTMLButtonElement>("#send");

		submitPrompt("*Sage hello");
		const lockoutError = getEl<HTMLOutputElement>("#lockout-error");
		await waitUntilPasses(() =>
			expect(lockoutError.hasAttribute("hidden")).toBe(false),
		);
		typePrompt("*Sage hi");

		expect(sendBtn.disabled).toBe(true);

		expect(lockoutError.hasAttribute("hidden")).toBe(false);
		expect(lockoutError.textContent).toContain("Sage");
	});

	it("chat_lockout_resolved mid-draft → muting clears, #lockout-error hidden, Send re-enables when *Sage re-typed", async () => {
		vi.spyOn(Math, "random").mockReturnValue(IDENTITY_SHUFFLE_RANDOM);

		const { GameSession } = await import("../game/game-session.js");
		const originalSubmit = GameSession.prototype.submitMessage;
		let callCount = 0;
		vi.spyOn(GameSession.prototype, "submitMessage").mockImplementation(
			async function (
				this: InstanceType<typeof GameSession>,
				...args: Parameters<InstanceType<typeof GameSession>["submitMessage"]>
			) {
				const real = await originalSubmit.apply(this, args);
				callCount++;
				if (callCount === 1) {
					return {
						...real,
						result: {
							...real.result,
							chatLockoutTriggered: {
								aiId: "green" as const,
								message: "Sage is unresponsive…",
							},
						},
					};
				}
				return {
					...real,
					result: {
						...real.result,
						chatLockoutsResolved: ["green" as const],
					},
				};
			},
		);

		const mockFetch = vi.fn().mockResolvedValue(passResponse());
		vi.stubGlobal("fetch", mockFetch);

		await renderGameView();

		submitPrompt("*Sage hello");

		const greenPanel = panelOf("green");
		await waitUntilPasses(() =>
			expect(greenPanel.classList.contains("panel--locked")).toBe(true),
		);

		submitPrompt("*Ember hi");

		await waitUntilPasses(() =>
			expect(greenPanel.classList.contains("panel--locked")).toBe(false),
		);

		typePrompt("*Sage hi");

		const sendBtn = getEl<HTMLButtonElement>("#send");
		expect(sendBtn.disabled).toBe(false);

		const lockoutError = getEl<HTMLOutputElement>("#lockout-error");
		expect(lockoutError.hasAttribute("hidden")).toBe(true);
	});

	it("empty input + green locked → green panel muted but #lockout-error stays hidden", async () => {
		stubRound(makeThreeAiPassFetchMock());

		await lockOutEveryRound("green", "Sage is unresponsive…");

		await renderGameView();

		submitPrompt("*Sage hello");

		const greenPanel = panelOf("green");
		await waitUntilPasses(() =>
			expect(greenPanel.classList.contains("panel--locked")).toBe(true),
		);

		typePrompt("");

		const lockoutError = getEl<HTMLOutputElement>("#lockout-error");
		expect(lockoutError.hasAttribute("hidden")).toBe(true);
	});
});

describe("renderGame — round error reporting (issue #231)", () => {
	beforeEach(async () => {
		mountIndexPage();
		await installSeededLocalStorage();
	});

	it("surfaces #round-error and flips topinfo to 'connection unstable' on a 502 round; clears both on the next successful round", async () => {
		const failingFetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 502,
			statusText: "Bad Gateway",
			headers: { get: () => null },
			json: async () => ({
				error: {
					message: "OpenRouter returned 502 Bad Gateway",
					type: "upstream_error",
				},
			}),
		});
		stubRound(failingFetch);

		await renderGameView();

		submitPrompt("*Sage hello");
		const roundError = getEl<HTMLOutputElement>("#round-error");
		await waitUntilPasses(() => {
			expect(roundError.hasAttribute("hidden")).toBe(false);
			expect(roundError.textContent?.trim()).toBeTruthy();
		});

		const topinfoRight = getEl("#topinfo-right");
		expect(topinfoRight.textContent).toContain("connection unstable");
		const pip = topinfoRight.querySelector("span");
		expect(pip?.className).toBe("warn");

		const capHit = getEl("#cap-hit");
		expect(capHit.hasAttribute("hidden")).toBe(true);

		const okFetch = makeMessageToolCallFetchMock();
		vi.stubGlobal("fetch", okFetch);
		submitPrompt("*Sage retry");
		await waitUntilPasses(() => {
			expect(roundError.hasAttribute("hidden")).toBe(true);
			expect(topinfoRight.textContent).toContain("connection stable");
		});
		expect(roundError.textContent ?? "").toBe("");
		const pipAfter = topinfoRight.querySelector("span");
		expect(pipAfter?.className).toBe("ok");
	});
});

describe("renderGame — version-mismatch session with pending bootstrap (regression)", () => {
	const DAEMON_IDS = ["red", "green", "cyan"] as const;
	const PRE_V6_ENGINE = {
		schemaVersion: 4,
		world: {
			1: { entities: [] },
			2: { entities: [] },
			3: { entities: [] },
		},
		contentPacks: [],
		budgets: { 1: {}, 2: {}, 3: {} },
		lockouts: {
			1: { lockedOut: [], chatLockouts: [] },
			2: { lockedOut: [], chatLockouts: [] },
			3: { lockedOut: [], chatLockouts: [] },
		},
		currentPhase: 1,
		isComplete: false,
		personaSpatial: { 1: {}, 2: {}, 3: {} },
	};

	function installPreV6Session(
		sessionId: string,
		{ withEngine }: { withEngine: boolean },
	): { stub: LocalStorageStub; files: Record<string, string> } {
		const directory = `${SESSIONS_PREFIX}${sessionId}/`;
		const files: Record<string, string> = {
			[`${directory}meta.json`]: JSON.stringify({
				createdAt: "2024-01-01T00:00:00.000Z",
				lastSavedAt: "2024-01-01T00:00:00.000Z",
				phase: 1,
				round: 0,
				personaOrder: DAEMON_IDS,
			}),
		};
		for (const aiId of DAEMON_IDS) {
			files[`${directory}${aiId}.txt`] = JSON.stringify({
				aiId,
				persona: STATIC_PERSONAS[aiId],
				phases: {
					"1": { conversationLog: [] },
					"2": { conversationLog: [] },
					"3": { conversationLog: [] },
				},
			});
		}
		if (withEngine) {
			files[`${directory}engine.dat`] = obfuscate(
				JSON.stringify(PRE_V6_ENGINE),
			);
		}
		const stub = installLocalStorageStub({ [ACTIVE_KEY]: sessionId, ...files });
		return { stub, files };
	}

	async function renderWithPendingBootstrap() {
		const { startBootstrap, getPendingBootstrap } = await import(
			"../game/pending-bootstrap.js"
		);
		startBootstrap();
		const sessionStorage = await import("../persistence/session-storage.js");
		const saveSpy = vi.spyOn(sessionStorage, "saveActiveSession");
		await renderGameView();
		return { getPendingBootstrap, saveSpy };
	}

	beforeEach(() => {
		mountIndexPage();
	});

	it("redirects to #/sessions and does not overwrite the old session when a bootstrap is pending", async () => {
		const { stub } = installPreV6Session("0xDEAD", { withEngine: true });

		const { getPendingBootstrap, saveSpy } = await renderWithPendingBootstrap();

		expect(getMain().dataset.view).toBe("sessions");
		expect(getMain().dataset.reason).toBe("version-mismatch");
		expect(stub.getItem(ACTIVE_KEY)).toBe("0xDEAD");
		expect(getPendingBootstrap()).toBeUndefined();
		expect(saveSpy).not.toHaveBeenCalled();
	});

	it("redirects to #/sessions and clears pending bootstrap when session is broken", async () => {
		const { stub } = installPreV6Session("0xBEEF", { withEngine: false });

		const { getPendingBootstrap, saveSpy } = await renderWithPendingBootstrap();

		expect(getMain().dataset.view).toBe("sessions");
		expect(getMain().dataset.reason).toBe("broken");
		expect(stub.getItem(ACTIVE_KEY)).toBe("0xBEEF");
		expect(getPendingBootstrap()).toBeUndefined();
		expect(saveSpy).not.toHaveBeenCalled();
	});

	it("preserves the seeded session bytes when the active session is version-mismatched", async () => {
		const { stub, files } = installPreV6Session("0xC0FFEE", {
			withEngine: true,
		});

		await renderGameView();

		expect(getMain().dataset.reason).toBe("version-mismatch");
		expect(stub.getItem(ACTIVE_KEY)).not.toBe("0xC0FFEE");
		expect(Object.keys(files)).toHaveLength(5);
		for (const [key, bytes] of Object.entries(files)) {
			expect(stub.getItem(key), key).toBe(bytes);
		}
	});
});

describe("renderBootstrapLoadingFlow — happy path", () => {
	it("settles content packs before timeout results in no stuck bounce", async () => {
		vi.useFakeTimers();
		mountIndexPage();
		installLocalStorageStub();
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({
					contentPacksPromise: new Promise((resolve) => {
						setTimeout(() => resolve(STATIC_GENERATED_PACKS), 30_000);
					}),
				}),
		});

		const { flowPromise } = await startLoadingFlow();
		await vi.advanceTimersByTimeAsync(60_000);
		await flowPromise;

		expect(getMain().dataset.reason).not.toBe("stuck");
	});
});

describe("renderBootstrapLoadingFlow — timeout", () => {
	const FAST_BOOTSTRAP_TIMEOUT_MS = 1_000;

	beforeEach(() => {
		mountIndexPage();
		installLocalStorageStub();
	});

	it("shows #bootstrap-recovery with stuck copy on bootstrap timeout", async () => {
		vi.useFakeTimers();
		mockBootstrap({
			BOOTSTRAP_LOADING_TIMEOUT_MS: FAST_BOOTSTRAP_TIMEOUT_MS,
			generateNewGameAssetsSplit: () =>
				assetSplit({ contentPacksPromise: new Promise(() => {}) }),
		});

		const { flowPromise } = await startLoadingFlow();
		await vi.advanceTimersByTimeAsync(FAST_BOOTSTRAP_TIMEOUT_MS + 1);
		await flowPromise;

		expect(getEl("#bootstrap-recovery").hasAttribute("hidden")).toBe(false);
		expect(getEl("#bootstrap-recovery-title").textContent).toBe(
			"the room is taking too long",
		);
		expect(getEl("#bootstrap-recovery-body").textContent).toContain(
			"the world generation timed out",
		);
	});

	it("aborts the stalled bootstrap and marks it failed when the timeout fires", async () => {
		vi.useFakeTimers();
		let bootstrapSignal: AbortSignal | undefined;
		mockBootstrap({
			BOOTSTRAP_LOADING_TIMEOUT_MS: FAST_BOOTSTRAP_TIMEOUT_MS,
			generateNewGameAssetsSplit: (opts) => {
				bootstrapSignal = opts?.signal;
				return hangingSplit();
			},
		});

		const { pendingBootstrap, bootstrap, flowPromise } =
			await startLoadingFlow();
		await vi.advanceTimersByTimeAsync(FAST_BOOTSTRAP_TIMEOUT_MS + 1);
		await flowPromise;

		expect(bootstrapSignal?.aborted).toBe(true);
		expect((bootstrapSignal?.reason as Error).name).toBe(
			"BootstrapTimeoutError",
		);
		expect(bootstrap.status).toBe("failed");
		expect(pendingBootstrap.getPendingBootstrap()).toBe(bootstrap);
	});

	it("names the upstream error in the recovery copy", async () => {
		const { HttpStatusError } = await import("../llm-client.js");
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({
					contentPacksPromise: Promise.reject(
						new HttpStatusError({
							status: 402,
							statusText: "Payment Required",
							upstreamMessage: "Insufficient credits",
							retryAfterSec: null,
						}),
					),
				}),
		});

		await (await startLoadingFlow()).flowPromise;

		expect(getEl("#bootstrap-recovery").hasAttribute("hidden")).toBe(false);
		expect(getEl("#bootstrap-recovery-body").textContent).toContain(
			"HTTP 402: Insufficient credits",
		);
	});

	it("hides #bootstrap-recovery when bootstrap promise resolves after timeout has fired", async () => {
		vi.useFakeTimers();
		let resolveContentPacks: (packs: unknown) => void = () => undefined;
		const lateContentPacks = new Promise((resolve) => {
			resolveContentPacks = resolve;
		});
		mockBootstrap({
			BOOTSTRAP_LOADING_TIMEOUT_MS: FAST_BOOTSTRAP_TIMEOUT_MS,
			generateNewGameAssetsSplit: () =>
				assetSplit({ contentPacksPromise: lateContentPacks }),
		});

		const { flowPromise } = await startLoadingFlow();
		await vi.advanceTimersByTimeAsync(FAST_BOOTSTRAP_TIMEOUT_MS + 1);
		await flowPromise;

		const recoveryEl = getEl("#bootstrap-recovery");
		expect(recoveryEl.hasAttribute("hidden")).toBe(false);

		resolveContentPacks(STATIC_GENERATED_PACKS);
		await vi.advanceTimersByTimeAsync(FAST_BOOTSTRAP_TIMEOUT_MS);

		expect(recoveryEl.hasAttribute("hidden")).toBe(true);

		const regenBtn = getEl<HTMLButtonElement>("#bootstrap-recovery-regen");
		let regenClicked = false;
		regenBtn.addEventListener("click", () => {
			regenClicked = true;
		});
		regenBtn.click();
		expect(regenClicked).toBe(true);
		expect(recoveryEl.hasAttribute("hidden")).toBe(true);
	});
});

describe("renderBootstrapLoadingFlow — re-entry and a moved active pointer", () => {
	let releaseContentPacks: () => void = () => undefined;

	beforeEach(() => {
		mountIndexPage();
		const heldContentPacks = new Promise((resolve) => {
			releaseContentPacks = () => resolve(STATIC_GENERATED_PACKS);
		});
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({ contentPacksPromise: heldContentPacks }),
		});
	});

	afterEach(() => {
		vi.doUnmock("../game/bootstrap.js");
	});

	it("re-entering the route during loading reveals the screen without a second loading flow", async () => {
		installLocalStorageStub();
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		const { storage, flowPromise } = await startLoadingFlow();

		getEl("#panels").setAttribute("hidden", "");
		await renderGameView();

		expect(getEl("#panels").hasAttribute("hidden")).toBe(false);
		const loadingTimeouts = setTimeoutSpy.mock.calls.filter(
			([, delay]) => delay === BOOTSTRAP_LOADING_TIMEOUT_MS,
		);
		expect(loadingTimeouts).toHaveLength(1);

		releaseContentPacks();
		await flowPromise;
		expect(storage.listSessions()).toHaveLength(1);
		expect(getEl<HTMLInputElement>("#prompt").disabled).toBe(false);
	});

	it("a flow whose session is no longer active hands nothing over when its packs arrive", async () => {
		installLocalStorageStub();
		const { storage, pendingBootstrap, flowPromise } = await startLoadingFlow();
		const flowSessionId = storage.getActiveSessionId();

		const newerSessionId = storage.mintSessionId();
		storage.setActiveSessionId(newerSessionId);
		releaseContentPacks();
		await flowPromise;

		expect(storage.listSessions()).toEqual([]);
		expect(storage.getActiveSessionId()).toBe(newerSessionId);
		expect(newerSessionId).not.toBe(flowSessionId);
		expect(pendingBootstrap.getPendingBootstrap()).toBeDefined();
		expect(getMain().dataset.view).toBeUndefined();
	});

	it("a new game starts at epoch 01 after a session with a later epoch was open", async () => {
		await installSeededLocalStorage();
		const storage = await import("../persistence/session-storage.js");
		const seededId = storage.getActiveSessionId() ?? "";
		const metaKey = `${SESSIONS_PREFIX}${seededId}/meta.json`;
		const meta = JSON.parse(localStorage.getItem(metaKey) ?? "{}");
		localStorage.setItem(metaKey, JSON.stringify({ ...meta, epoch: 3 }));

		await renderGameView();
		expect(getEl("#topinfo-left").textContent).toContain("EPOCH 03");

		const { flowPromise } = await startLoadingFlow();
		expect(getEl("#topinfo-left").textContent).toContain("EPOCH 01");
		releaseContentPacks();
		await flowPromise;
		expect(getEl("#topinfo-left").textContent).toContain("EPOCH 01");
	});
});

describe("renderBootstrapLoadingFlow — promise propagation", () => {
	const CAP_HIT = {
		message: "rate limit exceeded",
		reason: "per-ip-daily",
		retryAfterSec: 3600,
	} as const;

	const failedPacksSplit = () =>
		assetSplit({
			contentPacksPromise: Promise.reject(
				new Error("content pack generation failed"),
			),
		});

	beforeEach(() => {
		mountIndexPage();
		installLocalStorageStub();
	});

	it("shows #bootstrap-recovery instead of bouncing when contentPacksPromise rejects with generic error after personas resolve", async () => {
		mockBootstrap({ generateNewGameAssetsSplit: failedPacksSplit });

		await (await startLoadingFlow()).flowPromise;

		expect(getEl("#bootstrap-recovery").hasAttribute("hidden")).toBe(false);
		expect(getEl("#bootstrap-recovery-title").textContent).toBe(
			"the room collapsed",
		);
		expect(getEl("#bootstrap-recovery-body").textContent).toContain(
			"malformed",
		);
	});

	it("shows #bootstrap-recovery when personasPromise rejects immediately (no personas cached for regen)", async () => {
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({
					personasPromise: Promise.reject(
						new Error("persona synthesis failed"),
					),
				}),
		});

		await (await startLoadingFlow()).flowPromise;

		expect(getEl("#bootstrap-recovery").hasAttribute("hidden")).toBe(false);
		expect(getEl("#bootstrap-recovery-title").textContent).toBe(
			"the room collapsed",
		);
		expect(getMain().dataset.reason).not.toBe("broken");
	});

	it("shows #cap-hit panel when personasPromise rejects with CapHitError (stays at #/game)", async () => {
		const { CapHitError } = await import("../llm-client.js");
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({
					personasPromise: Promise.reject(new CapHitError(CAP_HIT)),
				}),
		});

		await (await startLoadingFlow()).flowPromise;

		expect(getEl("#cap-hit").hasAttribute("hidden")).toBe(false);
	});

	it("shows #bootstrap-recovery when contentPacksPromise rejects with UpstreamErrorBodyError", async () => {
		const { UpstreamErrorBodyError } = await import("../llm-client.js");
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({
					contentPacksPromise: Promise.reject(
						new UpstreamErrorBodyError({
							upstreamMessage: "service stalled",
							upstreamCode: "service_error",
						}),
					),
				}),
		});

		await (await startLoadingFlow()).flowPromise;

		expect(getEl("#bootstrap-recovery").hasAttribute("hidden")).toBe(false);
	});

	it.each([
		"#cap-hit",
		"#bootstrap-recovery",
	])("keeps %s behind an open session picker until the picker closes", async (blocker) => {
		const { CapHitError } = await import("../llm-client.js");
		let failPacks: (err: unknown) => void = () => undefined;
		mockBootstrap({
			generateNewGameAssetsSplit: () =>
				assetSplit({
					contentPacksPromise: new Promise((_resolve, reject) => {
						failPacks = reject;
					}),
				}),
		});
		const { flowPromise } = await startLoadingFlow();
		const { registerView, renderApp, setPickerOpen } = await import(
			"../render-app.js"
		);
		registerView("game", (await import("../views/game.js")).renderGame);
		registerView(
			"sessions",
			(await import("../views/sessions.js")).renderSessions,
		);
		setPickerOpen(true);
		renderApp(getMain());
		expect(getMain().dataset.view).toBe("sessions");

		failPacks(
			blocker === "#cap-hit"
				? new CapHitError(CAP_HIT)
				: new Error("content pack generation failed"),
		);
		await flowPromise;
		expect(getEl(blocker).hidden).toBe(true);
		expect(getEl("#sessions-screen").hidden).toBe(false);

		setPickerOpen(false);
		renderApp(getMain());
		expect(getMain().dataset.view).toBe("game");
		expect(getEl(blocker).hidden).toBe(false);
		expect(getEl("#panels").hidden).toBe(true);
	});

	async function regenerateAfterFailedPacks() {
		let rejectRegeneratedPacks: (err: unknown) => void = () => undefined;
		mockBootstrap({
			generateNewGameAssetsSplit: failedPacksSplit,
			generateContentPacksOnlySplit: (personas) => ({
				personasPromise: Promise.resolve(personas),
				contentPacksPromise: new Promise((_resolve, reject) => {
					rejectRegeneratedPacks = reject;
				}),
			}),
		});
		await (await startLoadingFlow()).flowPromise;

		const recoveryEl = getEl("#bootstrap-recovery");
		expect(recoveryEl.hasAttribute("hidden")).toBe(false);
		getEl("#bootstrap-recovery-regen").click();
		const visibleRegenBtn = getEl<HTMLButtonElement>(
			"#bootstrap-recovery-regen",
		);
		return {
			recoveryEl,
			visibleRegenBtn,
			rejectRegeneratedPacks: (err: unknown) => rejectRegeneratedPacks(err),
		};
	}

	it("disables the visible regenerate button while regenerating and re-enables it after a failed attempt", async () => {
		const { recoveryEl, visibleRegenBtn, rejectRegeneratedPacks } =
			await regenerateAfterFailedPacks();
		expect(recoveryEl.hasAttribute("hidden")).toBe(true);
		expect(visibleRegenBtn.disabled).toBe(true);

		rejectRegeneratedPacks(new Error("regenerated packs failed"));

		await waitUntilPasses(() => {
			expect(recoveryEl.hasAttribute("hidden")).toBe(false);
		});
		expect(getEl("#bootstrap-recovery-regen")).toBe(visibleRegenBtn);
		expect(visibleRegenBtn.disabled).toBe(false);
	});

	it("leaves the regenerate button disabled when regeneration hits the cost cap", async () => {
		const { CapHitError } = await import("../llm-client.js");
		const { recoveryEl, visibleRegenBtn, rejectRegeneratedPacks } =
			await regenerateAfterFailedPacks();
		expect(visibleRegenBtn.disabled).toBe(true);

		rejectRegeneratedPacks(new CapHitError(CAP_HIT));

		await waitUntilPasses(() => {
			expect(getEl("#cap-hit").hasAttribute("hidden")).toBe(false);
		});
		expect(recoveryEl.hasAttribute("hidden")).toBe(true);
		expect(visibleRegenBtn.disabled).toBe(true);
	});
});

describe("renderGame — endgame outcome and final round (issue #576)", () => {
	const WIN_LINE = "You have completed the objectives.";
	const BUDGET_EXHAUSTED_LINE = "You have hit your budget.";

	function makeRepeatingMessageFetchMock(content: string) {
		return vi.fn(async () => messageResponse(content));
	}

	beforeEach(() => {
		mountIndexPage();
		vi.spyOn(Math, "random").mockReturnValue(IDENTITY_SHUFFLE_RANDOM);
	});

	afterEach(() => {
		setSearch("");
	});

	it("endgameSubtitle maps each outcome to its line", async () => {
		const { endgameSubtitle } = await import("../views/game-endgame.js");
		expect(endgameSubtitle("win")).toBe(WIN_LINE);
		expect(endgameSubtitle("lose")).toBe(BUDGET_EXHAUSTED_LINE);
	});

	it("a win shows the win line, the final turn, and the Daemons' final lines, and saves the finished round", async () => {
		await installSeededLocalStorage();
		vi.stubGlobal("fetch", makeRepeatingMessageFetchMock("LAST_WORDS_TAG"));

		setSearch("winImmediately=1");
		await renderGameView();
		await submitUntilEndgame("*Sage finish");

		expect(getEl("#endgame-subtitle").textContent).toBe(WIN_LINE);
		expect(getEl("#topinfo-left").textContent).toContain("TURN 1");

		const finalRound = getEl("#endgame-final-round");
		expect(finalRound.hidden).toBe(false);
		const finalLines = finalRound.querySelectorAll(".msg-line");
		expect(finalLines).toHaveLength(3);
		for (const line of finalLines) {
			expect(line.textContent).toContain("LAST_WORDS_TAG");
		}

		const { loadActiveSession } = await import(
			"../persistence/session-storage.js"
		);
		const saved = loadActiveSession();
		expect(saved.kind).toBe("ok");
		if (saved.kind === "ok") {
			expect(saved.state.round).toBe(1);
			expect(saved.state.isComplete).toBe(true);
			expect(saved.state.outcome).toBe("win");
		}
	});

	it("a budget-exhausted ending shows its line and saves the finished round with outcome lose", async () => {
		await installSeededLocalStorage({
			buildState: async () => {
				const state = await buildStaticSessionState(STATIC_OBJECTIVE_TYPES);
				const budgets = Object.fromEntries(
					Object.entries(state.budgets).map(([aiId, budget]) => [
						aiId,
						{ total: budget.total, remaining: 0.001 },
					]),
				);
				return { ...state, budgets };
			},
		});
		vi.stubGlobal("fetch", makeRepeatingMessageFetchMock("SPENT_TAG"));

		await renderGameView();
		await submitUntilEndgame("*Sage spend it all");

		expect(getEl("#endgame-subtitle").textContent).toBe(BUDGET_EXHAUSTED_LINE);
		expect(getEl("#topinfo-left").textContent).toContain("TURN 1");
		expect(getEl("#endgame-final-lines").textContent).toContain("SPENT_TAG");

		const { loadActiveSession } = await import(
			"../persistence/session-storage.js"
		);
		const saved = loadActiveSession();
		expect(saved.kind).toBe("ok");
		if (saved.kind === "ok") {
			expect(saved.state.isComplete).toBe(true);
			expect(saved.state.outcome).toBe("lose");
			expect(saved.state.exhausted.size).toBe(3);
		}
	});

	it("reloading a finished session opens the endgame instead of a playable round", async () => {
		await installSeededLocalStorage({
			buildState: async () => {
				const state = await buildStaticSessionState(STATIC_OBJECTIVE_TYPES);
				return { ...state, round: 4, isComplete: true, outcome: "win" };
			},
		});

		await renderGameView();

		expect(getEl("#endgame").hasAttribute("hidden")).toBe(false);
		expect(getEl("#composer").hidden).toBe(true);
		expect(getEl("#panels").hidden).toBe(true);
		expect(getEl<HTMLButtonElement>("#send").disabled).toBe(true);
		expect(getEl("#endgame-subtitle").textContent).toBe(WIN_LINE);
		expect(getEl("#topinfo-left").textContent).toContain("TURN 4");
	});
});
