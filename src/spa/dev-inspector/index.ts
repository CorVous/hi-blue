import type { GameSession } from "../game/game-session.js";
import type { PendingBootstrap } from "../game/pending-bootstrap.js";
import { getPendingCallMeta } from "../game/pending-bootstrap.js";
import type { AiId } from "../game/types";
import { findPanel } from "../views/dom.js";
import {
	clearDaemonTurnResults,
	refreshDaemonFooter,
	renderDaemonFooter,
} from "./daemon-footer.js";
import { renderGameStrip, updateGameStripSummary } from "./game-strip.js";
import { clearPendingStrip, renderPendingStrip } from "./pending-strip.js";
import {
	getMapFocus,
	renderWorldMap,
	setMapFocus,
	updateWorldMap,
} from "./world-map.js";

interface RenderInspectorOpts {
	session?: GameSession;
	pendingBootstrap?: PendingBootstrap;
}

let escapeListener: {
	doc: Document;
	handler: (e: KeyboardEvent) => void;
} | null = null;

interface InspectorContainers {
	strip: HTMLElement | null;
	map: HTMLElement | null;
	footers: HTMLElement[];
}

function findContainers(doc: Document): InspectorContainers {
	return {
		strip: doc.querySelector<HTMLElement>("#dev-game-strip"),
		map: doc.querySelector<HTMLElement>("#dev-world-map"),
		footers: [...doc.querySelectorAll<HTMLElement>(".dev-daemon-footer")],
	};
}

function setAllHidden(
	elements: readonly (HTMLElement | null)[],
	hidden: boolean,
): void {
	for (const el of elements) if (el) el.hidden = hidden;
}

export function renderInspector(
	root: HTMLElement,
	opts: RenderInspectorOpts,
): void {
	if (!__DEV__) return;

	const doc = root.ownerDocument;
	const containers = findContainers(doc);

	if (opts.session) {
		renderSessionInspector(doc, containers, opts.session);
	} else if (opts.pendingBootstrap) {
		renderPendingBootstrapInspector(containers, opts.pendingBootstrap);
	} else {
		hideInspector(containers);
	}
}

function renderSessionInspector(
	doc: Document,
	{ strip, map, footers }: InspectorContainers,
	session: GameSession,
): void {
	clearPendingStrip(strip);
	clearDaemonTurnResults();
	setAllHidden([strip, map, ...footers], false);
	if (strip) renderGameStrip(strip, session);
	if (map) renderWorldMap(map, session);

	const state = session.getState();
	for (const aiId of Object.keys(state.personas)) {
		const panel = findPanel(doc, aiId);
		if (panel) {
			renderDaemonFooter(panel, aiId, session);
			refreshDaemonFooter(panel, aiId, session);
		}
	}
	setMapFocus(getMapFocus());

	attachEscapeClearsFocusOnce(doc);
}

export function refreshInspectorAfterRound(
	doc: Document,
	session: GameSession,
	aiIds: readonly AiId[],
): void {
	const { strip, map } = findContainers(doc);
	if (strip) updateGameStripSummary(strip, session);
	if (map) updateWorldMap(map, session);
	for (const aiId of aiIds) {
		const panel = findPanel(doc, aiId);
		if (panel) refreshDaemonFooter(panel, aiId, session);
	}
}

function attachEscapeClearsFocusOnce(doc: Document): void {
	if (escapeListener) return;
	const handler = (e: KeyboardEvent): void => {
		if (e.key === "Escape" && getMapFocus() !== null) {
			setMapFocus(null);
		}
	};
	doc.addEventListener("keydown", handler);
	escapeListener = { doc, handler };
}

function renderPendingBootstrapInspector(
	{ strip, map, footers }: InspectorContainers,
	pendingBootstrap: PendingBootstrap,
): void {
	setAllHidden([strip], false);
	setAllHidden([map, ...footers], true);
	if (strip) renderPendingStrip(strip, pendingBootstrap, getPendingCallMeta());
}

function hideInspector({ strip, map, footers }: InspectorContainers): void {
	clearPendingStrip(strip);
	setAllHidden([strip, map, ...footers], true);
}

export function __resetInspectorForTests(): void {
	escapeListener?.doc.removeEventListener("keydown", escapeListener.handler);
	escapeListener = null;
	setMapFocus(null);
}
