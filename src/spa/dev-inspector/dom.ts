export function findField(
	containerEl: Element,
	field: string,
): HTMLElement | null {
	return containerEl.querySelector<HTMLElement>(`[data-field="${field}"]`);
}

export function createDetails(
	doc: Document,
	className: string,
	summaryText: string,
): HTMLDetailsElement {
	const details = doc.createElement("details");
	details.className = className;
	const summary = doc.createElement("summary");
	summary.textContent = summaryText;
	details.appendChild(summary);
	return details;
}

export function setOptionalAttribute(
	el: Element,
	name: string,
	value: string | undefined,
): void {
	if (value) el.setAttribute(name, value);
	else el.removeAttribute(name);
}
