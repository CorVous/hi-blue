import { lookupArchiveVersion } from "../persistence/archive-map.js";
import type { RenderOpts, RenderReason } from "../render-app.js";

export const VERSION_MISMATCH_MESSAGE =
	"Saved game data is from an older version of hi-blue and cannot be loaded by this build. It has been kept — start a new game, or remove it from your Sessions list.";

export type ReasonMessages = Partial<Record<RenderReason, string>>;

export function buildArchivedBuildLink(
	doc: Document,
	archivedVersion: string,
): HTMLAnchorElement {
	const link = doc.createElement("a");
	link.href = `./v/${archivedVersion}/`;
	link.textContent = `v${archivedVersion} →`;
	return link;
}

export function renderReasonBanner(
	bannerEl: HTMLElement | null,
	opts: RenderOpts | undefined,
	messages: ReasonMessages,
): void {
	if (!bannerEl) return;
	const reason = opts?.reason ?? null;
	const message = reason === null ? undefined : messages[reason];
	bannerEl.hidden = !message;
	bannerEl.textContent = message ?? "";
	if (reason !== "version-mismatch") return;
	const archivedVersion = lookupArchiveVersion(opts?.schemaVersion);
	if (archivedVersion === null) return;
	bannerEl.replaceChildren(
		"Your saved Session is from an older version of hi-blue. Continue it in ",
		buildArchivedBuildLink(bannerEl.ownerDocument, archivedVersion),
		", or start a new Session below.",
	);
}
