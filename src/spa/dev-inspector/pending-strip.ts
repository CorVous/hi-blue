import {
	PENDING_CALL_RETRY_MAX,
	type PendingBootstrap,
	type PendingCallMeta,
} from "../game/pending-bootstrap.js";
import { type DaemonFooterPipState, paintPip } from "./daemon-footer.js";
import { findField } from "./dom.js";

const ELAPSED_TICK_INTERVAL_MS = 100;

let _tickerInterval: ReturnType<typeof setInterval> | undefined;
let _tickerContainer: HTMLElement | undefined;
let _currentMeta: PendingCallMeta | undefined;

const FETCHING = { word: "fetching", pipState: "in-flight" } as const;

const STATUS_DISPLAY: Readonly<
	Record<
		PendingBootstrap["status"],
		{ word: string; pipState: DaemonFooterPipState }
	>
> = {
	pending: FETCHING,
	"personas-ready": FETCHING,
	failed: { word: "errored", pipState: "errored" },
	ready: { word: "ready", pipState: "idle" },
};

function formatElapsed(startedAtMs: number | undefined): string | undefined {
	if (startedAtMs === undefined) return undefined;
	const elapsed = (Date.now() - startedAtMs) / 1000;
	return `${elapsed.toFixed(1)}s elapsed`;
}

function showOptional(
	sep: HTMLElement | null,
	el: HTMLElement | null,
	text: string | undefined,
): void {
	if (sep) sep.hidden = !text;
	if (!el) return;
	el.hidden = !text;
	if (text) el.textContent = text;
}

function updatePendingStripContent(
	containerEl: HTMLElement,
	pending: PendingBootstrap,
	callMeta?: PendingCallMeta,
): void {
	const { word, pipState } = STATUS_DISPLAY[pending.status];

	const pipEl = findField(containerEl, "pip");
	if (pipEl) paintPip(pipEl, pipState);

	const statusWordEl = findField(containerEl, "status-word");
	if (statusWordEl) {
		statusWordEl.textContent = word;
	}

	showOptional(null, findField(containerEl, "call-name"), callMeta?.callName);

	showOptional(
		findField(containerEl, "sep-retry"),
		findField(containerEl, "retry"),
		callMeta?.retryCount && callMeta.retryCount > 0
			? `retry ${callMeta.retryCount}/${callMeta.retryMax ?? PENDING_CALL_RETRY_MAX}`
			: undefined,
	);

	showOptional(
		findField(containerEl, "sep-elapsed"),
		findField(containerEl, "elapsed"),
		formatElapsed(callMeta?.startedAtMs),
	);

	showOptional(
		findField(containerEl, "sep-error"),
		findField(containerEl, "last-error"),
		callMeta?.lastError ? `last error: ${callMeta.lastError}` : undefined,
	);
}

function updateElapsedSpan(
	containerEl: HTMLElement,
	callMeta?: PendingCallMeta,
): void {
	const elapsedEl = findField(containerEl, "elapsed");
	if (!elapsedEl) return;
	const elapsedText = formatElapsed(callMeta?.startedAtMs);
	if (elapsedText) {
		elapsedEl.textContent = elapsedText;
	}
}

const PENDING_STRIP_SPANS: readonly {
	field: string;
	text?: string;
	className?: string;
}[] = [
	{ field: "pip", className: "dev-pending-pip dev-footer-pip" },
	{ field: "status-word" },
	{ field: "call-name" },
	{ field: "sep-retry", text: "·" },
	{ field: "retry" },
	{ field: "sep-elapsed", text: "·" },
	{ field: "elapsed" },
	{ field: "sep-error", text: "·" },
	{ field: "last-error" },
];

function stopTicker(): void {
	if (_tickerInterval) clearInterval(_tickerInterval);
	_tickerInterval = undefined;
	_tickerContainer = undefined;
}

export function renderPendingStrip(
	containerEl: HTMLElement,
	pending: PendingBootstrap,
	callMeta?: PendingCallMeta,
): void {
	stopTicker();

	_currentMeta = callMeta;
	_tickerContainer = containerEl;

	containerEl.classList.add("dev-strip", "dev-pending-strip");
	containerEl.setAttribute("data-strip", "pending");
	containerEl.replaceChildren();

	const line = containerEl.ownerDocument.createElement("div");
	line.className = "dev-strip-line";
	line.setAttribute("data-line", "pending");

	for (const { field: name, text, className } of PENDING_STRIP_SPANS) {
		const span = containerEl.ownerDocument.createElement("span");
		if (className) span.className = className;
		span.setAttribute("data-field", name);
		if (text) span.textContent = text;
		line.appendChild(span);
	}

	containerEl.appendChild(line);

	updatePendingStripContent(containerEl, pending, _currentMeta);

	_tickerInterval = setInterval(() => {
		if (!_tickerContainer?.isConnected) {
			stopTicker();
			return;
		}
		updateElapsedSpan(_tickerContainer, _currentMeta);
	}, ELAPSED_TICK_INTERVAL_MS);
}

export function updatePendingStrip(
	containerEl: HTMLElement,
	pending: PendingBootstrap,
	callMeta?: PendingCallMeta,
): void {
	_currentMeta = callMeta;
	updatePendingStripContent(containerEl, pending, _currentMeta);
}

export function clearPendingStrip(containerEl: HTMLElement | null): void {
	stopTicker();
	_currentMeta = undefined;
	if (!containerEl) return;
	containerEl.classList.remove("dev-strip", "dev-pending-strip");
	containerEl.removeAttribute("data-strip");
	containerEl.replaceChildren();
}

export function __resetPendingStripForTests(): void {
	stopTicker();
	_currentMeta = undefined;
}
