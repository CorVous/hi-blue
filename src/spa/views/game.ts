import { paintBanner } from "../bbs-chrome.js";
import { isDevHost } from "../dev-host.js";
import {
	type DaemonFooterPipState,
	recordDaemonError,
	recordDaemonRound,
	recordDaemonSystemPrompt,
	recordDaemonTurnResult,
	setDaemonFooterInFlight,
} from "../dev-inspector/daemon-footer.js";
import {
	refreshInspectorAfterRound,
	renderInspector,
} from "../dev-inspector/index.js";
import { BrowserLLMProvider } from "../game/browser-llm-provider.js";
import { isPlayerChatLockedOut } from "../game/complication-engine.js";
import {
	type ComposerInput,
	type ComposerState,
	deriveComposerState,
} from "../game/composer-reducer.js";
import { GameSession } from "../game/game-session.js";
import {
	applyAddresseeChange,
	buildPersonaColorMap,
	buildPersonaDisplayNameMap,
	buildPersonaNameMap,
	findFirstMention,
} from "../game/mention-parser.js";
import {
	clearPendingBootstrap,
	getPendingBootstrap,
	type PendingBootstrap,
} from "../game/pending-bootstrap.js";
import type {
	LifecyclePhase,
	RoundLLMProvider,
} from "../game/round-llm-provider.js";
import {
	encodeRoundResult,
	type SseEvent,
} from "../game/round-result-encoder.js";
import { fisherYatesShuffledCopy } from "../game/shuffle.js";
import type {
	AiId,
	AiPersona,
	ConversationEntry,
	GameState,
} from "../game/types";
import { CapHitError } from "../llm-client.js";
import {
	type ActiveSessionToken,
	captureActiveSession,
	clearActiveSession,
	deactivateActiveSession,
	getActiveSessionId,
	isSessionSaveInProgress,
	isSessionStorageKey,
	type LoadResult,
	listSessions,
	loadActiveSession,
	readSessionLastSavedAt,
	type SaveResult,
	saveActiveSession,
} from "../persistence/session-storage.js";
import { type RenderOpts, renderApp } from "../render-app.js";
import { findPanel, setCssVariable, setOutput, trySetCaret } from "./dom.js";
import {
	enterBootstrapLoading,
	NEW_GAME_EPOCH,
} from "./game-bootstrap-flow.js";
import {
	activeSessionLabel,
	animateSpinners,
	appendPanelSpinners,
	hidePersistenceWarning,
	paintGameTopInfo,
	paintPersonaPanels,
	showPersistenceWarning,
} from "./game-chrome.js";
import {
	endedSessionSaveOnScreen,
	type SessionSave,
	showEndgame,
} from "./game-endgame.js";
import { setCapHitHidden, showRouteScreen } from "./route-screens.js";
import { withUpstreamMessage } from "./status-text.js";
import {
	type MessageEntry,
	PLAYER_ID,
	transcriptMessageLine,
} from "./transcript-lines.js";

const UNSET_PROMPT_TARGET = "/?????";

const DAEMON_FOOTER_STATE_BY_PHASE: Partial<
	Record<LifecyclePhase["phase"], DaemonFooterPipState>
> = {
	started: "in-flight",
	completed: "idle",
	errored: "errored",
};

type PersonaLookups = Pick<
	ComposerInput,
	"personaNamesToId" | "personaColors" | "personaDisplayNames"
>;

interface DevHooks {
	showPendingBootstrap(root: HTMLElement, pending: PendingBootstrap): void;
	showSession(root: HTMLElement, session: GameSession): void;
	recordingProvider(
		provider: RoundLLMProvider,
		session: GameSession,
	): RoundLLMProvider;
	lifecycleListener: ((event: LifecyclePhase) => void) | undefined;
	refreshAfterRound(
		doc: Document,
		session: GameSession,
		aiIds: readonly AiId[],
	): void;
}

interface GameViewContext {
	root: HTMLElement;
	opts: RenderOpts | undefined;
	doc: Document;
	form: HTMLFormElement;
	promptInput: HTMLInputElement;
	sendBtn: HTMLButtonElement;
	mentionOverlay: HTMLElement | null;
	promptTargetEl: HTMLElement | null;
	searchParams: URLSearchParams;
	disableReasoning: boolean;
	sessionLabel: string;
	dev: DevHooks;
	personaLookups: PersonaLookups | null;
	lockouts: Map<AiId, boolean>;
	roundInFlight: boolean;
	connectionUnstable: boolean;
}

interface RoundSpinners {
	strip(aiId: AiId): void;
	stripAll(): void;
}

interface RoundDraft {
	addressee: AiId;
	message: string;
}

interface SubmittedDraft {
	promptPrefix: string;
	playerLine: HTMLElement | null;
}

interface CachedSession {
	session: GameSession;
	token: ActiveSessionToken;
	epoch: number;
	lastSavedAt: string | null;
}

let cached: CachedSession | null = null;

let crossTabListenerWired = false;

let viewCtx: GameViewContext | null = null;

export function renderGame(
	root: HTMLElement,
	opts?: RenderOpts,
): Promise<void> {
	const ctx = enterGameViewContext(root, opts);
	if (!ctx) return Promise.resolve();
	hidePersistenceWarning(ctx.doc);
	const activePointerMoved = cached !== null && !cached.token.stillActive();
	if (activePointerMoved) releaseSession();
	if (!cached) {
		const detour = enterWithoutCachedSession(ctx);
		if (detour) return detour;
	}
	mountSessionView(ctx);
	return Promise.resolve();
}

export function applyTestAffordances(
	gameSession: GameSession,
	searchParams: URLSearchParams,
): GameSession {
	if (!isDevHost()) return gameSession;

	if (searchParams.get("winImmediately") !== "1") return gameSession;

	const originalSubmit = gameSession.submitMessage.bind(gameSession);
	gameSession.submitMessage = async (...args) => {
		const result = await originalSubmit(...args);
		return {
			...result,
			result: { ...result.result, gameEnded: true },
			nextState: {
				...result.nextState,
				isComplete: true,
				outcome: "win" as const,
			},
		};
	};

	return gameSession;
}

function enterGameViewContext(
	root: HTMLElement,
	opts: RenderOpts | undefined,
): GameViewContext | null {
	const fresh = createGameViewContext(root, opts);
	if (!fresh) return null;
	const previous = viewCtx;
	if (previous && previous.form === fresh.form) {
		Object.assign(previous, fresh, {
			roundInFlight: previous.roundInFlight,
			connectionUnstable: previous.connectionUnstable,
		});
		return previous;
	}
	viewCtx = fresh;
	wireViewListeners(fresh);
	return fresh;
}

function createGameViewContext(
	root: HTMLElement,
	opts: RenderOpts | undefined,
): GameViewContext | null {
	const doc = root.ownerDocument;
	const form = doc.querySelector<HTMLFormElement>("#composer");
	const promptInput = doc.querySelector<HTMLInputElement>("#prompt");
	const sendBtn = doc.querySelector<HTMLButtonElement>("#send");
	if (!form || !promptInput || !sendBtn) return null;
	const searchParams = new URLSearchParams(location.search);
	return {
		root,
		opts,
		doc,
		form,
		promptInput,
		sendBtn,
		mentionOverlay: doc.querySelector<HTMLElement>("#prompt-overlay"),
		promptTargetEl: doc.querySelector<HTMLElement>(".prompt-target"),
		searchParams,
		disableReasoning: isDevHost() && searchParams.get("think") === "0",
		sessionLabel: activeSessionLabel(),
		dev: __DEV__ ? inspectorDevHooks(doc) : NOOP_DEV_HOOKS,
		personaLookups: null,
		lockouts: new Map(),
		roundInFlight: false,
		connectionUnstable: false,
	};
}

function releaseSession(): void {
	cached = null;
}

function currentPersonas(): Record<AiId, AiPersona> {
	return cached?.session.getState().personas ?? {};
}

const NOOP_DEV_HOOKS: DevHooks = {
	showPendingBootstrap: () => undefined,
	showSession: () => undefined,
	recordingProvider: (provider) => provider,
	lifecycleListener: undefined,
	refreshAfterRound: () => undefined,
};

function inspectorDevHooks(doc: Document): DevHooks {
	return {
		showPendingBootstrap: (root, pendingBootstrap) =>
			renderInspector(root, { pendingBootstrap }),
		showSession: (root, gameSession) =>
			renderInspector(root, { session: gameSession }),
		recordingProvider: withDevInspectorRecording,
		lifecycleListener: (event) => updateDaemonFooterOnLifecycle(doc, event),
		refreshAfterRound: refreshInspectorAfterRound,
	};
}

function withDevInspectorRecording(
	rawProvider: RoundLLMProvider,
	gameSession: GameSession,
): RoundLLMProvider {
	return {
		streamRound: async (messages, tools, onDelta, daemonId, onLifecycle) => {
			if (daemonId && messages[0]?.role === "system") {
				recordDaemonSystemPrompt(daemonId, messages[0].content);
				recordDaemonRound(daemonId, gameSession.getState().round);
			}
			const result = await rawProvider.streamRound(
				messages,
				tools,
				onDelta,
				daemonId,
				onLifecycle,
			);
			if (daemonId) {
				recordDaemonTurnResult(daemonId, {
					...result,
					lastRawCompletion: result.assistantText,
					lastToolCalls: result.toolCalls.map((tc) => ({
						name: tc.name,
						argumentsJson: tc.argumentsJson,
					})),
				});
			}
			return result;
		},
	};
}

function updateDaemonFooterOnLifecycle(
	doc: Document,
	event: LifecyclePhase,
): void {
	if (!event.daemonId) return;
	const panel = findPanel(doc, event.daemonId);
	if (!panel) return;
	const footerState = DAEMON_FOOTER_STATE_BY_PHASE[event.phase];
	if (!footerState) return;
	setDaemonFooterInFlight(panel, footerState);
	if (event.phase === "errored") recordDaemonError(event.daemonId, event.error);
}

function enterWithoutCachedSession(ctx: GameViewContext): Promise<void> | null {
	const pendingBootstrap = getPendingBootstrap();
	if (pendingBootstrap) {
		const activeSessionIsEmpty = loadActiveSession().kind === "none";
		if (activeSessionIsEmpty) {
			return enterBootstrapLoading(ctx, pendingBootstrap, (built, sessionId) =>
				adoptBootstrappedSession(ctx, built, sessionId),
			);
		}
		clearPendingBootstrap();
		renderApp(ctx.root);
		return Promise.resolve();
	}

	if (!isLocalStorageAvailable()) {
		showPersistenceWarning(ctx.doc, "unavailable");
		return null;
	}

	if (getActiveSessionId() === null) {
		renderApp(ctx.root);
		return Promise.resolve();
	}

	return restoreActiveSession(ctx);
}

function isLocalStorageAvailable(): boolean {
	try {
		const probe = `hi-blue-storage-probe-${Math.random().toString(36).slice(2)}`;
		localStorage.setItem(probe, "1");
		localStorage.removeItem(probe);
		return true;
	} catch {
		return false;
	}
}

function adoptBootstrappedSession(
	ctx: GameViewContext,
	built: GameSession,
	sessionId: string | null,
): Promise<void> {
	cached = {
		session: built,
		token: captureActiveSession(sessionId),
		epoch: NEW_GAME_EPOCH,
		lastSavedAt: sessionId === null ? null : readSessionLastSavedAt(sessionId),
	};
	return renderGame(ctx.root, ctx.opts);
}

function restoreActiveSession(ctx: GameViewContext): Promise<void> | null {
	const loadResult = loadActiveSession();
	if (loadResult.kind !== "ok") {
		redirectUnloadableSession(ctx.root, loadResult);
		return Promise.resolve();
	}
	cached = {
		session: GameSession.restore(loadResult.state),
		token: captureActiveSession(loadResult.sessionId),
		epoch: loadResult.epoch,
		lastSavedAt: loadResult.lastSavedAt,
	};
	repaintRestoredTranscripts(ctx.doc, loadResult.state);
	return null;
}

function redirectUnloadableSession(
	root: HTMLElement,
	loadResult: Exclude<LoadResult, { kind: "ok" }>,
): void {
	if (loadResult.kind === "version-mismatch") {
		deactivateActiveSession();
		renderApp(root, {
			reason: "version-mismatch",
			schemaVersion: loadResult.schemaVersion,
		});
		return;
	}
	clearActiveSession();
	renderApp(root, { reason: "broken" });
}

function isPlayerFacingMessage(
	entry: ConversationEntry,
): entry is MessageEntry {
	return (
		entry.kind === "message" &&
		(entry.from === PLAYER_ID || entry.to === PLAYER_ID)
	);
}

function repaintRestoredTranscripts(
	doc: Document,
	restoredState: GameState,
): void {
	const restoredPersonas = restoredState.personas;
	const restorePanelEls = doc.querySelectorAll<HTMLElement>(".ai-panel");
	Object.keys(restoredPersonas).forEach((aiId, idx) => {
		const transcript =
			restorePanelEls[idx]?.querySelector<HTMLElement>(".transcript");
		if (!transcript) return;
		transcript.textContent = "";
		const visibleEntries = (restoredState.conversationLogs[aiId] ?? []).filter(
			isPlayerFacingMessage,
		);
		for (const entry of visibleEntries) {
			transcript.appendChild(
				transcriptMessageLine(doc, entry, aiId, restoredPersonas),
			);
		}
	});

	requestAnimationFrame(() => {
		for (const panel of restorePanelEls) {
			scrollTranscriptToBottom(panel.querySelector<HTMLElement>(".transcript"));
		}
	});
}

function mountSessionView(ctx: GameViewContext): void {
	const { doc } = ctx;
	showRouteScreen(doc, "game");
	paintBanner(doc);
	ctx.promptInput.disabled = false;
	if (!cached) return;

	const { session } = cached;
	const state = session.getState();
	applyTestAffordances(session, ctx.searchParams);
	readPersonasAndLockouts(ctx, state);
	paintSessionPanels(doc, state);
	paintHandlesPlaceholder(ctx.promptInput, state.personas);
	refreshComposerState(ctx);
	refreshTopInfo(ctx);
	ctx.dev.showSession(ctx.root, session);
	if (state.isComplete) enterEndgame(ctx, state, saveOf(cached));
}

function readPersonasAndLockouts(ctx: GameViewContext, state: GameState): void {
	ctx.personaLookups = {
		personaNamesToId: buildPersonaNameMap(state.personas),
		personaColors: buildPersonaColorMap(state.personas),
		personaDisplayNames: buildPersonaDisplayNameMap(state.personas),
	};
	for (const aiId of Object.keys(state.personas)) {
		ctx.lockouts.set(aiId, isPlayerChatLockedOut(state, aiId));
	}
}

function paintSessionPanels(doc: Document, state: GameState): void {
	paintPersonaPanels(doc, state.personas, (panel, aiId) => {
		const budget = state.budgets[aiId];
		if (budget) paintPanelBudget(panel, budget.remaining);
	});
}

function paintPanelBudget(panel: HTMLElement, remaining: number): void {
	const budgetEl = panel.querySelector<HTMLSpanElement>(".panel-budget");
	if (!budgetEl) return;
	budgetEl.dataset.budget = String(remaining);
	budgetEl.textContent = formatBudgetAsCents(remaining);
}

function formatBudgetAsCents(remainingUsd: number): string {
	return `${(Math.max(0, remainingUsd) * 100).toFixed(3)}¢`;
}

function paintHandlesPlaceholder(
	input: HTMLInputElement,
	personas: Record<AiId, AiPersona>,
): void {
	const handlesPlaceholder = Object.values(personas)
		.map((p) => `*${p.name}`)
		.join(" | ");
	if (handlesPlaceholder) input.placeholder = `${handlesPlaceholder} …`;
}

function refreshTopInfo(ctx: GameViewContext): void {
	if (!cached) return;
	paintGameTopInfo(
		ctx.doc,
		{
			sessionId: ctx.sessionLabel,
			epoch: cached.epoch,
			turn: cached.session.getState().round,
		},
		ctx.connectionUnstable ? "unstable" : "stable",
	);
}

function wireViewListeners(ctx: GameViewContext): void {
	ctx.promptInput.addEventListener("input", () => refreshComposerState(ctx));
	ctx.promptInput.addEventListener("scroll", () => syncOverlayScroll(ctx));
	ctx.form.addEventListener("submit", (evt) => {
		void submitRound(ctx, evt);
	});
	for (const panel of ctx.doc.querySelectorAll<HTMLElement>(".ai-panel")) {
		panel.addEventListener("click", () => addressPanel(ctx, panel));
	}
	wireCrossTabReload(ctx.doc.defaultView);
}

function wireCrossTabReload(win: Window | null): void {
	if (crossTabListenerWired || !win) return;
	crossTabListenerWired = true;
	win.addEventListener("storage", (event) => {
		const ctx = viewCtx;
		if (!ctx || ctx.roundInFlight) return;
		const onScreen = saveOnScreen(ctx);
		if (onScreen?.sessionId == null) return;
		const touchesSessionOnScreen =
			event.key === null || isSessionStorageKey(event.key, onScreen.sessionId);
		if (!touchesSessionOnScreen) return;
		if (!saveChangedElsewhere(ctx, onScreen)) return;
		reloadChangedSession(ctx, { warn: false });
	});
}

function saveOf({ token, lastSavedAt }: CachedSession): SessionSave {
	return { sessionId: token.id, lastSavedAt };
}

function saveOnScreen(ctx: GameViewContext): SessionSave | null {
	return cached === null ? endedSessionSaveOnScreen(ctx.root) : saveOf(cached);
}

function saveChangedElsewhere(
	ctx: GameViewContext,
	{ sessionId, lastSavedAt }: SessionSave,
): boolean {
	if (sessionId === null || lastSavedAt === null) return false;
	if (ctx.root.dataset.view !== "game") return false;
	if (isSessionSaveInProgress(sessionId)) return false;
	return readSessionLastSavedAt(sessionId) !== lastSavedAt;
}

function reloadChangedSession(
	ctx: GameViewContext,
	{ warn }: { warn: boolean },
): void {
	releaseSession();
	void renderGame(ctx.root, ctx.opts);
	if (warn) showPersistenceWarning(ctx.doc, "stale");
}

function syncOverlayScroll(ctx: GameViewContext): void {
	if (ctx.mentionOverlay) {
		ctx.mentionOverlay.scrollLeft = ctx.promptInput.scrollLeft;
	}
}

function deriveComposerStateFor(
	ctx: GameViewContext,
	lookups: PersonaLookups,
): ComposerState {
	return deriveComposerState({
		text: ctx.promptInput.value,
		lockouts: ctx.lockouts,
		...lookups,
	});
}

function refreshComposerState(ctx: GameViewContext): void {
	const lookups = ctx.personaLookups;
	if (!lookups) return;
	const state = deriveComposerStateFor(ctx, lookups);
	ctx.sendBtn.disabled = !state.sendEnabled || ctx.roundInFlight;
	setCssVariable(ctx.promptInput, "--panel-color", state.borderColor);
	paintPanelAddressingAndLockouts(ctx.doc, lookups.personaColors.keys(), state);
	setOutput(ctx.doc, "#lockout-error", state.lockoutError);
	rebuildMentionOverlay(
		ctx.mentionOverlay,
		ctx.promptInput.value,
		state.mentionHighlight,
	);
	syncOverlayScroll(ctx);
	refreshPromptTarget(ctx.promptTargetEl, state.addressee);
}

function paintPanelAddressingAndLockouts(
	doc: Document,
	aiIds: Iterable<AiId>,
	state: ComposerState,
): void {
	for (const aiId of aiIds) {
		const panel = findPanel(doc, aiId);
		if (!panel) continue;
		const isAddressed = state.panelHighlight === aiId;
		panel.classList.toggle("panel--addressed", isAddressed);
		const isLocked = state.lockedPanels.has(aiId);
		panel.classList.toggle("panel--locked", isLocked);
		panel.setAttribute("aria-disabled", isLocked ? "true" : "false");
	}
}

function rebuildMentionOverlay(
	overlay: HTMLElement | null,
	text: string,
	highlight: ComposerState["mentionHighlight"],
): void {
	if (!overlay) return;
	if (!highlight) {
		overlay.replaceChildren(text);
		return;
	}
	const { start, end, color } = highlight;
	const span = overlay.ownerDocument.createElement("span");
	span.className = "mention-highlight";
	span.style.setProperty("--panel-color", color);
	span.style.color = color;
	span.textContent = text.slice(start, end);
	overlay.replaceChildren(
		...[text.slice(0, start), span, text.slice(end)].filter((n) => n !== ""),
	);
}

function refreshPromptTarget(
	promptTargetEl: HTMLElement | null,
	addressee: AiId | null,
): void {
	if (!promptTargetEl) return;
	const persona = addressee === null ? undefined : currentPersonas()[addressee];
	promptTargetEl.textContent =
		addressee === null
			? UNSET_PROMPT_TARGET
			: `/*${persona?.name ?? addressee}`;
	promptTargetEl.classList.toggle("is-set", addressee !== null);
	setCssVariable(promptTargetEl, "--target-color", persona?.color);
}

function addressPanel(ctx: GameViewContext, panel: HTMLElement): void {
	const targetAi = panel.dataset.ai as AiId | undefined;
	if (!targetAi) return;
	if (ctx.lockouts.get(targetAi) === true) return;
	const lookups = ctx.personaLookups;
	if (!lookups) return;
	const result = applyAddresseeChange({
		text: ctx.promptInput.value,
		selectionStart: ctx.promptInput.selectionStart,
		targetPersona: targetAi,
		personaNamesToId: lookups.personaNamesToId,
		personas: currentPersonas(),
	});
	ctx.promptInput.value = result.text;
	trySetCaret(ctx.promptInput, result.selectionStart);
	refreshComposerState(ctx);
}

function scrollTranscriptToBottom(transcriptEl: HTMLElement | null): void {
	const scrollContainer = transcriptEl?.parentElement;
	if (scrollContainer) scrollContainer.scrollTop = scrollContainer.scrollHeight;
}

function appendMessageLine(
	doc: Document,
	aiId: AiId,
	message: Pick<MessageEntry, "from" | "content">,
	personas: Record<AiId, AiPersona>,
): HTMLElement | null {
	const transcript = doc.querySelector<HTMLElement>(
		`[data-transcript="${aiId}"]`,
	);
	if (!transcript) return null;
	const line = transcriptMessageLine(doc, message, aiId, personas);
	transcript.appendChild(line);
	scrollTranscriptToBottom(transcript);
	return line;
}

function updateBudget(doc: Document, aiId: AiId, remaining: number): void {
	const panel = findPanel(doc, aiId);
	if (panel) paintPanelBudget(panel, remaining);
}

function setChatLockout(
	ctx: GameViewContext,
	aiId: AiId,
	locked: boolean,
): void {
	ctx.lockouts.set(aiId, locked);
	refreshComposerState(ctx);
	refreshTopInfo(ctx);
}

async function submitRound(ctx: GameViewContext, evt: Event): Promise<void> {
	evt.preventDefault();
	if (ctx.roundInFlight) return;
	const owner = cached;
	if (!owner || !ctx.personaLookups) return;

	const draft = readSendableDraft(ctx, ctx.personaLookups);
	if (!draft) return;

	const { personas } = owner.session.getState();
	const submitted = beginRound(ctx, personas, draft);
	const spinners = startRoundSpinners(ctx.doc, Object.keys(personas));
	let gameEnded = false;

	try {
		gameEnded = await playRound(ctx, owner, draft, spinners);
	} catch (err) {
		if (!playerLeftRoundSession(owner)) {
			reportRoundFailure(ctx, err);
			restoreFailedDraft(ctx, draft, submitted);
		}
	} finally {
		spinners.stripAll();
		setRoundInFlight(ctx, false);
		if (!gameEnded) {
			refreshComposerState(ctx);
			refreshTopInfo(ctx);
			if (cached && saveChangedElsewhere(ctx, saveOf(cached))) {
				reloadChangedSession(ctx, { warn: true });
			}
		}
	}
}

function restoreFailedDraft(
	ctx: GameViewContext,
	draft: RoundDraft,
	submitted: SubmittedDraft,
): void {
	submitted.playerLine?.remove();
	const promptStillHoldsResetPrefix =
		ctx.promptInput.value === submitted.promptPrefix;
	if (!promptStillHoldsResetPrefix) return;
	ctx.promptInput.value = `${submitted.promptPrefix}${draft.message}`;
	refreshComposerState(ctx);
}

function readSendableDraft(
	ctx: GameViewContext,
	lookups: PersonaLookups,
): RoundDraft | null {
	const { sendEnabled, addressee } = deriveComposerStateFor(ctx, lookups);
	if (!sendEnabled || !addressee) return null;
	const rawMessage = ctx.promptInput.value.trim();
	if (!rawMessage) return null;
	const message = stripLeadingMention(rawMessage, lookups.personaNamesToId);
	if (!message) return null;
	return { addressee, message };
}

function stripLeadingMention(
	rawMessage: string,
	personaNamesToId: PersonaLookups["personaNamesToId"],
): string {
	const leadingMention = findFirstMention(rawMessage, personaNamesToId);
	return leadingMention !== null && leadingMention.start === 0
		? rawMessage.slice(leadingMention.end).trimStart()
		: rawMessage;
}

function beginRound(
	ctx: GameViewContext,
	personas: Record<AiId, AiPersona>,
	{ addressee, message }: RoundDraft,
): SubmittedDraft {
	const { doc, promptInput } = ctx;
	setRoundInFlight(ctx, true);
	setOutput(doc, "#round-error", null);
	ctx.connectionUnstable = false;

	const promptPrefix = `*${personas[addressee]?.name ?? addressee} `;
	promptInput.value = promptPrefix;
	promptInput.setSelectionRange(promptPrefix.length, promptPrefix.length);
	promptInput.focus();
	refreshComposerState(ctx);

	const playerLine = appendMessageLine(
		doc,
		addressee,
		{ from: PLAYER_ID, content: message },
		personas,
	);
	return { promptPrefix, playerLine };
}

function setRoundInFlight(ctx: GameViewContext, inFlight: boolean): void {
	ctx.roundInFlight = inFlight;
	const stageEl = ctx.doc.querySelector("#stage");
	if (inFlight) stageEl?.setAttribute("data-round-in-flight", "true");
	else stageEl?.removeAttribute("data-round-in-flight");
}

function startRoundSpinners(
	doc: Document,
	aiIds: readonly AiId[],
): RoundSpinners {
	const stripByAi = new Map<AiId, () => void>();
	for (const aiId of aiIds) {
		const panel = findPanel(doc, aiId);
		if (!panel) continue;
		const spinnerEls = appendPanelSpinners(panel);
		const intervalId = animateSpinners(() => spinnerEls);
		stripByAi.set(aiId, () => {
			clearInterval(intervalId);
			for (const el of spinnerEls) el.remove();
		});
	}
	return {
		strip: (aiId) => stripByAi.get(aiId)?.(),
		stripAll: () => {
			for (const strip of stripByAi.values()) strip();
		},
	};
}

function playerLeftRoundSession(owner: CachedSession): boolean {
	return cached !== owner || !owner.token.stillActive();
}

async function playRound(
	ctx: GameViewContext,
	owner: CachedSession,
	{ addressee, message }: RoundDraft,
	spinners: RoundSpinners,
): Promise<boolean> {
	const provider = ctx.dev.recordingProvider(
		new BrowserLLMProvider({ disableReasoning: ctx.disableReasoning }),
		owner.session,
	);
	const initiativeOrder = fisherYatesShuffledCopy(
		Object.keys(owner.session.getState().personas),
	);
	const { result, nextState } = await owner.session.submitMessage(
		addressee,
		message,
		provider,
		initiativeOrder,
		undefined,
		spinners.strip,
		ctx.dev.lifecycleListener,
	);

	if (playerLeftRoundSession(owner)) {
		saveRoundLeftBehind(ctx, owner, nextState);
		return false;
	}

	const saveResult = saveRound(owner, nextState);
	if (!saveResult.ok && saveResult.reason === "stale") {
		reloadChangedSession(ctx, { warn: true });
		return false;
	}
	owner.lastSavedAt = saveResult.lastSavedAt ?? owner.lastSavedAt;

	const { personas } = nextState;
	for (const event of encodeRoundResult(result, nextState, personas)) {
		applyRoundEvent(ctx, event, personas);
	}
	ctx.dev.refreshAfterRound(ctx.doc, owner.session, Object.keys(personas));
	if (!saveResult.ok) showPersistenceWarning(ctx.doc, saveResult.reason);

	if (result.gameEnded) {
		refreshTopInfo(ctx);
		enterEndgame(ctx, nextState, saveOf(owner));
	}
	return result.gameEnded;
}

function saveRound(owner: CachedSession, nextState: GameState): SaveResult {
	return saveActiveSession(nextState, {
		sessionId: owner.token.id,
		expectedLastSavedAt: owner.lastSavedAt,
	});
}

function saveRoundLeftBehind(
	ctx: GameViewContext,
	owner: CachedSession,
	nextState: GameState,
): void {
	const roundSessionId = owner.token.id;
	const roundSessionStillExists =
		roundSessionId !== null && listSessions().includes(roundSessionId);
	if (roundSessionStillExists) saveRound(owner, nextState);
	const cachedSessionIsRoundSession = cached?.token.id === roundSessionId;
	if (!cachedSessionIsRoundSession) return;
	releaseSession();
	const roundSessionIsOnScreen =
		roundSessionStillExists &&
		getActiveSessionId() === roundSessionId &&
		ctx.root.dataset.view === "game";
	if (roundSessionIsOnScreen) void renderGame(ctx.root, ctx.opts);
}

function applyRoundEvent(
	ctx: GameViewContext,
	event: SseEvent,
	personas: Record<AiId, AiPersona>,
): void {
	switch (event.type) {
		case "ai_start":
		case "ai_end":
		case "action_log":
		case "game_ended":
			break;
		case "message": {
			const playerLineAlreadyPaintedAtSubmit = event.from === PLAYER_ID;
			if (playerLineAlreadyPaintedAtSubmit || event.to !== PLAYER_ID) break;
			appendMessageLine(ctx.doc, event.from, event, personas);
			break;
		}
		case "budget":
			updateBudget(ctx.doc, event.aiId, event.remaining);
			break;
		case "chat_lockout":
			setChatLockout(ctx, event.aiId, true);
			break;
		case "chat_lockout_resolved":
			setChatLockout(ctx, event.aiId, false);
			break;
	}
}

function reportRoundFailure(ctx: GameViewContext, err: unknown): void {
	if (err instanceof CapHitError) {
		setCapHitHidden(ctx.doc, false);
		return;
	}
	ctx.connectionUnstable = true;
	setOutput(
		ctx.doc,
		"#round-error",
		`${withUpstreamMessage("the daemons stuttered", err)} — try again`,
	);
}

function enterEndgame(
	ctx: GameViewContext,
	endedState: GameState,
	endedSave: SessionSave,
): void {
	ctx.sendBtn.disabled = true;
	ctx.promptInput.disabled = true;
	releaseSession();
	showEndgame(ctx.root, endedState, endedSave, releaseSession);
}
