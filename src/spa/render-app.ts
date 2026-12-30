import { currentView, type View } from "./current-view.js";
import { getPendingBootstrap } from "./game/pending-bootstrap.js";
import {
	type DispatcherReason,
	type DispatcherVerdict,
	dispatchActiveSession,
} from "./persistence/active-session-dispatcher.js";
import {
	getActiveSessionId,
	loadActiveSession,
	mintAndActivateNewSession,
} from "./persistence/session-storage.js";

export type RenderReason = DispatcherReason | "legacy-save-discarded" | "stuck";

export interface RenderOpts {
	reason?: RenderReason | null;
	schemaVersion?: number | undefined;
}

type ViewRenderer = (
	root: HTMLElement,
	opts?: RenderOpts,
) => Promise<void> | void;

const renderers = new Map<View, ViewRenderer>();
let pickerOpen = false;
let pendingBootReason: RenderReason | null = null;

export function registerView(view: View, renderer: ViewRenderer): void {
	renderers.set(view, renderer);
}

export function setPickerOpen(open: boolean): void {
	pickerOpen = open;
}

export function isPickerOpen(): boolean {
	return pickerOpen;
}

export function setBootReason(reason: RenderReason | null): void {
	pendingBootReason = reason;
}

function readActiveSessionVerdict(): DispatcherVerdict {
	return dispatchActiveSession({
		activeSessionId: getActiveSessionId(),
		loadResult: loadActiveSession(),
	});
}

function takeEffectiveReason(
	viewDerivedReason: RenderReason | null,
	opts: RenderOpts | undefined,
): RenderReason | null {
	if (opts && "reason" in opts) return opts.reason ?? null;
	if (pendingBootReason !== null) {
		const bootReason = pendingBootReason;
		pendingBootReason = null;
		return bootReason;
	}
	return viewDerivedReason;
}

export function renderApp(
	root: HTMLElement,
	opts?: RenderOpts,
): Promise<void> | void {
	let verdict = readActiveSessionVerdict();
	if (verdict.needsMint) {
		mintAndActivateNewSession();
		verdict = readActiveSessionVerdict();
	}

	const derived = currentView({ verdict, pickerOpen });
	const pendingBootstrapOwnsFreshSession =
		derived.view === "start" && getPendingBootstrap() !== undefined;
	const view = pendingBootstrapOwnsFreshSession ? "game" : derived.view;
	const reason = takeEffectiveReason(derived.reason, opts);

	root.dataset.view = view;
	if (reason !== null) root.dataset.reason = reason;
	else delete root.dataset.reason;

	return renderers.get(view)?.(root, {
		reason,
		schemaVersion:
			reason === "version-mismatch"
				? (opts?.schemaVersion ?? verdict.schemaVersion)
				: undefined,
	});
}
