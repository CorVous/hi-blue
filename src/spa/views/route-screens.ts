import type { View } from "../current-view.js";
import { setHidden } from "./dom.js";

const SCREENS_BY_VIEW: Record<View, readonly string[]> = {
	start: ["#start-screen"],
	game: ["#panels", "#composer"],
	sessions: ["#sessions-screen"],
};

const GLOBAL_CHROME = ["#stage > header", "#topinfo", "#banner"];

export function showRouteScreen(doc: Document, shown: View): void {
	for (const view of Object.keys(SCREENS_BY_VIEW) as View[]) {
		setHidden(doc, SCREENS_BY_VIEW[view], view !== shown);
	}
	setHidden(doc, ["#endgame"], true);
	setBootstrapRecoveryHidden(doc, true);
	setHidden(doc, GLOBAL_CHROME, shown === "start");
}

export function setGameSurfaceHidden(doc: Document, hidden: boolean): void {
	setHidden(doc, SCREENS_BY_VIEW.game, hidden);
}

export function setCapHitHidden(doc: Document, hidden: boolean): void {
	setHidden(doc, ["#cap-hit"], hidden);
}

export function setBootstrapRecoveryHidden(
	doc: Document,
	hidden: boolean,
): void {
	setHidden(doc, ["#bootstrap-recovery"], hidden);
}
