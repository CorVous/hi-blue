import { vi } from "vitest";
import indexHtml from "../../index.html?raw";

const INDEX_BODY_HTML = new DOMParser().parseFromString(indexHtml, "text/html")
	.body.innerHTML;

export function mountIndexPage(): void {
	vi.stubGlobal("__COMMIT_SHA__", "test");
	vi.stubGlobal("__COMMIT_TIMESTAMP_MS__", 0);
	document.body.innerHTML = INDEX_BODY_HTML;
}

export function getEl<T extends HTMLElement = HTMLElement>(
	selector: string,
): T {
	const el = document.querySelector<T>(selector);
	if (!el) throw new Error(`Element not found: ${selector}`);
	return el;
}

export function getMain(): HTMLElement {
	return getEl("main");
}

export function setSearch(query: string): void {
	window.history.replaceState({}, "", `/?${query}`);
}
