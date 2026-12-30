import type { AiId } from "../game/types";

export function tryFocus(el: HTMLElement): void {
	try {
		el.focus();
	} catch {}
}

export function trySetCaret(input: HTMLInputElement, position: number): void {
	try {
		input.setSelectionRange(position, position);
	} catch {}
}

export function dropListenersByCloning<T extends Element>(
	doc: Document,
	selector: string,
): T | null {
	const el = doc.querySelector<T>(selector);
	if (!el) return null;
	const clone = el.cloneNode(true) as T;
	el.replaceWith(clone);
	return clone;
}

export function findPanel(doc: Document, aiId: AiId): HTMLElement | null {
	return doc.querySelector<HTMLElement>(`.ai-panel[data-ai="${aiId}"]`);
}

export function setHidden(
	doc: Document,
	selectors: readonly string[],
	hidden: boolean,
): void {
	for (const selector of selectors) {
		const el = doc.querySelector<HTMLElement>(selector);
		if (el) el.hidden = hidden;
	}
}

export function setOutput(
	doc: Document,
	selector: string,
	text: string | null,
): void {
	const el = doc.querySelector<HTMLElement>(selector);
	if (!el) return;
	el.textContent = text ?? "";
	el.hidden = text === null;
}

export function setCssVariable(
	el: HTMLElement,
	name: `--${string}`,
	value: string | null | undefined,
): void {
	if (value) el.style.setProperty(name, value);
	else el.style.removeProperty(name);
}

export function buildSpan(
	doc: Document,
	className: string,
	text: string,
): HTMLElement {
	const span = doc.createElement("span");
	span.className = className;
	span.textContent = text;
	return span;
}
