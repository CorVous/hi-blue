import {
	initPanelChrome,
	type LoadState,
	paintMobileConnectionStatus,
	paintTopInfo,
	type TopInfoInputs,
} from "../bbs-chrome.js";
import type { AiId, AiPersona } from "../game/types";
import {
	getActiveSessionId,
	type SaveResult,
} from "../persistence/session-storage.js";
import { buildSpan, setCssVariable, setHidden, setOutput } from "./dom.js";

const UNKNOWN_SESSION_ID = "0x????";

const BRAILLE_SPINNER_FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const SPINNER_INTERVAL_MS = 80;

type SaveFailureReason = Extract<SaveResult, { ok: false }>["reason"];

type PersistenceWarning = SaveFailureReason | "stale-endgame-choice";

const PERSISTENCE_WARNING_MESSAGES: Record<PersistenceWarning, string> = {
	unavailable:
		"Game progress cannot be saved: storage is disabled in your browser. Your session will be lost on refresh.",
	quota: "Game progress could not be saved: browser storage is full.",
	unknown: "Game progress could not be saved due to an unexpected error.",
	stale:
		"This session changed in another tab — reloaded. Your last round here was not saved.",
	"stale-endgame-choice":
		"This game changed in another tab — reloaded. Your endgame choice here was not applied.",
};

export function activeSessionLabel(): string {
	return getActiveSessionId() ?? UNKNOWN_SESSION_ID;
}

export function hidePersistenceWarning(doc: Document): void {
	setHidden(doc, ["#persistence-warning"], true);
}

export function showPersistenceWarning(
	doc: Document,
	reason: PersistenceWarning,
): void {
	setOutput(doc, "#persistence-warning", PERSISTENCE_WARNING_MESSAGES[reason]);
}

export function paintPersonaPanels(
	doc: Document,
	personas: Record<AiId, AiPersona>,
	paintPanelExtras: (panel: HTMLElement, aiId: AiId) => void,
): void {
	const panelEls = doc.querySelectorAll<HTMLElement>(".ai-panel");
	Object.entries(personas).forEach(([aiId, persona], idx) => {
		const panel = panelEls[idx];
		if (!panel) return;
		panel.dataset.ai = aiId;
		setCssVariable(panel, "--panel-color", persona.color);
		initPanelChrome(panel, persona);
		paintPanelExtras(panel, aiId);
	});
}

export function paintGameTopInfo(
	doc: Document,
	inputs: TopInfoInputs,
	state: LoadState,
): void {
	paintTopInfo(doc, inputs, state);
	paintMobileConnectionStatus(doc, state);
}

export function setStageLoadState(doc: Document, state: LoadState): void {
	const stageEl = doc.querySelector<HTMLElement>("#stage");
	if (!stageEl) return;
	if (state === "stable") {
		stageEl.removeAttribute("data-load-state");
		stageEl.style.removeProperty("--fill-pct");
	} else {
		stageEl.setAttribute("data-load-state", state);
	}
}

function brailleFrameText(frame: number): string {
	return ` ${BRAILLE_SPINNER_FRAMES.charAt(frame)}`;
}

export function appendPanelSpinners(panel: HTMLElement): HTMLElement[] {
	return Array.from(panel.querySelectorAll(".panel-name"), (labelEl) => {
		const spinnerEl = buildSpan(
			panel.ownerDocument,
			"panel-spinner",
			brailleFrameText(0),
		);
		labelEl.appendChild(spinnerEl);
		return spinnerEl;
	});
}

export function animateSpinners(
	spinnerEls: () => Iterable<HTMLElement>,
): ReturnType<typeof setInterval> {
	let frame = 0;
	return setInterval(() => {
		frame = (frame + 1) % BRAILLE_SPINNER_FRAMES.length;
		const text = brailleFrameText(frame);
		for (const spinnerEl of spinnerEls()) spinnerEl.textContent = text;
	}, SPINNER_INTERVAL_MS);
}
