import type { AiId } from "./types.js";

const MENTION_SIGIL = "*";
const MENTION_PATTERN = /(?:^|\s)\*([A-Za-z0-9]+)/g;
const TRAILING_PUNCTUATION = /[.,!?;:]/;

interface MentionMatch {
	aiId: AiId;
	start: number;
	nameEnd: number;
	end: number;
}

export function findFirstMention(
	text: string,
	personaNamesToId: ReadonlyMap<string, AiId>,
): MentionMatch | null {
	for (const match of text.matchAll(MENTION_PATTERN)) {
		const mentionedName = match[1];
		if (!mentionedName) continue;
		const id = personaNamesToId.get(mentionedName.toLowerCase());
		if (id !== undefined) {
			const nameEnd = (match.index ?? 0) + match[0].length;
			const start = nameEnd - mentionedName.length - MENTION_SIGIL.length;
			const end = TRAILING_PUNCTUATION.test(text[nameEnd] ?? "")
				? nameEnd + 1
				: nameEnd;
			return { aiId: id, start, nameEnd, end };
		}
	}
	return null;
}

export function applyAddresseeChange({
	text,
	selectionStart,
	targetPersona,
	personaNamesToId,
	personas,
}: {
	text: string;
	selectionStart: number | null;
	targetPersona: AiId;
	personaNamesToId: ReadonlyMap<string, AiId>;
	personas: Record<AiId, { name: string }>;
}): { text: string; selectionStart: number } {
	const newName = personas[targetPersona]?.name ?? targetPersona;
	const newMention = `${MENTION_SIGIL}${newName}`;
	const mention = findFirstMention(text, personaNamesToId);

	if (mention === null) {
		const prefix = `${newMention} `;
		return {
			text: prefix + text,
			selectionStart: (selectionStart ?? 0) + prefix.length,
		};
	}

	const { start, nameEnd } = mention;
	const newText = text.slice(0, start) + newMention + text.slice(nameEnd);
	const newMentionEnd = start + newMention.length;

	let newCursor: number;
	if (selectionStart === null) {
		newCursor = newText.length;
	} else if (selectionStart <= start) {
		newCursor = selectionStart;
	} else if (selectionStart >= nameEnd) {
		newCursor = selectionStart + newMentionEnd - nameEnd;
	} else {
		newCursor = newMentionEnd;
	}
	return { text: newText, selectionStart: newCursor };
}

function mapPersonas<P, K, V>(
	personas: Record<AiId, P>,
	entryFor: (id: AiId, persona: P) => [K, V],
): Map<K, V> {
	return new Map(
		(Object.entries(personas) as [AiId, P][]).map(([id, persona]) =>
			entryFor(id, persona),
		),
	);
}

export function buildPersonaNameMap(
	personas: Record<AiId, { name: string }>,
): Map<string, AiId> {
	return mapPersonas(personas, (id, persona) => [
		persona.name.toLowerCase(),
		id,
	]);
}

export function buildPersonaColorMap(
	personas: Record<AiId, { color: string }>,
): Map<AiId, string> {
	return mapPersonas(personas, (id, persona) => [id, persona.color]);
}

export function buildPersonaDisplayNameMap(
	personas: Record<AiId, { name: string }>,
): Map<AiId, string> {
	return mapPersonas(personas, (id, persona) => [id, persona.name]);
}

export type MentionSegment =
	| { kind: "text"; text: string }
	| { kind: "mention"; text: string; color: string | undefined };

function escapeRegExp(literal: string): string {
	return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildMentionRegex(
	personas: Record<string, { name: string }>,
): RegExp | null {
	const names = Object.values(personas)
		.map((p) => p.name)
		.filter((n) => n.length > 0);
	if (names.length === 0) return null;
	const optionalStarThenWholeName = `\\*?\\b(?:${names.map(escapeRegExp).join("|")})\\b`;
	return new RegExp(optionalStarThenWholeName, "gi");
}

export function splitMentionSegments(
	text: string,
	personas: Record<string, { name: string; color?: string }>,
): MentionSegment[] {
	const segments: MentionSegment[] = [];
	const pushText = (chunk: string): void => {
		if (chunk) segments.push({ kind: "text", text: chunk });
	};
	const mentionRegex = buildMentionRegex(personas);
	if (!mentionRegex) {
		pushText(text);
		return segments;
	}
	const personaList = Object.values(personas);
	let lastIdx = 0;
	for (const match of text.matchAll(mentionRegex)) {
		const matchText = match[0];
		const matchIdx = match.index ?? 0;
		pushText(text.slice(lastIdx, matchIdx));
		const baseName = matchText.startsWith(MENTION_SIGIL)
			? matchText.slice(MENTION_SIGIL.length)
			: matchText;
		const persona = personaList.find(
			(p) => p.name.toLowerCase() === baseName.toLowerCase(),
		);
		segments.push({ kind: "mention", text: matchText, color: persona?.color });
		lastIdx = matchIdx + matchText.length;
	}
	pushText(text.slice(lastIdx));
	return segments;
}
