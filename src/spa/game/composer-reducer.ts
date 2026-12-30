import { findFirstMention } from "./mention-parser.js";
import type { AiId } from "./types.js";

export interface ComposerInput {
	text: string;
	lockouts: ReadonlyMap<AiId, boolean>;
	personaNamesToId: ReadonlyMap<string, AiId>;
	personaColors: ReadonlyMap<AiId, string>;
	personaDisplayNames: ReadonlyMap<AiId, string>;
}

export interface ComposerState {
	addressee: AiId | null;
	sendEnabled: boolean;
	borderColor: string | null;
	panelHighlight: AiId | null;
	mentionHighlight: { start: number; end: number; color: string } | null;
	lockoutError: string | null;
	lockedPanels: ReadonlySet<AiId>;
}

export function deriveComposerState({
	text,
	lockouts,
	personaNamesToId,
	personaColors,
	personaDisplayNames,
}: ComposerInput): ComposerState {
	const lockedPanels = new Set<AiId>();
	for (const [aiId, locked] of lockouts) {
		if (locked) lockedPanels.add(aiId);
	}

	const mention = findFirstMention(text, personaNamesToId);
	if (mention === null) {
		return {
			addressee: null,
			sendEnabled: false,
			borderColor: null,
			panelHighlight: null,
			mentionHighlight: null,
			lockoutError: null,
			lockedPanels,
		};
	}

	const { aiId: addressee, start, nameEnd, end } = mention;
	const bodyAfterMention = (text.slice(0, start) + text.slice(end)).trim();
	const isAddresseeLocked = lockedPanels.has(addressee);
	const displayName = personaDisplayNames.get(addressee);
	const color = personaColors.get(addressee) ?? null;

	return {
		addressee,
		sendEnabled: !isAddresseeLocked && bodyAfterMention.length > 0,
		borderColor: color,
		panelHighlight: addressee,
		mentionHighlight: color !== null ? { start, end: nameEnd, color } : null,
		lockoutError:
			isAddresseeLocked && displayName !== undefined
				? `${displayName} isn't reading right now`
				: null,
		lockedPanels,
	};
}
