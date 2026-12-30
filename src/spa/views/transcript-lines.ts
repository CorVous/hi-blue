import {
	type MentionSegment,
	splitMentionSegments,
} from "../game/mention-parser.js";
import type { AiId, AiPersona, ConversationEntry } from "../game/types";
import { buildSpan, setCssVariable } from "./dom.js";

export const PLAYER_ID = "blue";

export type MessageEntry = Extract<ConversationEntry, { kind: "message" }>;

export function transcriptMessageLine(
	doc: Document,
	entry: Pick<MessageEntry, "from" | "content">,
	aiId: AiId,
	personas: Record<AiId, AiPersona>,
): HTMLElement {
	const lineEl = doc.createElement("div");
	lineEl.className = "msg-line";
	if (entry.from === PLAYER_ID) {
		appendMentionAwareText(lineEl, `> ${entry.content}\n`, personas, "msg-you");
		return lineEl;
	}
	const persona = personas[aiId];
	const prefixEl = buildSpan(
		doc,
		"msg-prefix",
		`> *${(persona?.name ?? aiId).toLowerCase()} `,
	);
	setCssVariable(prefixEl, "--prefix-color", persona?.color);
	lineEl.appendChild(prefixEl);
	appendMentionAwareText(lineEl, `${entry.content}\n`, personas);
	return lineEl;
}

function appendMentionAwareText(
	parent: HTMLElement,
	text: string,
	personas: Record<AiId, AiPersona>,
	nonMentionClass?: string,
): void {
	for (const segment of splitMentionSegments(text, personas)) {
		parent.append(
			mentionSegmentNode(parent.ownerDocument, segment, nonMentionClass),
		);
	}
}

function mentionSegmentNode(
	doc: Document,
	segment: MentionSegment,
	nonMentionClass: string | undefined,
): Node | string {
	if (segment.kind === "text") {
		return nonMentionClass
			? buildSpan(doc, nonMentionClass, segment.text)
			: segment.text;
	}
	const span = buildSpan(doc, "msg-mention", segment.text);
	setCssVariable(span, "--mention-color", segment.color);
	return span;
}
