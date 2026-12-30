import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearKey,
	formatRelativeTime,
	initByokModal,
	KEY_VALIDATION_TIMEOUT_MS,
	openByokModal,
	readMeta,
	validateOpenRouterKey,
	writeKeyAndMeta,
} from "../byok-modal.js";
import { getEl, mountIndexPage } from "./fixtures/index-page";
import { installLocalStorageStub } from "./fixtures/local-storage";
import { waitUntilPasses } from "./fixtures/wait-until-passes";

type DialogMethodMock = ReturnType<typeof vi.fn<() => void>>;

function mockDialogMethods(): {
	showModalSpy: DialogMethodMock;
	closeSpy: DialogMethodMock;
} {
	const showModalSpy: DialogMethodMock = vi.fn();
	const closeSpy: DialogMethodMock = vi.fn();
	HTMLDialogElement.prototype.showModal = showModalSpy;
	HTMLDialogElement.prototype.close = closeSpy;
	return { showModalSpy, closeSpy };
}

function authKeyFetch(init: ResponseInit, body: unknown = { data: {} }) {
	return vi.fn(async () => new Response(JSON.stringify(body), init));
}

function stubAuthKeyFetch(init: ResponseInit): void {
	vi.stubGlobal("fetch", authKeyFetch(init));
}

function validateAgainst(init: ResponseInit, body?: unknown) {
	return validateOpenRouterKey("key", authKeyFetch(init, body));
}

function stallUntilAborted(
	_url: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	return new Promise((_resolve, reject) => {
		init?.signal?.addEventListener("abort", () =>
			reject(new DOMException("aborted", "AbortError")),
		);
	});
}

function storedMeta(store: Record<string, string>) {
	return JSON.parse(store.openrouter_key_meta ?? "null");
}

function storeUnverifiedKey(store: Record<string, string>, key: string): void {
	store.openrouter_key = key;
	store.openrouter_key_meta = JSON.stringify({
		validatedAt: "",
		status: "unverified",
		keySuffix: key.slice(-4),
	});
}

describe("validateOpenRouterKey", () => {
	it("hits GET https://openrouter.ai/api/v1/auth/key with Bearer auth", async () => {
		const mockFetch = authKeyFetch({ status: 200 });
		await validateOpenRouterKey("sk-or-v1-testkey", mockFetch);
		expect(mockFetch).toHaveBeenCalledOnce();
		const [url, init] = mockFetch.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(url).toBe("https://openrouter.ai/api/v1/auth/key");
		expect((init.headers as Record<string, string>).Authorization).toBe(
			"Bearer sk-or-v1-testkey",
		);
	});

	it("returns validated on 200 with usage < limit", async () => {
		const result = await validateAgainst(
			{ status: 200 },
			{ data: { usage: 10, limit: 100 } },
		);
		expect(result).toEqual({ kind: "validated" });
	});

	it("returns validated on 200 with no usage/limit fields", async () => {
		const result = await validateAgainst({ status: 200 }, { data: {} });
		expect(result).toEqual({ kind: "validated" });
	});

	it("returns rejected-402 on HTTP 402", async () => {
		const result = await validateAgainst({ status: 402 });
		expect(result).toEqual({ kind: "rejected-402" });
	});

	it("returns rejected-402 on HTTP 200 when usage >= limit", async () => {
		const result = await validateAgainst(
			{ status: 200 },
			{ data: { usage: 100, limit: 100 } },
		);
		expect(result).toEqual({ kind: "rejected-402" });
	});

	it("returns rejected-401 on HTTP 401", async () => {
		const result = await validateAgainst({ status: 401 });
		expect(result).toEqual({ kind: "rejected-401" });
	});

	it("returns rejected-other on HTTP 403", async () => {
		const result = await validateAgainst({ status: 403 });
		expect(result).toEqual({ kind: "rejected-other", status: 403 });
	});

	it("returns network-or-5xx on HTTP 502", async () => {
		const result = await validateAgainst({ status: 502 });
		expect(result).toEqual({ kind: "network-or-5xx", status: 502 });
	});

	it("returns network-or-5xx with status null when fetch throws", async () => {
		const mockFetch = vi.fn().mockRejectedValue(new Error("network error"));
		const result = await validateOpenRouterKey("key", mockFetch);
		expect(result).toEqual({ kind: "network-or-5xx", status: null });
	});
});

describe("validateOpenRouterKey timeout", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("aborts a stalled request after the timeout and reports network-or-5xx", async () => {
		vi.useFakeTimers();
		const pending = validateOpenRouterKey(
			"sk-or-v1-testkey",
			stallUntilAborted,
		);
		await vi.advanceTimersByTimeAsync(KEY_VALIDATION_TIMEOUT_MS);
		await expect(pending).resolves.toEqual({
			kind: "network-or-5xx",
			status: null,
		});
	});
});

describe("storage helpers", () => {
	let store: Record<string, string>;

	beforeEach(() => {
		store = installLocalStorageStub()._store;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("writeKeyAndMeta persists to correct localStorage keys", () => {
		writeKeyAndMeta("sk-or-v1-mykey", {
			validatedAt: "2024-01-01T00:00:00.000Z",
			status: "validated",
			keySuffix: "ykey",
		});
		expect(store.openrouter_key).toBe("sk-or-v1-mykey");
		const meta = storedMeta(store);
		expect(meta.validatedAt).toBe("2024-01-01T00:00:00.000Z");
		expect(meta.status).toBe("validated");
		expect(meta.keySuffix).toBe("ykey");
	});

	it("readMeta returns null when missing or malformed JSON", () => {
		expect(readMeta()).toBeNull();
		store.openrouter_key_meta = "not-json";
		expect(readMeta()).toBeNull();
		store.openrouter_key_meta = JSON.stringify({ foo: "bar" });
		expect(readMeta()).toBeNull();
	});

	it("clearKey removes both entries", () => {
		store.openrouter_key = "some-key";
		store.openrouter_key_meta = JSON.stringify({
			validatedAt: "",
			status: "unverified",
			keySuffix: "wxyz",
		});
		clearKey();
		expect(store.openrouter_key).toBeUndefined();
		expect(store.openrouter_key_meta).toBeUndefined();
	});
});

describe("storage helpers when storage refuses writes", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("writeKeyAndMeta reports failure and removes a half-written key", () => {
		const store: Record<string, string> = {};
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => store[k] ?? null,
			setItem: (k: string, v: string) => {
				if (k === "openrouter_key_meta") {
					throw new DOMException("full", "QuotaExceededError");
				}
				store[k] = v;
			},
			removeItem: (k: string) => {
				delete store[k];
			},
		});

		const stored = writeKeyAndMeta("sk-or-v1-mykey", {
			validatedAt: "",
			status: "unverified",
			keySuffix: "ykey",
		});

		expect(stored).toBe(false);
		expect(store.openrouter_key).toBeUndefined();
	});

	it("writeKeyAndMeta restores the previously working key and meta when the new write fails", () => {
		const previousMeta = JSON.stringify({
			validatedAt: "2024-01-01T00:00:00.000Z",
			status: "validated",
			keySuffix: "orig",
		});
		const store: Record<string, string> = {
			openrouter_key: "sk-or-v1-original",
			openrouter_key_meta: previousMeta,
		};
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => store[k] ?? null,
			setItem: (k: string, v: string) => {
				if (k === "openrouter_key_meta" && v !== previousMeta) {
					throw new DOMException("full", "QuotaExceededError");
				}
				store[k] = v;
			},
			removeItem: (k: string) => {
				delete store[k];
			},
		});

		const stored = writeKeyAndMeta("sk-or-v1-replacement", {
			validatedAt: "",
			status: "unverified",
			keySuffix: "ment",
		});

		expect(stored).toBe(false);
		expect(store.openrouter_key).toBe("sk-or-v1-original");
		expect(store.openrouter_key_meta).toBe(previousMeta);
	});

	it("clearKey reports failure instead of throwing when storage is blocked", () => {
		vi.stubGlobal("localStorage", {
			getItem: () => null,
			setItem: () => undefined,
			removeItem: () => {
				throw new DOMException("blocked", "SecurityError");
			},
		});

		expect(clearKey()).toBe(false);
	});
});

describe("formatRelativeTime", () => {
	it('< 1 minute → "just now"', () => {
		const now = Date.now();
		const iso = new Date(now - 30_000).toISOString();
		expect(formatRelativeTime(iso, now)).toBe("just now");
	});

	it("minutes/hours/days correctly", () => {
		const now = Date.now();

		expect(
			formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now),
		).toBe("5 minutes ago");

		expect(formatRelativeTime(new Date(now - 60_000).toISOString(), now)).toBe(
			"1 minute ago",
		);

		expect(
			formatRelativeTime(new Date(now - 2 * 3600_000).toISOString(), now),
		).toBe("2 hours ago");

		expect(
			formatRelativeTime(new Date(now - 3600_000).toISOString(), now),
		).toBe("1 hour ago");

		expect(
			formatRelativeTime(new Date(now - 3 * 86400_000).toISOString(), now),
		).toBe("3 days ago");

		expect(
			formatRelativeTime(new Date(now - 86400_000).toISOString(), now),
		).toBe("1 day ago");
	});
});

function openModal(): void {
	openByokModal();
	initByokModal();
}

function statusText(): string {
	return getEl("#byok-status").textContent ?? "";
}

function typeKeyAndValidate(key: string, response: ResponseInit): void {
	getEl<HTMLInputElement>("#byok-key-input").value = key;
	stubAuthKeyFetch(response);
	getEl("#byok-validate-save").click();
}

describe("openByokModal UI", () => {
	let store: Record<string, string>;
	let showModalSpy: DialogMethodMock;
	let closeSpy: DialogMethodMock;

	beforeEach(() => {
		mountIndexPage();

		store = installLocalStorageStub()._store;

		({ showModalSpy, closeSpy } = mockDialogMethods());
	});

	afterEach(() => {
		vi.restoreAllMocks();
		document.body.innerHTML = "";
	});

	it("opens the dialog (showModal called)", () => {
		openByokModal();
		expect(showModalSpy).toHaveBeenCalledOnce();
	});

	it("renders 'Currently using the free tier' when no key", () => {
		openByokModal();
		expect(getEl("#byok-mode-line").textContent).toContain(
			"Currently using the free tier",
		);
	});

	it("renders 'Currently using your key (not validated)' when key but no validatedAt", () => {
		storeUnverifiedKey(store, "sk-or-v1-somekey");
		openByokModal();
		expect(getEl("#byok-mode-line").textContent).toContain(
			"Currently using your key (not validated)",
		);
	});

	it("renders 'Currently using your key (validated <relative>)' when meta.validatedAt set", () => {
		store.openrouter_key = "sk-or-v1-somekey";
		store.openrouter_key_meta = JSON.stringify({
			validatedAt: new Date(Date.now() - 30_000).toISOString(),
			status: "validated",
			keySuffix: "ekey",
		});
		openByokModal();
		const text = getEl("#byok-mode-line").textContent ?? "";
		expect(text).toContain("Currently using your key (validated just now)");
	});

	it("shows masked input value 'sk-or-v1-••••wxyz' when key saved", () => {
		storeUnverifiedKey(store, "sk-or-v1-somewxyz");
		openByokModal();
		const input = getEl<HTMLInputElement>("#byok-key-input");
		expect(input.value).toBe("sk-or-v1-••••wxyz");
	});

	it("shows Validate & save only when no key", () => {
		openByokModal();
		expect(getEl("#byok-validate-save").hidden).toBe(false);
		expect(getEl("#byok-revalidate").hidden).toBe(true);
		expect(getEl("#byok-replace").hidden).toBe(true);
		expect(getEl("#byok-clear").hidden).toBe(true);
	});

	it("shows Re-validate / Replace key / Clear when key saved", () => {
		storeUnverifiedKey(store, "sk-or-v1-somekey");
		openByokModal();
		expect(getEl("#byok-validate-save").hidden).toBe(true);
		expect(getEl("#byok-revalidate").hidden).toBe(false);
		expect(getEl("#byok-replace").hidden).toBe(false);
		expect(getEl("#byok-clear").hidden).toBe(false);
	});

	it("empty input + Validate & save → non-empty error status, fetch NOT called", async () => {
		openModal();

		const keyInput = getEl<HTMLInputElement>("#byok-key-input");
		keyInput.value = "";

		const mockFetch = vi.fn();
		vi.stubGlobal("fetch", mockFetch);

		getEl("#byok-validate-save").click();
		await Promise.resolve();

		expect(statusText()).toBeTruthy();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("valid key on Validate & save writes localStorage and renders 'Key validated.'", async () => {
		openModal();

		typeKeyAndValidate("sk-or-v1-goodkey", { status: 200 });
		await waitUntilPasses(() => {
			expect(store.openrouter_key).toBe("sk-or-v1-goodkey");
		});

		expect(statusText()).toBe("Key validated.");
	});

	it("a validated key that storage refuses says so instead of hanging on 'Validating…'", async () => {
		vi.stubGlobal("localStorage", {
			getItem: () => null,
			setItem: () => {
				throw new DOMException("full", "QuotaExceededError");
			},
			removeItem: () => undefined,
		});
		openModal();

		typeKeyAndValidate("sk-or-v1-goodkey", { status: 200 });
		await waitUntilPasses(() => {
			expect(statusText()).toContain("Couldn't store the key");
		});
		expect(closeSpy).not.toHaveBeenCalled();
	});

	it("Clear key keeps the dialog open and explains when storage is blocked", () => {
		store.openrouter_key = "sk-or-v1-somekey";
		openModal();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => store[k] ?? null,
			setItem: () => undefined,
			removeItem: () => {
				throw new DOMException("blocked", "SecurityError");
			},
		});

		getEl("#byok-clear").click();

		expect(statusText()).toContain("Couldn't clear the key");
		expect(closeSpy).not.toHaveBeenCalled();
	});

	it("401 → renders verbatim 401 copy, no storage write", async () => {
		openModal();

		typeKeyAndValidate("sk-or-v1-badkey", { status: 401 });
		await waitUntilPasses(() => {
			expect(statusText()).toContain("That key didn't authenticate");
		});

		expect(store.openrouter_key).toBeUndefined();
	});

	it("402 → renders verbatim 402 copy, no storage write", async () => {
		openModal();

		typeKeyAndValidate("sk-or-v1-outofcredit", { status: 402 });
		await waitUntilPasses(() => {
			expect(statusText()).toContain("out of credit");
		});

		expect(store.openrouter_key).toBeUndefined();
	});

	it("5xx → reveals Save unverified button, renders 'Couldn't reach OpenRouter…'", async () => {
		openModal();

		typeKeyAndValidate("sk-or-v1-somekey", { status: 502 });
		await waitUntilPasses(() => {
			expect(statusText()).toContain("Couldn't reach OpenRouter");
		});

		expect(getEl("#byok-save-unverified").hidden).toBe(false);
	});

	it("clicking Save unverified writes meta with status 'unverified' and validatedAt: ''", async () => {
		openModal();

		typeKeyAndValidate("sk-or-v1-somekey1234", { status: 502 });
		await waitUntilPasses(() => {
			expect(getEl("#byok-save-unverified").hidden).toBe(false);
		});

		getEl("#byok-save-unverified").click();
		await Promise.resolve();

		expect(store.openrouter_key).toBe("sk-or-v1-somekey1234");
		const meta = storedMeta(store);
		expect(meta.status).toBe("unverified");
		expect(meta.validatedAt).toBe("");
		expect(closeSpy).toHaveBeenCalled();
	});

	it("Re-validate uses stored key, updates meta.validatedAt on success", async () => {
		storeUnverifiedKey(store, "sk-or-v1-storedkey");

		openModal();

		stubAuthKeyFetch({ status: 200 });

		getEl("#byok-revalidate").click();
		await waitUntilPasses(() => {
			expect(statusText()).toBe("Key validated.");
		});

		const meta = storedMeta(store);
		expect(meta.status).toBe("validated");
		expect(meta.validatedAt).not.toBe("");
		expect(statusText()).toBe("Key validated.");
	});

	it("Save unverified after a failed Re-validate keeps the stored key, not the masked display text", async () => {
		storeUnverifiedKey(store, "sk-or-v1-storedkey9876");

		openModal();
		expect(getEl<HTMLInputElement>("#byok-key-input").value).toContain("••••");

		stubAuthKeyFetch({ status: 503 });
		getEl("#byok-revalidate").click();
		await waitUntilPasses(() => {
			expect(getEl("#byok-save-unverified").hidden).toBe(false);
		});

		getEl("#byok-save-unverified").click();

		expect(store.openrouter_key).toBe("sk-or-v1-storedkey9876");
		const meta = storedMeta(store);
		expect(meta.keySuffix).toBe("9876");
		expect(meta.status).toBe("unverified");
	});

	it("Save unverified saves the key that failed validation even if the input changed since", async () => {
		openModal();

		typeKeyAndValidate("sk-or-v1-validatedkey", { status: 502 });
		await waitUntilPasses(() => {
			expect(getEl("#byok-save-unverified").hidden).toBe(false);
		});

		getEl<HTMLInputElement>("#byok-key-input").value = "sk-or-v1-editedafter";
		getEl("#byok-save-unverified").click();

		expect(store.openrouter_key).toBe("sk-or-v1-validatedkey");
	});

	it("a second Validate & save click while one is in flight does not validate again", async () => {
		openModal();

		getEl<HTMLInputElement>("#byok-key-input").value = "sk-or-v1-somekey";

		let respond: (value: { status: number }) => void = () => undefined;
		const fetchMock = vi.fn(
			() =>
				new Promise<{ status: number }>((resolve) => {
					respond = resolve;
				}),
		);
		vi.stubGlobal("fetch", fetchMock);

		getEl("#byok-validate-save").click();
		getEl("#byok-validate-save").click();
		getEl("#byok-revalidate").click();
		expect(fetchMock).toHaveBeenCalledTimes(1);

		respond({ status: 401 });
		await waitUntilPasses(() => {
			expect(statusText()).toContain("didn't authenticate");
		});

		getEl("#byok-validate-save").click();
		expect(fetchMock).toHaveBeenCalledTimes(2);
		respond({ status: 401 });
		await waitUntilPasses(() => {
			expect(statusText()).toContain("didn't authenticate");
		});
	});

	it("a stalled validation times out, releases the lock, and ignored clicks say validation is in progress", async () => {
		vi.useFakeTimers();
		try {
			openModal();

			getEl<HTMLInputElement>("#byok-key-input").value = "sk-or-v1-somekey";

			const fetchMock = vi.fn(stallUntilAborted);
			vi.stubGlobal("fetch", fetchMock);

			getEl("#byok-validate-save").click();
			getEl("#byok-validate-save").click();
			expect(statusText()).toBe("Validation in progress…");
			expect(fetchMock).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(KEY_VALIDATION_TIMEOUT_MS);
			expect(statusText()).toContain("Couldn't reach OpenRouter");

			getEl("#byok-validate-save").click();
			expect(fetchMock).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(KEY_VALIDATION_TIMEOUT_MS);
		} finally {
			vi.useRealTimers();
		}
	});

	it("Clear key removes both localStorage entries with no confirm prompt", async () => {
		storeUnverifiedKey(store, "sk-or-v1-somekey");

		openModal();

		const confirmSpy = vi.fn();
		vi.stubGlobal("confirm", confirmSpy);

		getEl("#byok-clear").click();
		await Promise.resolve();

		expect(store.openrouter_key).toBeUndefined();
		expect(store.openrouter_key_meta).toBeUndefined();
		expect(confirmSpy).not.toHaveBeenCalled();
		expect(closeSpy).toHaveBeenCalled();
	});

	it("Replace key clears masked input, removes readonly, switches to Validate & save mode", async () => {
		storeUnverifiedKey(store, "sk-or-v1-somekey");

		openModal();

		const keyInput = getEl<HTMLInputElement>("#byok-key-input");
		expect(keyInput.hasAttribute("readonly")).toBe(true);

		getEl("#byok-replace").click();
		await Promise.resolve();

		expect(keyInput.value).toBe("");
		expect(keyInput.hasAttribute("readonly")).toBe(false);
		expect(getEl("#byok-validate-save").hidden).toBe(false);
		expect(getEl("#byok-revalidate").hidden).toBe(true);
		expect(getEl("#byok-replace").hidden).toBe(true);
		expect(getEl("#byok-clear").hidden).toBe(true);
	});
});

describe("initByokModal", () => {
	let showModalSpy: DialogMethodMock;

	beforeEach(() => {
		mountIndexPage();

		installLocalStorageStub();

		({ showModalSpy } = mockDialogMethods());
	});

	afterEach(() => {
		vi.restoreAllMocks();
		document.body.innerHTML = "";
	});

	it("clicking #byok-cog calls openByokModal (showModal invoked)", () => {
		initByokModal();
		getEl("#byok-cog").click();
		expect(showModalSpy).toHaveBeenCalledOnce();
	});

	it("initByokModal safe when #byok-cog missing (no throw)", () => {
		document.body.innerHTML = "";
		expect(() => initByokModal()).not.toThrow();
	});
});
