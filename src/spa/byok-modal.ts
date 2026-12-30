import { OPENROUTER_API_URL } from "../model.js";
import { isDevHost } from "./dev-host.js";
import {
	OPENROUTER_KEY_STORAGE_KEY,
	readStoredByokKey,
} from "./openrouter-key.js";

const LOCALSTORAGE_META_KEY = "openrouter_key_meta";

export type ValidationResult =
	| { kind: "validated" }
	| { kind: "rejected-401" }
	| { kind: "rejected-402" }
	| { kind: "rejected-other"; status: number }
	| { kind: "network-or-5xx"; status: number | null };

type KeyMeta = {
	validatedAt: string;
	status: "validated" | "unverified";
	keySuffix: string;
};

export const KEY_VALIDATION_TIMEOUT_MS = 15_000;

export async function validateOpenRouterKey(
	key: string,
	fetchImpl: typeof fetch = fetch,
	timeoutMs: number = KEY_VALIDATION_TIMEOUT_MS,
): Promise<ValidationResult> {
	const abortController = new AbortController();
	const abortTimer = setTimeout(() => abortController.abort(), timeoutMs);
	try {
		return await requestKeyValidation(key, fetchImpl, abortController.signal);
	} finally {
		clearTimeout(abortTimer);
	}
}

async function requestKeyValidation(
	key: string,
	fetchImpl: typeof fetch,
	signal: AbortSignal,
): Promise<ValidationResult> {
	let response: Response;
	try {
		response = await fetchImpl(`${OPENROUTER_API_URL}/auth/key`, {
			headers: { Authorization: `Bearer ${key}` },
			signal,
		});
	} catch {
		return { kind: "network-or-5xx", status: null };
	}

	if (response.status === 401) return { kind: "rejected-401" };
	if (response.status === 402) return { kind: "rejected-402" };
	if (response.status >= 500) {
		return { kind: "network-or-5xx", status: response.status };
	}
	if (response.status >= 400) {
		return { kind: "rejected-other", status: response.status };
	}

	const keyInfo = await readAuthKeyInfoOrNull(response);
	if (signal.aborted) return { kind: "network-or-5xx", status: null };
	if (keyInfo !== null && hasReachedSpendLimit(keyInfo)) {
		return { kind: "rejected-402" };
	}
	return { kind: "validated" };
}

type AuthKeyInfo = { data?: { usage?: number; limit?: number } };

async function readAuthKeyInfoOrNull(
	authKeyResponse: Response,
): Promise<AuthKeyInfo | null> {
	try {
		return (await authKeyResponse.json()) as AuthKeyInfo | null;
	} catch {
		return null;
	}
}

function hasReachedSpendLimit(keyInfo: AuthKeyInfo): boolean {
	const usage = keyInfo.data?.usage;
	const limit = keyInfo.data?.limit;
	return (
		typeof usage === "number" && typeof limit === "number" && usage >= limit
	);
}

function readKey(): string | null {
	return readStoredByokKey() || null;
}

export function readMeta(): KeyMeta | null {
	try {
		const raw = localStorage.getItem(LOCALSTORAGE_META_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as unknown;
		if (
			parsed !== null &&
			typeof parsed === "object" &&
			"validatedAt" in parsed &&
			"status" in parsed &&
			"keySuffix" in parsed
		) {
			return parsed as KeyMeta;
		}
		return null;
	} catch {
		return null;
	}
}

const STORE_FAILED_MESSAGE =
	"Couldn't store the key: this browser blocked or filled its storage. Allow site storage and try again.";
const CLEAR_FAILED_MESSAGE =
	"Couldn't clear the key: this browser blocked its storage.";

function readStoredItemOrNull(storageKey: string): string | null {
	try {
		return localStorage.getItem(storageKey);
	} catch {
		return null;
	}
}

function restoreStoredItem(storageKey: string, previous: string | null): void {
	try {
		if (previous === null) localStorage.removeItem(storageKey);
		else localStorage.setItem(storageKey, previous);
	} catch {}
}

export function writeKeyAndMeta(key: string, meta: KeyMeta): boolean {
	const previousKey = readStoredItemOrNull(OPENROUTER_KEY_STORAGE_KEY);
	const previousMeta = readStoredItemOrNull(LOCALSTORAGE_META_KEY);
	try {
		localStorage.setItem(OPENROUTER_KEY_STORAGE_KEY, key);
		localStorage.setItem(LOCALSTORAGE_META_KEY, JSON.stringify(meta));
		return true;
	} catch {
		restoreStoredItem(OPENROUTER_KEY_STORAGE_KEY, previousKey);
		restoreStoredItem(LOCALSTORAGE_META_KEY, previousMeta);
		return false;
	}
}

export function clearKey(): boolean {
	try {
		localStorage.removeItem(OPENROUTER_KEY_STORAGE_KEY);
		localStorage.removeItem(LOCALSTORAGE_META_KEY);
		return true;
	} catch {
		return false;
	}
}

export function formatRelativeTime(iso: string, nowMs: number): string {
	const diffMs = nowMs - new Date(iso).getTime();
	const diffSec = Math.floor(diffMs / 1000);

	if (diffSec < 60) return "just now";

	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;

	const diffHour = Math.floor(diffMin / 60);
	if (diffHour < 24) return `${diffHour} hour${diffHour === 1 ? "" : "s"} ago`;

	const diffDay = Math.floor(diffHour / 24);
	return `${diffDay} day${diffDay === 1 ? "" : "s"} ago`;
}

let keyAwaitingUnverifiedSave: string | null = null;
let validationInFlight = false;

function getEl<T extends HTMLElement>(id: string): T | null {
	return document.getElementById(id) as T | null;
}

function setStatus(text: string): void {
	const statusEl = getEl("byok-status");
	if (statusEl) statusEl.textContent = text;
}

function closeDialog(): void {
	getEl<HTMLDialogElement>("byok-dialog")?.close();
}

function setButtonHidden(id: string, hidden: boolean): void {
	const btn = getEl(id);
	if (btn) btn.hidden = hidden;
}

function showControlsFor(mode: "key-entry" | "stored-key"): void {
	const keyIsStored = mode === "stored-key";
	setButtonHidden("byok-validate-save", keyIsStored);
	setButtonHidden("byok-save-unverified", true);
	setButtonHidden("byok-revalidate", !keyIsStored);
	setButtonHidden("byok-replace", !keyIsStored);
	setButtonHidden("byok-clear", !keyIsStored);
}

function renderModalState(): void {
	const modeLine = getEl("byok-mode-line");
	const keyInput = getEl<HTMLInputElement>("byok-key-input");
	if (!modeLine || !keyInput) return;

	const buildInfo = getEl("byok-build-info");
	if (buildInfo && isDevHost()) {
		buildInfo.textContent = `Commit ${__COMMIT_SHA__}`;
		buildInfo.hidden = false;
	}

	setStatus("");
	keyAwaitingUnverifiedSave = null;

	const key = readKey();
	if (!key) {
		modeLine.textContent =
			"Currently using the free tier (limited daily messages)";
		showKeyEntryControls(keyInput);
		return;
	}

	const meta = readMeta();
	const validation = meta?.validatedAt
		? `validated ${formatRelativeTime(meta.validatedAt, Date.now())}`
		: "not validated";
	modeLine.textContent = `Currently using your key (${validation})`;
	keyInput.value = `sk-or-v1-••••${meta?.keySuffix ?? key.slice(-4)}`;
	keyInput.setAttribute("readonly", "");
	showControlsFor("stored-key");
}

function showKeyEntryControls(keyInput: HTMLInputElement): void {
	keyInput.value = "";
	keyInput.removeAttribute("readonly");
	showControlsFor("key-entry");
}

async function runExclusiveValidation(
	validation: () => Promise<void>,
): Promise<void> {
	if (validationInFlight) {
		setStatus("Validation in progress…");
		return;
	}
	validationInFlight = true;
	try {
		await validation();
	} finally {
		validationInFlight = false;
	}
}

export function openByokModal(): void {
	const dialog = getEl<HTMLDialogElement>("byok-dialog");
	if (!dialog) return;

	renderModalState();
	dialog.showModal();
}

function onClick(id: string, handler: () => void): void {
	getEl(id)?.addEventListener("click", handler);
}

export function initByokModal(): void {
	onClick("byok-cog", openByokModal);
	onClick("byok-close", closeDialog);
	onClick("byok-validate-save", () => {
		void runExclusiveValidation(validateTypedKey);
	});
	onClick("byok-save-unverified", saveUnverifiedKey);
	onClick("byok-revalidate", () => {
		void runExclusiveValidation(revalidateStoredKey);
	});
	onClick("byok-replace", () => {
		const keyInput = getEl<HTMLInputElement>("byok-key-input");
		if (!keyInput) return;
		keyAwaitingUnverifiedSave = null;
		showKeyEntryControls(keyInput);
		keyInput.focus();
	});
	onClick("byok-clear", () => {
		if (clearKey()) closeDialog();
		else setStatus(CLEAR_FAILED_MESSAGE);
	});
}

async function validateTypedKey(): Promise<void> {
	const key = getEl<HTMLInputElement>("byok-key-input")?.value.trim();
	if (!key) {
		setStatus("Please enter an API key.");
		return;
	}
	setButtonHidden("byok-save-unverified", true);
	await validateAndStore(key);
}

async function revalidateStoredKey(): Promise<void> {
	const key = readKey();
	if (key) await validateAndStore(key);
}

async function validateAndStore(key: string): Promise<void> {
	setStatus("Validating…");
	keyAwaitingUnverifiedSave = null;
	handleValidationResult(await validateOpenRouterKey(key), key);
}

function storeKey(key: string, status: KeyMeta["status"]): boolean {
	const stored = writeKeyAndMeta(key, {
		validatedAt: status === "validated" ? new Date().toISOString() : "",
		status,
		keySuffix: key.slice(-4),
	});
	if (!stored) setStatus(STORE_FAILED_MESSAGE);
	return stored;
}

function saveUnverifiedKey(): void {
	const key = keyAwaitingUnverifiedSave;
	if (!key || !storeKey(key, "unverified")) return;
	keyAwaitingUnverifiedSave = null;
	closeDialog();
}

function handleValidationResult(result: ValidationResult, key: string): void {
	switch (result.kind) {
		case "validated":
			if (!storeKey(key, "validated")) return;
			renderModalState();
			setStatus("Key validated.");
			return;
		case "rejected-401":
			setStatus(
				"That key didn't authenticate. Double-check you copied the whole thing — OpenRouter keys start with sk-or-v1-...",
			);
			return;
		case "rejected-402":
			setStatus(
				"Key works, but the OpenRouter account is out of credit. Top it up at openrouter.ai and try again.",
			);
			return;
		case "network-or-5xx":
			setStatus(
				`Couldn't reach OpenRouter to verify (got ${result.status ?? "unknown"}). Save anyway?`,
			);
			keyAwaitingUnverifiedSave = key;
			setButtonHidden("byok-save-unverified", false);
			return;
		case "rejected-other":
			setStatus(
				`OpenRouter rejected the validation (status ${result.status}). Check the key and try again.`,
			);
	}
}
