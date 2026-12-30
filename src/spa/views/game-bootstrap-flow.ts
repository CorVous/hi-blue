import { type LoadState, paintBanner } from "../bbs-chrome.js";
import {
	BOOTSTRAP_LOADING_TIMEOUT_MS,
	buildSessionFromAssets,
	type NewGameAssets,
	newGameAssets,
} from "../game/bootstrap.js";
import type { GameSession } from "../game/game-session.js";
import {
	clearPendingBootstrap,
	failPendingBootstrap,
	type PendingBootstrap,
	restartContentPacks,
} from "../game/pending-bootstrap.js";
import { getSpikeRng } from "../game/spike-seed.js";
import type { AiId, AiPersona } from "../game/types";
import { CapHitError, upstreamMessageOf } from "../llm-client.js";
import {
	type ActiveSessionToken,
	captureActiveSession,
	clearActiveSession,
	loadActiveSession,
	saveActiveSession,
} from "../persistence/session-storage.js";
import { renderApp } from "../render-app.js";
import { dropListenersByCloning } from "./dom.js";
import {
	activeSessionLabel,
	animateSpinners,
	appendPanelSpinners,
	hidePersistenceWarning,
	paintGameTopInfo,
	paintPersonaPanels,
	setStageLoadState,
	showPersistenceWarning,
} from "./game-chrome.js";
import {
	setBootstrapRecoveryHidden,
	setCapHitHidden,
	setGameSurfaceHidden,
	showRouteScreen,
} from "./route-screens.js";

const LOADING_PLACEHOLDER = "loading…";
const PANEL_SPINNER_SELECTOR = ".panel-name .panel-spinner";
const REGENERATE_SELECTOR = "#bootstrap-recovery-regen";
const ABANDON_SELECTOR = "#bootstrap-recovery-abandon";
const BRIGHTNESS_WIPE_TAU_MS = 60_000;
const BRIGHTNESS_WIPE_MAX_PCT = 99;
export const NEW_GAME_EPOCH = 1;

interface LoadingTimers {
	spinnerInterval?: ReturnType<typeof setInterval>;
	wipeRaf?: number;
}

interface LoadingFlow {
	session: ActiveSessionToken;
	pending: PendingBootstrap;
	timers: LoadingTimers;
	blockedBy: "cap-hit" | "recovery" | null;
	adopt: AdoptBootstrappedSession;
}

interface BootstrapFlowView {
	root: HTMLElement;
	doc: Document;
	promptInput: HTMLInputElement;
	sendBtn: HTMLButtonElement;
	dev: {
		showPendingBootstrap(root: HTMLElement, pending: PendingBootstrap): void;
	};
}

type AdoptBootstrappedSession = (
	built: GameSession,
	sessionId: string | null,
) => Promise<void>;

let loadingFlow: LoadingFlow | null = null;

function paintLoadState(doc: Document, state: LoadState): void {
	setStageLoadState(doc, state);
	paintGameTopInfo(
		doc,
		{ sessionId: activeSessionLabel(), epoch: NEW_GAME_EPOCH, turn: 0 },
		state,
	);
}

class BootstrapTimeoutError extends Error {
	constructor() {
		super("bootstrap loading timed out");
		this.name = "BootstrapTimeoutError";
	}
}

function withBootstrapTimeout<T>(
	work: Promise<T>,
	onTimeout: (err: BootstrapTimeoutError) => void,
): Promise<T> {
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timeoutId = setTimeout(() => {
			const err = new BootstrapTimeoutError();
			onTimeout(err);
			reject(err);
		}, BOOTSTRAP_LOADING_TIMEOUT_MS);
	});
	return Promise.race([work, timeout]).finally(() => clearTimeout(timeoutId));
}

export function enterBootstrapLoading(
	ctx: BootstrapFlowView,
	pending: PendingBootstrap,
	adopt: AdoptBootstrappedSession,
): Promise<void> {
	showRouteScreen(ctx.doc, "game");
	paintBanner(ctx.doc);
	const running = loadingFlow;
	if (running?.pending === pending && !loadingFlowAbandoned(running)) {
		showWhatBlocksFlow(ctx.doc, running);
		return Promise.resolve();
	}
	return startLoadingFlow(ctx, pending, adopt);
}

function showWhatBlocksFlow(doc: Document, flow: LoadingFlow): void {
	if (flow.blockedBy === null) return;
	setGameSurfaceHidden(doc, true);
	if (flow.blockedBy === "cap-hit") setCapHitHidden(doc, false);
	else setBootstrapRecoveryHidden(doc, false);
}

function loadingFlowAbandoned(flow: LoadingFlow): boolean {
	return !flow.session.stillActive();
}

function forgetLoadingFlow(flow: LoadingFlow): void {
	if (loadingFlow === flow) loadingFlow = null;
}

function startLoadingFlow(
	ctx: BootstrapFlowView,
	pending: PendingBootstrap,
	adopt: AdoptBootstrappedSession,
): Promise<void> {
	const { doc } = ctx;
	resetPanelsToEmptyShells(doc);
	showComposerAsLoading(ctx.promptInput);
	ctx.sendBtn.disabled = true;
	paintLoadState(doc, "loading-daemons");
	ctx.dev.showPendingBootstrap(ctx.root, pending);

	const flow: LoadingFlow = {
		session: captureActiveSession(),
		pending,
		timers: {},
		blockedBy: null,
		adopt,
	};
	loadingFlow = flow;
	return runBootstrapChain(ctx, flow).catch((err: unknown) => {
		if (!loadingFlowAbandoned(flow)) {
			ctx.dev.showPendingBootstrap(ctx.root, pending);
			wireRecoveryControls(ctx, flow);
		}
		handleBootstrapFailure(ctx, flow, err);
	});
}

function resetPanelsToEmptyShells(doc: Document): void {
	for (const panel of doc.querySelectorAll<HTMLElement>(".ai-panel")) {
		panel.removeAttribute("data-ai");
		panel.style.removeProperty("--panel-color");
		for (const labelEl of panel.querySelectorAll(".panel-name")) {
			labelEl.textContent = "";
		}
		const transcript = panel.querySelector<HTMLElement>(".transcript");
		if (transcript) {
			transcript.dataset.transcript = "";
			transcript.textContent = "";
		}
		const budgetEl = panel.querySelector<HTMLElement>(".panel-budget");
		if (budgetEl) {
			budgetEl.dataset.budget = "";
			budgetEl.textContent = "";
		}
	}
}

function showComposerAsLoading(input: HTMLInputElement): void {
	input.disabled = true;
	input.placeholder = LOADING_PLACEHOLDER;
}

function runBootstrapChain(
	ctx: BootstrapFlowView,
	flow: LoadingFlow,
): Promise<void> {
	const { pending } = flow;
	const buildAndHandOver = async (): Promise<void> => {
		const personas = await pending.personasPromise;
		enterGeneratingRoom(ctx, flow, personas);
		const packs = await pending.contentPacksPromise;
		await handOverBootstrappedSession(
			ctx,
			flow,
			newGameAssets(personas, packs),
		);
	};
	return withBootstrapTimeout(buildAndHandOver(), (err) =>
		failPendingBootstrap(pending, err),
	);
}

function enterGeneratingRoom(
	ctx: BootstrapFlowView,
	flow: LoadingFlow,
	personas: Record<AiId, AiPersona>,
): void {
	if (loadingFlowAbandoned(flow)) return;
	const { doc } = ctx;
	paintPersonaPanels(doc, personas, appendPanelSpinners);
	paintLoadState(doc, "generating-room");
	ctx.dev.showPendingBootstrap(ctx.root, flow.pending);
	flow.timers.spinnerInterval = animateSpinners(() =>
		doc.querySelectorAll<HTMLElement>(PANEL_SPINNER_SELECTOR),
	);
	startBrightnessWipe(doc, flow.timers);
}

function startBrightnessWipe(doc: Document, timers: LoadingTimers): void {
	const stageEl = doc.querySelector<HTMLElement>("#stage");
	if (!stageEl) return;
	const startTs = performance.now();
	const tick = (): void => {
		const elapsed = performance.now() - startTs;
		const eased = 1 - Math.exp(-elapsed / BRIGHTNESS_WIPE_TAU_MS);
		const pct = Math.min(BRIGHTNESS_WIPE_MAX_PCT, Math.max(0, eased * 100));
		stageEl.style.setProperty("--fill-pct", `${pct.toFixed(2)}%`);
		timers.wipeRaf = requestAnimationFrame(tick);
	};
	timers.wipeRaf = requestAnimationFrame(tick);
}

function stopLoadingTimers({ spinnerInterval, wipeRaf }: LoadingTimers): void {
	clearInterval(spinnerInterval);
	if (wipeRaf !== undefined) cancelAnimationFrame(wipeRaf);
}

function removeAllPanelSpinners(doc: Document): void {
	for (const spinnerEl of doc.querySelectorAll(PANEL_SPINNER_SELECTOR)) {
		spinnerEl.remove();
	}
}

async function handOverBootstrappedSession(
	ctx: BootstrapFlowView,
	flow: LoadingFlow,
	assets: NewGameAssets,
): Promise<void> {
	const { doc } = ctx;
	stopLoadingTimers(flow.timers);
	forgetLoadingFlow(flow);
	if (loadingFlowAbandoned(flow)) return;
	const rng = getSpikeRng("gameSession");
	const built = buildSessionFromAssets(assets, rng ? { rng } : undefined);

	const bootstrapInvalidatedMidFlight = loadActiveSession().kind !== "none";
	if (bootstrapInvalidatedMidFlight) {
		clearPendingBootstrap();
		renderApp(ctx.root);
		return;
	}

	const saveResult = saveActiveSession(built.getState());
	clearPendingBootstrap();

	removeAllPanelSpinners(doc);
	dismissStaleBootstrapRecovery(doc);
	setStageLoadState(doc, "stable");

	ctx.promptInput.disabled = false;
	ctx.promptInput.placeholder = "";

	const rendered = flow.adopt(built, flow.session.id);
	if (!saveResult.ok) showPersistenceWarning(doc, saveResult.reason);
	await rendered;
}

function dismissStaleBootstrapRecovery(doc: Document): void {
	setBootstrapRecoveryHidden(doc, true);
	dropListenersByCloning(doc, REGENERATE_SELECTOR);
	dropListenersByCloning(doc, ABANDON_SELECTOR);
}

function handleBootstrapFailure(
	ctx: BootstrapFlowView,
	flow: LoadingFlow,
	err: unknown,
): void {
	const { doc } = ctx;
	stopLoadingTimers(flow.timers);
	if (loadingFlowAbandoned(flow)) {
		forgetLoadingFlow(flow);
		return;
	}
	if (err instanceof CapHitError) {
		flow.blockedBy = "cap-hit";
	} else if (paintRecoveryCopy(doc, err)) {
		flow.blockedBy = "recovery";
		setStageLoadState(doc, "unstable");
		setRegenerateDisabled(doc, false);
	} else {
		abandonBootstrap(ctx.root);
		return;
	}
	const pickerCoversGame = ctx.root.dataset.view === "sessions";
	if (!pickerCoversGame) showWhatBlocksFlow(doc, flow);
}

function recoveryCopy(err: unknown): { title: string; cause: string } {
	if (err instanceof BootstrapTimeoutError) {
		return {
			title: "the room is taking too long",
			cause: "the world generation timed out",
		};
	}
	const upstreamMessage = upstreamMessageOf(err);
	return {
		title: "the room collapsed",
		cause:
			upstreamMessage === null
				? "the world we tried to build was malformed"
				: `the model answered with an error (${upstreamMessage})`,
	};
}

function paintRecoveryCopy(doc: Document, err: unknown): boolean {
	const titleEl = doc.querySelector("#bootstrap-recovery-title");
	const bodyEl = doc.querySelector("#bootstrap-recovery-body");
	if (!titleEl || !bodyEl) return false;
	const { title, cause } = recoveryCopy(err);
	titleEl.textContent = title;
	bodyEl.textContent = `${cause}. try regenerating with the same daemons, or abandon and reconnect.`;
	return true;
}

function abandonBootstrap(root: HTMLElement): void {
	loadingFlow = null;
	clearActiveSession();
	clearPendingBootstrap();
	renderApp(root, { reason: "broken" });
}

function setRegenerateDisabled(doc: Document, disabled: boolean): void {
	const regenBtn = doc.querySelector<HTMLButtonElement>(REGENERATE_SELECTOR);
	if (regenBtn) regenBtn.disabled = disabled;
}

function wireRecoveryControls(ctx: BootstrapFlowView, flow: LoadingFlow): void {
	const wire = (selector: string, onClick: () => void): void => {
		dropListenersByCloning(ctx.doc, selector)?.addEventListener(
			"click",
			(e) => {
				e.preventDefault();
				onClick();
			},
		);
	};
	wire(REGENERATE_SELECTOR, () => void runRegenerate(ctx, flow));
	wire(ABANDON_SELECTOR, () => abandonBootstrap(ctx.root));
}

async function runRegenerate(
	ctx: BootstrapFlowView,
	flow: LoadingFlow,
): Promise<void> {
	const { doc } = ctx;
	flow.blockedBy = null;
	setBootstrapRecoveryHidden(doc, true);
	hidePersistenceWarning(doc);
	setGameSurfaceHidden(doc, false);
	showComposerAsLoading(ctx.promptInput);
	setRegenerateDisabled(doc, true);
	flow.pending = restartContentPacks();
	try {
		await runBootstrapChain(ctx, flow);
	} catch (err) {
		handleBootstrapFailure(ctx, flow, err);
	}
}
