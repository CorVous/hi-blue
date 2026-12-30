import type { AiPersona } from "./game/types";
import { buildSpan } from "./views/dom.js";

const RELEASE_VERSION: string | null =
	typeof __RELEASE_VERSION__ !== "undefined" ? __RELEASE_VERSION__ : null;
const LATEST_RELEASE_VERSION: string | null =
	typeof __LATEST_RELEASE_VERSION__ !== "undefined"
		? __LATEST_RELEASE_VERSION__
		: null;
const PKG_VERSION: string =
	typeof __VERSION__ !== "undefined" ? __VERSION__ : "0.0.0";
const COMMIT_SHA: string =
	typeof __COMMIT_SHA__ !== "undefined" ? __COMMIT_SHA__ : "unknown";

const VERSION_SUFFIX: string = RELEASE_VERSION
	? `   bbs terminal · v${RELEASE_VERSION} `
	: `   bbs terminal · v${LATEST_RELEASE_VERSION ?? PKG_VERSION} · 0x${COMMIT_SHA} `;

type BannerRow = readonly [
	amberPrefix: string,
	blueLetters: string,
	amberSuffix: string,
];

const BANNER_ROWS: ReadonlyArray<BannerRow> = [
	["   ██╗  ██╗██╗      ", "██████╗ ██╗     ██╗   ██╗███████╗", ""],
	["   ██║  ██║██║      ", "██╔══██╗██║     ██║   ██║██╔════╝", ""],
	["   ███████║██║█████╗", "██████╔╝██║     ██║   ██║█████╗  ", ""],
	["   ██╔══██║██║╚════╝", "██╔══██╗██║     ██║   ██║██╔══╝  ", ""],
	["   ██║  ██║██║      ", "██████╔╝███████╗╚██████╔╝███████╗", VERSION_SUFFIX],
	["   ╚═╝  ╚═╝╚═╝      ", "╚═════╝ ╚══════╝ ╚═════╝ ╚══════╝", ""],
];

const BANNER: string = (() => {
	const len = (s: string): number => [...s].length;
	const lineLen = (row: BannerRow): number =>
		len(row[0]) + len(row[1]) + len(row[2]);
	const w = Math.max(...BANNER_ROWS.map(lineLen));
	const top = ` ╔${"═".repeat(w + 2)}╗`;
	const bot = ` ╚${"═".repeat(w + 2)}╝`;
	const side = `<span class="banner-side">║</span>`;
	const body = BANNER_ROWS.map((row) => {
		const [amberPrefix, blueLetters, amberSuffix] = row;
		const pad = " ".repeat(w - lineLen(row));
		return ` ${side} ${amberPrefix}<span class="banner-blue">${blueLetters}</span>${amberSuffix}${pad} ${side}`;
	});
	return [top, ...body, bot].join("\n");
})();

const PANEL_BORDER_GLYPHS: Record<string, string> = {
	".brow-fill-thin": "─".repeat(400),
	".brow-fill-heavy": "═".repeat(400),
	".side-thin": "│\n".repeat(200),
	".side-heavy": "║\n".repeat(200),
};

export function initPanelChrome(panel: HTMLElement, persona: AiPersona): void {
	const textBySelector = {
		".panel-name": `*${persona.name}`,
		...PANEL_BORDER_GLYPHS,
	};
	for (const [selector, text] of Object.entries(textBySelector)) {
		for (const el of panel.querySelectorAll(selector)) el.textContent = text;
	}

	const transcript = panel.querySelector<HTMLElement>(".transcript");
	if (transcript) transcript.dataset.transcript = persona.id;
}

export interface TopInfoInputs {
	sessionId: string;
	epoch: number;
	turn: number;
}

function twoDigits(n: number): string {
	return String(n).padStart(2, "0");
}

function topInfoDesktopText({ sessionId, epoch, turn }: TopInfoInputs): string {
	return `SESSION ${sessionId} · EPOCH ${twoDigits(epoch)} · TURN ${turn}`;
}

function topInfoMobileText({ sessionId, epoch, turn }: TopInfoInputs): string {
	return `${sessionId} · EPC ${twoDigits(epoch)} · TRN ${turn}`;
}

export type LoadState =
	| "loading-daemons"
	| "generating-room"
	| "stable"
	| "unstable";

interface ConnectionStatus {
	desktop: string;
	mobile: string;
	cls: "err" | "warn" | "ok";
}

const CONNECTION_STATUS: Record<LoadState, ConnectionStatus> = {
	"loading-daemons": {
		desktop: "● loading daemons",
		mobile: "● loading",
		cls: "err",
	},
	"generating-room": {
		desktop: "● generating room",
		mobile: "● generating",
		cls: "warn",
	},
	stable: { desktop: "● connection stable", mobile: "● stable", cls: "ok" },
	unstable: {
		desktop: "● connection unstable",
		mobile: "● unstable",
		cls: "warn",
	},
};

export function paintBanner(doc: Document): void {
	const el = doc.querySelector<HTMLElement>("#banner");
	if (el && !el.innerHTML) el.innerHTML = BANNER;
}

export function paintTopInfo(
	doc: Document,
	inputs: TopInfoInputs,
	state: LoadState,
): void {
	const { cls, desktop } = CONNECTION_STATUS[state];
	const left = doc.querySelector("#topinfo-left");
	const mobile = doc.querySelector("#topinfo-mobile");
	if (left) left.textContent = topInfoDesktopText(inputs);
	doc
		.querySelector("#topinfo-right")
		?.replaceChildren(buildSpan(doc, cls, desktop));
	if (mobile) mobile.textContent = topInfoMobileText(inputs);
}

export function paintMobileConnectionStatus(
	doc: Document,
	state: LoadState,
): void {
	const { cls, mobile } = CONNECTION_STATUS[state];
	doc
		.querySelector("#topinfo-mobile-status")
		?.replaceChildren(buildSpan(doc, cls, ` ${mobile}`));
}
