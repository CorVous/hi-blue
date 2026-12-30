import { expect, type Page } from "@playwright/test";
import {
	pickerOkSessionFiles,
	pickerOkSessionSeedScript,
	storageSeedScript,
} from "./picker-seeds.js";
import {
	ACTIVE_SESSION_KEY,
	OPENROUTER_KEY_STORAGE_KEY,
	SESSIONS_PREFIX,
	sessionDir,
	sessionFileKey,
	sessionStorageItems,
} from "./storage-keys.js";

const SEEDED_SESSION_SAVED_AT = "2025-02-01T10:00:00.000Z";

export const TEST_OPENROUTER_KEY = "sk-or-test-key";

export function readStorageItem(
	page: Page,
	key: string,
): Promise<string | null> {
	return page.evaluate((storageKey) => localStorage.getItem(storageKey), key);
}

export function writeStorageItems(
	page: Page,
	items: Record<string, string>,
): Promise<void> {
	return page.evaluate((entries) => {
		for (const [key, value] of Object.entries(entries)) {
			localStorage.setItem(key, value);
		}
	}, items);
}

export async function writeStorageItemsOnInit(
	page: Page,
	items: Record<string, string>,
): Promise<void> {
	await page.addInitScript({ content: storageSeedScript(items) });
}

export function storeOpenRouterKeyOnInit(page: Page): Promise<void> {
	return writeStorageItemsOnInit(page, {
		[OPENROUTER_KEY_STORAGE_KEY]: TEST_OPENROUTER_KEY,
	});
}

function readStorageUnder(
	page: Page,
	prefix: string,
): Promise<Record<string, string>> {
	return page.evaluate(
		(storagePrefix) =>
			Object.fromEntries(
				Object.entries(localStorage)
					.filter(([key]) => key.startsWith(storagePrefix))
					.map(([key, value]) => [key.slice(storagePrefix.length), value]),
			),
		prefix,
	);
}

export function activeSessionId(page: Page): Promise<string | null> {
	return readStorageItem(page, ACTIVE_SESSION_KEY);
}

export async function requireActiveSessionId(page: Page): Promise<string> {
	const id = await activeSessionId(page);
	if (id === null) throw new Error("e2e: no active session");
	return id;
}

export async function listSessionIds(
	page: Page,
	prefix: string = SESSIONS_PREFIX,
): Promise<string[]> {
	const paths = Object.keys(await readStorageUnder(page, prefix));
	const ids = paths.map((path) => path.split("/")[0] ?? "").filter(Boolean);
	return [...new Set(ids)].sort();
}

export function readSessionFiles(
	page: Page,
	sessionId: string,
): Promise<Record<string, string>> {
	return readStorageUnder(page, sessionDir(sessionId));
}

export async function readStoredDaemonLogs(
	page: Page,
	sessionId: string,
): Promise<string> {
	return Object.entries(await readSessionFiles(page, sessionId))
		.filter(([fileName]) => fileName.endsWith(".txt"))
		.map(([, content]) => content)
		.join("\n");
}

export async function readSessionMeta(
	page: Page,
	sessionId: string,
): Promise<{ round: number; epoch: number } | null> {
	const raw = await readStorageItem(
		page,
		sessionFileKey(sessionId, "meta.json"),
	);
	return raw === null ? null : JSON.parse(raw);
}

export async function waitForRound(
	page: Page,
	sessionId: string,
	minimumRound: number,
	timeoutMs = 30_000,
): Promise<void> {
	await expect
		.poll(async () => (await readSessionMeta(page, sessionId))?.round ?? 0, {
			timeout: timeoutMs,
		})
		.toBeGreaterThanOrEqual(minimumRound);
}

export function seedOkSession(page: Page, sessionId: string): Promise<void> {
	return writeStorageItems(
		page,
		sessionStorageItems(
			sessionId,
			pickerOkSessionFiles(SEEDED_SESSION_SAVED_AT),
		),
	);
}

export async function seedOkSessionOnInit(
	page: Page,
	sessionId: string,
	lastSavedAt: string = SEEDED_SESSION_SAVED_AT,
): Promise<void> {
	await page.addInitScript({
		content: pickerOkSessionSeedScript(sessionId, lastSavedAt),
	});
}
