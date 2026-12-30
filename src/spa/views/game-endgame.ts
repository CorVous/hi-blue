import { serializeGameSave } from "../../save-serializer.js";
import { buildSameDaemonsSession } from "../game/bootstrap.js";
import { continueLogsInNewRoom } from "../game/engine.js";
import type { GameSession } from "../game/game-session.js";
import type { GameState } from "../game/types";
import { errorMessage } from "../llm-errors.js";
import { readStoredByokKey } from "../openrouter-key.js";
import {
	type ActiveSessionToken,
	archiveSession,
	captureActiveSession,
	isSessionComplete,
	mintSessionId,
	rmSession,
	saveActiveSession,
	sessionChangedSince,
	setActiveSessionId,
} from "../persistence/session-storage.js";
import { renderApp } from "../render-app.js";
import { dropListenersByCloning, setHidden } from "./dom.js";
import { showPersistenceWarning } from "./game-chrome.js";
import { setCapHitHidden, setGameSurfaceHidden } from "./route-screens.js";
import { newRoomFailedText, SPINNING_UP_NEW_ROOM } from "./status-text.js";
import { PLAYER_ID, transcriptMessageLine } from "./transcript-lines.js";

const OBJECTIVES_COMPLETE_SUBTITLE = "You have completed the objectives.";
const BUDGET_EXHAUSTED_SUBTITLE = "You have hit your budget.";
const INCOMPLETE_SAVE_NOTE =
	"this game's last save was incomplete, so it was not archived";

interface ChoiceInFlight {
	endedSessionId: string | null;
	status: string;
}

let choiceInFlight: ChoiceInFlight | null = null;

interface EndgameControlsRecord {
	downloaded: boolean;
	diagnosticsSubmitted: boolean;
}

export interface SessionSave {
	sessionId: string | null;
	lastSavedAt: string | null;
}

const endgameControlsBySave = new Map<string, EndgameControlsRecord>();

const endgameControlsByUnsavedGame = new WeakMap<
	GameState,
	EndgameControlsRecord
>();

let lastShownEndedSessionSave: SessionSave | null = null;

export function endedSessionSaveOnScreen(
	root: HTMLElement,
): SessionSave | null {
	if (lastShownEndedSessionSave === null || root.dataset.view !== "game")
		return null;
	const endgameEl = root.ownerDocument.querySelector<HTMLElement>("#endgame");
	if (!endgameEl || endgameEl.hidden) return null;
	return lastShownEndedSessionSave;
}

function savedGameKey(endedSave: SessionSave): string | null {
	const { sessionId, lastSavedAt } = endedSave;
	if (sessionId === null || lastSavedAt === null) return null;
	return `${sessionId}@${lastSavedAt}`;
}

function endgameControlsFor(
	endedState: GameState,
	endedSave: SessionSave,
): EndgameControlsRecord {
	const key = savedGameKey(endedSave);
	const existing =
		key === null
			? endgameControlsByUnsavedGame.get(endedState)
			: endgameControlsBySave.get(key);
	if (existing) return existing;
	const record = { downloaded: false, diagnosticsSubmitted: false };
	if (key === null) endgameControlsByUnsavedGame.set(endedState, record);
	else endgameControlsBySave.set(key, record);
	return record;
}

function forgetEndgameControls(
	endedState: GameState,
	endedSave: SessionSave,
): void {
	const key = savedGameKey(endedSave);
	if (key === null) endgameControlsByUnsavedGame.delete(endedState);
	else endgameControlsBySave.delete(key);
}

export function showEndgame(
	root: HTMLElement,
	endedState: GameState,
	endedSave: SessionSave,
	releaseEndedGame: () => void,
): void {
	const doc = root.ownerDocument;
	lastShownEndedSessionSave = endedSave;
	paintEndgameSubtitle(doc, endedState.outcome);
	paintFinalRoundLines(doc, endedState);
	setGameSurfaceHidden(doc, true);
	setCapHitHidden(doc, true);
	setHidden(doc, ["#endgame"], false);
	resetEndgameControls(doc);
	const controls = endgameControlsFor(endedState, endedSave);
	wireEndgameChoices({
		root,
		endedSession: captureActiveSession(endedSave.sessionId),
		endedLastSavedAt: endedSave.lastSavedAt,
		endedState,
		releaseEndedGame: () => {
			forgetEndgameControls(endedState, endedSave);
			releaseEndedGame();
		},
	});
	wireSaveDownload(doc, endedState, controls);
	wireDiagnosticsSubmit(doc, controls);
}

const NEW_DAEMONS_SELECTOR = "#endgame-new-daemons-btn";
const SAME_DAEMONS_SELECTOR = "#endgame-same-daemons-btn";
const CONTINUE_SELECTOR = "#endgame-continue-btn";

const ENDGAME_CHOICE_SELECTORS = [
	NEW_DAEMONS_SELECTOR,
	SAME_DAEMONS_SELECTOR,
	CONTINUE_SELECTOR,
];

const ENDGAME_BUTTON_SELECTORS = [
	...ENDGAME_CHOICE_SELECTORS,
	"#download-ais-btn",
	"#submit-diagnostics-btn",
];

const ENDGAME_STATUS_SELECTORS = [
	"#endgame-choice-status",
	"#download-status",
	"#diagnostics-status",
];

function resetEndgameControls(doc: Document): void {
	for (const selector of ENDGAME_BUTTON_SELECTORS) {
		const button = dropListenersByCloning<HTMLButtonElement>(doc, selector);
		if (button) button.disabled = false;
	}
	for (const selector of ENDGAME_STATUS_SELECTORS) {
		const statusEl = doc.querySelector<HTMLElement>(selector);
		if (statusEl) statusEl.textContent = "";
	}
	const summaryInput = doc.querySelector<HTMLInputElement>(
		"#diagnostics-summary",
	);
	if (summaryInput) summaryInput.disabled = false;
}

export function endgameSubtitle(outcome: GameState["outcome"]): string {
	return outcome === "lose"
		? BUDGET_EXHAUSTED_SUBTITLE
		: OBJECTIVES_COMPLETE_SUBTITLE;
}

function paintEndgameSubtitle(
	doc: Document,
	outcome: GameState["outcome"],
): void {
	const subtitleEl = doc.querySelector<HTMLElement>("#endgame-subtitle");
	if (!subtitleEl) return;
	subtitleEl.textContent = endgameSubtitle(outcome);
	subtitleEl.dataset.outcome = outcome === "lose" ? "budget-exhausted" : "win";
}

function paintFinalRoundLines(
	doc: Document,
	{ round, personas, conversationLogs }: GameState,
): void {
	const sectionEl = doc.querySelector<HTMLElement>("#endgame-final-round");
	const linesEl = doc.querySelector<HTMLElement>("#endgame-final-lines");
	if (!sectionEl || !linesEl) return;
	const finalRound = round - 1;
	const lineEls = Object.keys(personas).flatMap((aiId) =>
		(conversationLogs[aiId] ?? []).flatMap((entry) =>
			entry.kind === "message" &&
			entry.from === aiId &&
			entry.to === PLAYER_ID &&
			entry.round === finalRound
				? [transcriptMessageLine(doc, entry, aiId, personas)]
				: [],
		),
	);
	linesEl.replaceChildren(...lineEls);
	sectionEl.hidden = lineEls.length === 0;
}

interface EndedGame {
	root: HTMLElement;
	endedSession: ActiveSessionToken;
	endedLastSavedAt: string | null;
	endedState: GameState;
	releaseEndedGame(): void;
}

type RunChoice = (choice: EndedGame) => Promise<void>;

function setChoicesDisabled(doc: Document, disabled: boolean): void {
	for (const selector of ENDGAME_CHOICE_SELECTORS) {
		const btn = doc.querySelector<HTMLButtonElement>(selector);
		if (btn) btn.disabled = disabled;
	}
}

function paintChoiceStatus(doc: Document, text: string): void {
	const statusEl = doc.querySelector("#endgame-choice-status");
	if (statusEl) statusEl.textContent = text;
}

function setChoiceStatus(choice: EndedGame, text: string): void {
	if (choiceInFlight) choiceInFlight.status = text;
	paintChoiceStatus(choice.root.ownerDocument, text);
}

function wireEndgameChoices(endedGame: EndedGame): void {
	const doc = endedGame.root.ownerDocument;
	const continueBtn = doc.querySelector<HTMLButtonElement>(CONTINUE_SELECTOR);
	const hasOpenRouterKey = readStoredByokKey() !== null;
	if (continueBtn) continueBtn.hidden = !hasOpenRouterKey;

	if (choiceInFlight?.endedSessionId === endedGame.endedSession.id) {
		setChoicesDisabled(doc, true);
		paintChoiceStatus(doc, choiceInFlight.status);
	}

	const wireChoice = (selector: string, run: RunChoice): void => {
		doc.querySelector(selector)?.addEventListener("click", () => {
			setChoicesDisabled(doc, true);
			void runChoice(endedGame, run);
		});
	};
	wireChoice(NEW_DAEMONS_SELECTOR, startWithNewDaemons);
	wireChoice(SAME_DAEMONS_SELECTOR, restartWithSameDaemons);
	wireChoice(CONTINUE_SELECTOR, continueInNewRoom);
}

async function runChoice(choice: EndedGame, run: RunChoice): Promise<void> {
	const record: ChoiceInFlight = {
		endedSessionId: choice.endedSession.id,
		status: "",
	};
	choiceInFlight = record;
	try {
		await run(choice);
	} finally {
		if (choiceInFlight === record) choiceInFlight = null;
	}
}

function playerLeftEndedSession(choice: EndedGame): boolean {
	return !choice.endedSession.stillActive();
}

function failEndgameChoice(choice: EndedGame, message: string): void {
	choiceInFlight = null;
	paintChoiceStatus(choice.root.ownerDocument, message);
	setChoicesDisabled(choice.root.ownerDocument, false);
}

const STORAGE_FULL = "browser storage is full";

function failureDetail(err: unknown): string {
	const isStorageFull =
		err instanceof DOMException && err.name === "QuotaExceededError";
	return isStorageFull ? STORAGE_FULL : errorMessage(err);
}

function failNewRoomSave(choice: EndedGame, reason: string): void {
	const detail = reason === "quota" ? STORAGE_FULL : reason;
	failEndgameChoice(choice, `could not save the new room: ${detail}`);
}

function endedSessionChangedElsewhere(choice: EndedGame): boolean {
	const sessionId = choice.endedSession.id;
	if (sessionId === null) return false;
	return sessionChangedSince(sessionId, choice.endedLastSavedAt);
}

function endgameStillShows(choice: EndedGame): boolean {
	return (
		endedSessionSaveOnScreen(choice.root)?.sessionId === choice.endedSession.id
	);
}

function showStaleChoiceWarning(choice: EndedGame): void {
	showPersistenceWarning(choice.root.ownerDocument, "stale-endgame-choice");
}

function refuseChangedEndedSession(choice: EndedGame): void {
	if (!endgameStillShows(choice)) {
		if (playerLeftEndedSession(choice)) return;
		if (choice.root.dataset.view !== "game") choice.releaseEndedGame();
		showStaleChoiceWarning(choice);
		return;
	}
	choiceInFlight = null;
	choice.releaseEndedGame();
	renderApp(choice.root);
	showStaleChoiceWarning(choice);
}

function refusedAsChangedElsewhere(choice: EndedGame): boolean {
	if (!endedSessionChangedElsewhere(choice)) return false;
	refuseChangedEndedSession(choice);
	return true;
}

function removeEndedSession(choice: EndedGame): void {
	if (choice.endedSession.id) rmSession(choice.endedSession.id);
}

interface ArchivePlan {
	archive: boolean;
	note: string;
}

function failArchive(choice: EndedGame, err: unknown): void {
	failEndgameChoice(
		choice,
		`could not archive this game: ${failureDetail(err)}`,
	);
}

function planArchive(choice: EndedGame): ArchivePlan | null {
	const sessionId = choice.endedSession.id;
	if (!sessionId) return { archive: false, note: "" };
	try {
		return isSessionComplete(sessionId)
			? { archive: true, note: "" }
			: { archive: false, note: INCOMPLETE_SAVE_NOTE };
	} catch (err) {
		failArchive(choice, err);
		return null;
	}
}

async function archiveAsPlanned(
	choice: EndedGame,
	plan: ArchivePlan,
): Promise<boolean> {
	if (!plan.archive || !choice.endedSession.id) return true;
	setChoiceStatus(choice, "archiving…");
	try {
		await archiveSession(choice.endedSession.id);
		return true;
	} catch (err) {
		failArchive(choice, err);
		return false;
	}
}

async function startWithNewDaemons(choice: EndedGame): Promise<void> {
	if (refusedAsChangedElsewhere(choice)) return;
	const plan = planArchive(choice);
	if (!plan) return;
	if (!(await archiveAsPlanned(choice, plan))) return;
	if (refusedAsChangedElsewhere(choice)) return;
	if (plan.note) setChoiceStatus(choice, plan.note);
	const playerMovedOn = playerLeftEndedSession(choice);
	removeEndedSession(choice);
	if (playerMovedOn) return;
	choice.releaseEndedGame();
	renderApp(choice.root);
}

async function buildNewRoom(
	choice: EndedGame,
	note = "",
): Promise<GameSession | null> {
	setChoiceStatus(
		choice,
		note ? `${note}. ${SPINNING_UP_NEW_ROOM}` : SPINNING_UP_NEW_ROOM,
	);
	try {
		return await buildSameDaemonsSession(choice.endedState.personas);
	} catch (err) {
		failEndgameChoice(choice, newRoomFailedText(failureDetail(err)));
		return null;
	}
}

async function restartWithSameDaemons(choice: EndedGame): Promise<void> {
	if (refusedAsChangedElsewhere(choice)) return;
	const plan = planArchive(choice);
	if (!plan) return;
	const newRoom = await buildNewRoom(choice, plan.note);
	if (!newRoom || playerLeftEndedSession(choice)) return;
	if (refusedAsChangedElsewhere(choice)) return;

	if (!(await archiveAsPlanned(choice, plan))) return;
	if (playerLeftEndedSession(choice)) return;
	if (refusedAsChangedElsewhere(choice)) return;

	const newSessionId = mintSessionId();
	const saveResult = saveActiveSession(newRoom.getState(), {
		sessionId: newSessionId,
	});
	if (!saveResult.ok) {
		rmSession(newSessionId);
		failNewRoomSave(choice, saveResult.reason);
		return;
	}
	removeEndedSession(choice);
	setActiveSessionId(newSessionId);
	choice.releaseEndedGame();
	renderApp(choice.root);
}

async function continueInNewRoom(choice: EndedGame): Promise<void> {
	if (refusedAsChangedElsewhere(choice)) return;
	const newRoom = await buildNewRoom(choice);
	if (!newRoom || playerLeftEndedSession(choice)) return;

	const saveResult = saveActiveSession(
		continueLogsInNewRoom(newRoom.getState(), choice.endedState),
		{
			sessionId: choice.endedSession.id,
			advanceEpoch: true,
			expectedLastSavedAt: choice.endedLastSavedAt,
		},
	);
	if (!saveResult.ok && saveResult.reason === "stale") {
		refuseChangedEndedSession(choice);
		return;
	}
	if (!saveResult.ok) {
		failNewRoomSave(choice, saveResult.reason);
		return;
	}
	choice.releaseEndedGame();
	renderApp(choice.root);
}

const DOWNLOADED_STATUS = "Saved.";
const DIAGNOSTICS_SUBMITTED_STATUS = "Diagnostics submitted.";

function wireSaveDownload(
	doc: Document,
	endedState: GameState,
	controls: EndgameControlsRecord,
): void {
	const downloadBtn = doc.querySelector<HTMLButtonElement>("#download-ais-btn");
	const downloadStatusEl = doc.querySelector<HTMLElement>("#download-status");
	if (!downloadBtn) return;
	const markDownloaded = (): void => {
		controls.downloaded = true;
		downloadBtn.disabled = true;
		if (downloadStatusEl) downloadStatusEl.textContent = DOWNLOADED_STATUS;
	};
	downloadBtn.dataset.savePayload = JSON.stringify(
		serializeGameSave(endedState),
	);
	if (controls.downloaded) markDownloaded();
	downloadBtn.addEventListener("click", () => {
		downloadSavePayload(doc, downloadBtn.dataset.savePayload ?? "{}");
		markDownloaded();
	});
}

function downloadSavePayload(doc: Document, payload: string): void {
	const blob = new Blob([payload], { type: "application/json" });
	const url = URL.createObjectURL(blob);
	const a = doc.createElement("a");
	a.href = url;
	a.download = "hi-blue-save.json";
	doc.body.appendChild(a);
	a.click();
	a.remove();
	URL.revokeObjectURL(url);
}

function wireDiagnosticsSubmit(
	doc: Document,
	controls: EndgameControlsRecord,
): void {
	const submitBtn = doc.querySelector<HTMLButtonElement>(
		"#submit-diagnostics-btn",
	);
	const summaryInput = doc.querySelector<HTMLInputElement>(
		"#diagnostics-summary",
	);
	const statusEl = doc.querySelector<HTMLElement>("#diagnostics-status");
	if (!submitBtn || !summaryInput || !statusEl) return;
	const lockSubmit = (): void => {
		submitBtn.disabled = true;
		summaryInput.disabled = true;
	};
	if (controls.diagnosticsSubmitted) {
		lockSubmit();
		statusEl.textContent = DIAGNOSTICS_SUBMITTED_STATUS;
	}
	submitBtn.addEventListener("click", () => {
		const summary = summaryInput.value.trim();
		if (!summary) {
			statusEl.textContent = "Please enter a one-word summary first.";
			return;
		}
		const { downloaded } = controls;
		controls.diagnosticsSubmitted = true;
		lockSubmit();
		const markSubmitted = (): void => {
			statusEl.textContent = DIAGNOSTICS_SUBMITTED_STATUS;
		};
		fetch(`${__WORKER_BASE_URL__}/diagnostics`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ downloaded, summary }),
			mode: "no-cors",
		}).then(markSubmitted, markSubmitted);
	});
}
