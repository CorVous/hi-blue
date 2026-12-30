import type { BootstrapOpts } from "../game/bootstrap.js";
import {
	getPendingBootstrap,
	type PendingBootstrap,
	startBootstrap,
} from "../game/pending-bootstrap.js";
import { getSpikeRng, setSpikeSeed } from "../game/spike-seed.js";
import { CapHitError } from "../llm-client.js";
import { type RenderOpts, renderApp } from "../render-app.js";
import {
	type ReasonMessages,
	renderReasonBanner,
	VERSION_MISMATCH_MESSAGE,
} from "./archived-build-link.js";
import { setHidden, setOutput, tryFocus, trySetCaret } from "./dom.js";
import { setCapHitHidden, showRouteScreen } from "./route-screens.js";
import { withUpstreamMessage } from "./status-text.js";

const PERSISTENCE_WARNING_MESSAGES: ReasonMessages = {
	broken:
		"Saved game data was unreadable and has been discarded. Starting a new game.",
	"version-mismatch": VERSION_MISMATCH_MESSAGE,
	"legacy-save-discarded":
		"Saved game data from an older format has been discarded. Starting a new game.",
	stuck:
		"Game initialization took too long and was cancelled. Starting a new game.",
};

const ACCEPTED_PASSWORD = "password";
const ENGAGEMENT_CLAUSES_ON = "1";
const ACTION_PROFILES_OFF = "0";

const DIAL_START_DELAY_MS = 280;
const DIAL_CHAR_MS_INDENTED_LINE = 8;
const DIAL_CHAR_MS = 18;
const DIAL_PAUSE_AFTER_RINGING_MS = 360;
const DIAL_PAUSE_AFTER_LINE_MS = 140;
const REVEAL_LOGIN_AFTER_DIAL_MS = 220;
const UPTIME_REFRESH_MS = 60_000;

const CHAR_WIDTH_PROBE_LENGTH = 200;
const FALLBACK_CHAR_WIDTH_PX = 8;
const MIN_LANDSCAPE_COLS = 40;

const TYPING_CURSOR_HTML = '<span class="blinkonly">▍</span>';

interface DialLine {
	typed: string;
	statusHtml: string;
}

const DIAL_LINES: readonly DialLine[] = [
	{
		typed: "> initializing modem ........................... ",
		statusHtml: '<span class="ok">ok</span>',
	},
	{ typed: "> ATZ\n  OK\n", statusHtml: "" },
	{
		typed: "> ATDT 1-5555-HI-BLUE .......................... ",
		statusHtml: '<span class="hot">dialing</span>',
	},
	{ typed: "  ringing... ringing... ringing...\n", statusHtml: "" },
	{ typed: "  CONNECT 56000/ARQ/V90/LAPM/V42BIS\n", statusHtml: "" },
	{
		typed: "> negotiating telnet IAC ....................... ",
		statusHtml: '<span class="ok">ok</span>',
	},
	{
		typed: "> requesting ANSI/BBS terminal ................. ",
		statusHtml: '<span class="ok">ok</span>',
	},
	{
		typed: "> hi-blue.bbs · node 01/01 ..................... ",
		statusHtml: '<span class="ok">connected</span>\n\n',
	},
];

function dialLineHtml({ typed, statusHtml }: DialLine): string {
	const endsLine = typed.endsWith("\n") || statusHtml.includes("\n");
	return `${typed}${statusHtml}${endsLine ? "" : "\n"}`;
}

function renderDialTranscriptHtml(): string {
	return DIAL_LINES.map(dialLineHtml).join("");
}

function prefersReducedMotion(): boolean {
	try {
		return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	} catch {
		return false;
	}
}

function setTimeoutUnlessAborted(
	signal: AbortSignal,
	callback: () => void,
	delayMs: number,
): void {
	setTimeout(() => {
		if (!signal.aborted) callback();
	}, delayMs);
}

function typeDialUp(
	dialEl: HTMLElement,
	signal: AbortSignal,
	onDone: () => void,
): void {
	let finishedLinesHtml = "";
	let lineIdx = 0;

	const typeNextLine = () => {
		const line = DIAL_LINES[lineIdx++];
		if (!line) {
			dialEl.innerHTML = finishedLinesHtml;
			onDone();
			return;
		}
		const { typed } = line;
		const charDelayMs = typed.startsWith("  ")
			? DIAL_CHAR_MS_INDENTED_LINE
			: DIAL_CHAR_MS;
		let typedChars = 0;
		const typeNextChar = () => {
			if (typedChars < typed.length) {
				typedChars++;
				dialEl.innerHTML = `${finishedLinesHtml}${typed.slice(0, typedChars)}${TYPING_CURSOR_HTML}`;
				setTimeoutUnlessAborted(signal, typeNextChar, charDelayMs);
				return;
			}
			finishedLinesHtml += dialLineHtml(line);
			dialEl.innerHTML = `${finishedLinesHtml}${TYPING_CURSOR_HTML}`;
			const pauseMs = typed.includes("ringing")
				? DIAL_PAUSE_AFTER_RINGING_MS
				: DIAL_PAUSE_AFTER_LINE_MS;
			setTimeoutUnlessAborted(signal, typeNextLine, pauseMs);
		};
		typeNextChar();
	};
	setTimeoutUnlessAborted(signal, typeNextLine, DIAL_START_DELAY_MS);
}

const LANDSCAPE_VARIANTS: ReadonlyArray<readonly [string, string, string]> = [
	["       ╱╲         ", "      ╱  ╲   ╱╲   ", "─────╱    ╲─╱  ╲──"],
	["                  ", "   ╱╲      ╱╲     ", "──╱  ╲────╱  ╲────"],
	["        ╱╲        ", "   ╱╲  ╱  ╲       ", "──╱  ╲╱    ╲──────"],
	["     ╱╲           ", "    ╱  ╲  ╱╲   ╱╲ ", "───╱    ╲╱  ╲─╱  ╲"],
	["                  ", "    ╱╲    ╱╲  ╱╲  ", "───╱  ╲──╱  ╲╱  ╲─"],
	["        ╱╲        ", "       ╱  ╲       ", "──────╱    ╲──────"],
];
const LANDSCAPE_ORDER = [0, 3, 1, 5, 2, 4, 0, 2, 5, 1, 3, 4];

const SKY_GLYPHS = [".", "*", ".", "*", ".", "*", "."];

function measureCharWidth(el: HTMLElement): number {
	const doc = el.ownerDocument;
	const probe = doc.createElement("span");
	const { fontFamily, fontSize, fontWeight } = getComputedStyle(el);
	Object.assign(probe.style, {
		fontFamily,
		fontSize,
		fontWeight,
		position: "absolute",
		visibility: "hidden",
		whiteSpace: "pre",
	});
	probe.textContent = "─".repeat(CHAR_WIDTH_PROBE_LENGTH);
	doc.body.appendChild(probe);
	const { width } = probe.getBoundingClientRect();
	probe.remove();
	return width / CHAR_WIDTH_PROBE_LENGTH || FALLBACK_CHAR_WIDTH_PX;
}

function skyLine(cols: number): string {
	const sky = Array<string>(cols).fill(" ");
	sky[0] = "◯";
	SKY_GLYPHS.forEach((glyph, i) => {
		const pos = Math.floor(((i + 1) * cols) / (SKY_GLYPHS.length + 1));
		if (pos > 2 && pos < cols - 1) sky[pos] = glyph;
	});
	return sky.join("");
}

function mountainLine(rowIdx: 0 | 1 | 2, cols: number): string {
	const pattern = LANDSCAPE_ORDER.map(
		(variantIdx) => LANDSCAPE_VARIANTS[variantIdx]?.[rowIdx] ?? "",
	).join("");
	return pattern.repeat(Math.ceil(cols / pattern.length)).slice(0, cols);
}

function paintLandscape(keyart: HTMLElement): void {
	if (keyart.offsetParent === null) return;
	const cols = Math.max(
		MIN_LANDSCAPE_COLS,
		Math.floor(keyart.clientWidth / measureCharWidth(keyart)) - 1,
	);
	keyart.textContent = [
		"─".repeat(cols),
		skyLine(cols),
		mountainLine(0, cols),
		mountainLine(1, cols),
		mountainLine(2, cols),
	].join("\n");
}

function attachPasswordMask(pwEl: HTMLInputElement, signal: AbortSignal): void {
	pwEl.addEventListener(
		"input",
		() => {
			const prev = pwEl.dataset.real || "";
			const shown = pwEl.value;
			let real = "";
			for (let i = 0; i < shown.length; i++) {
				real += shown[i] === "*" ? prev[i] || "" : shown[i];
			}
			pwEl.dataset.real = real;
			const caret = pwEl.selectionStart;
			pwEl.value = "*".repeat(real.length);
			if (caret !== null) trySetCaret(pwEl, caret);
		},
		{ signal },
	);
}

let _connectSubmitInFlight = false;
let _previousRender: AbortController | undefined;

function abortPreviousRender(): AbortSignal {
	_previousRender?.abort();
	_previousRender = new AbortController();
	return _previousRender.signal;
}

function formatUptime(elapsedMs: number): string {
	const safe = Math.max(0, Math.floor(elapsedMs / 1000));
	const days = Math.floor(safe / 86400);
	const hours = Math.floor((safe % 86400) / 3600);
	const minutes = Math.floor((safe % 3600) / 60);
	const pad = (n: number) => n.toString().padStart(2, "0");
	return `${days}d ${pad(hours)}h ${pad(minutes)}m`;
}

function startUptimeClock(doc: Document, signal: AbortSignal): void {
	const uptimeEl = doc.querySelector<HTMLElement>("#login-uptime");
	if (!uptimeEl || __COMMIT_TIMESTAMP_MS__ <= 0) return;
	const paintUptime = () => {
		uptimeEl.textContent = formatUptime(Date.now() - __COMMIT_TIMESTAMP_MS__);
	};
	paintUptime();
	const uptimeInterval = setInterval(paintUptime, UPTIME_REFRESH_MS);
	signal.addEventListener("abort", () => clearInterval(uptimeInterval));
}

function clearPassword(pwEl: HTMLInputElement): void {
	pwEl.value = "";
	pwEl.dataset.real = "";
}

function readBootstrapOpts(searchParams: URLSearchParams): BootstrapOpts {
	const seed = Number(searchParams.get("seed") ?? Number.NaN);
	if (Number.isFinite(seed)) setSpikeSeed(seed | 0);
	const personasRng = getSpikeRng("personas");
	const contentPackRng = getSpikeRng("contentPack");
	return {
		...(personasRng && contentPackRng ? { personasRng, contentPackRng } : {}),
		engagementClauses:
			searchParams.get("engagementClauses") === ENGAGEMENT_CLAUSES_ON,
		actionProfiles: searchParams.get("actionProfiles") !== ACTION_PROFILES_OFF,
	};
}

function hideBootstrapError(doc: Document): void {
	setHidden(doc, ["#start-bootstrap-error"], true);
}

function reportGenerationFailure(
	doc: Document,
	bootstrap: PendingBootstrap,
	err: unknown,
): void {
	const superseded = getPendingBootstrap() !== bootstrap;
	const startVisible =
		doc.querySelector<HTMLElement>("#start-screen")?.hidden === false;
	if (superseded || !startVisible) return;
	if (err instanceof CapHitError) {
		setCapHitHidden(doc, false);
		setHidden(doc, ["#start-screen"], true);
		return;
	}
	setOutput(
		doc,
		"#start-bootstrap-error-text",
		withUpstreamMessage("> the daemons failed to wake", err),
	);
	setHidden(doc, ["#start-bootstrap-error"], false);
}

async function watchGeneration(
	doc: Document,
	bootstrap: PendingBootstrap,
): Promise<void> {
	try {
		await Promise.all([
			bootstrap.personasPromise,
			bootstrap.contentPacksPromise,
		]);
	} catch (err) {
		reportGenerationFailure(doc, bootstrap, err);
		throw err;
	}
}

function restartFailedGeneration(doc: Document, opts: BootstrapOpts): void {
	hideBootstrapError(doc);
	watchGeneration(doc, startBootstrap(opts)).catch((err: unknown) => {
		console.error("[start] generation failed", err);
	});
}

export function renderStart(
	root: HTMLElement,
	opts?: RenderOpts,
): Promise<void> {
	const doc = root.ownerDocument;
	showRouteScreen(doc, "start");
	renderReasonBanner(
		doc.querySelector<HTMLElement>("#persistence-warning"),
		opts,
		PERSISTENCE_WARNING_MESSAGES,
	);

	const beginBtn = doc.querySelector<HTMLButtonElement>("#begin");
	if (!beginBtn) return Promise.resolve();

	const signal = abortPreviousRender();
	const searchParams = new URLSearchParams(location.search);
	const bootstrapOpts = readBootstrapOpts(searchParams);
	const dialEl = doc.querySelector<HTMLElement>("#dial");
	const pwEl = doc.querySelector<HTMLInputElement>("#password");

	_connectSubmitInFlight = false;
	beginBtn.disabled = true;
	if (pwEl) {
		clearPassword(pwEl);
		pwEl.disabled = false;
	}
	setOutput(doc, "#login-error", null);
	hideBootstrapError(doc);
	dialEl?.replaceChildren();
	doc.querySelector("#login-postlog")?.replaceChildren();

	const revealLogin = () => {
		const revealEl = doc.querySelector<HTMLElement>("#login-reveal");
		if (!revealEl) return;
		revealEl.hidden = false;
		beginBtn.disabled = false;
		startUptimeClock(doc, signal);
		const keyartEl = doc.querySelector<HTMLElement>("#login-keyart");
		if (keyartEl) {
			paintLandscape(keyartEl);
			window.addEventListener("resize", () => paintLandscape(keyartEl), {
				signal,
			});
		}
		if (pwEl) {
			attachPasswordMask(pwEl, signal);
			tryFocus(pwEl);
		}
	};

	const skipAnimation =
		searchParams.get("skipDialup") === "1" || prefersReducedMotion();
	if (dialEl && !skipAnimation) {
		typeDialUp(dialEl, signal, () =>
			setTimeoutUnlessAborted(signal, revealLogin, REVEAL_LOGIN_AFTER_DIAL_MS),
		);
	} else {
		if (dialEl) dialEl.innerHTML = renderDialTranscriptHtml();
		revealLogin();
	}

	const handleSubmit = (e: Event) => {
		e.preventDefault();
		if (beginBtn.disabled || _connectSubmitInFlight) return;
		if (pwEl?.dataset.real !== ACCEPTED_PASSWORD) {
			setOutput(doc, "#login-error", "> access denied — invalid credentials");
			if (pwEl) {
				clearPassword(pwEl);
				tryFocus(pwEl);
			}
			return;
		}
		_connectSubmitInFlight = true;
		beginBtn.disabled = true;
		pwEl.disabled = true;
		setOutput(doc, "#login-error", null);
		if (getPendingBootstrap()?.status === "failed") {
			restartFailedGeneration(doc, bootstrapOpts);
		}
		renderApp(root);
	};
	doc
		.querySelector("#login-form")
		?.addEventListener("submit", handleSubmit, { signal });
	beginBtn.addEventListener("click", handleSubmit, { signal });
	doc
		.querySelector("#start-bootstrap-retry")
		?.addEventListener(
			"click",
			() => restartFailedGeneration(doc, bootstrapOpts),
			{ signal },
		);

	const current = getPendingBootstrap();
	if (current?.status === "failed") {
		reportGenerationFailure(doc, current, current.error);
		return Promise.reject(current.error);
	}
	return watchGeneration(doc, startBootstrap(bootstrapOpts));
}
