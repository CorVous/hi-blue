import { vi } from "vitest";
import { STATIC_GENERATED_PACKS } from "./static-content-packs";
import { STATIC_PERSONAS } from "./static-personas";

export interface AssetSplit {
	personasPromise: Promise<unknown>;
	contentPacksPromise: Promise<unknown>;
}

interface BootstrapOverrides {
	BOOTSTRAP_LOADING_TIMEOUT_MS?: number;
	generateNewGameAssetsSplit?: (opts?: { signal?: AbortSignal }) => AssetSplit;
	generateContentPacksOnlySplit?: (
		personas: typeof STATIC_PERSONAS,
	) => AssetSplit;
}

export function assetSplit(overrides: Partial<AssetSplit> = {}): AssetSplit {
	return {
		personasPromise: Promise.resolve(STATIC_PERSONAS),
		contentPacksPromise: Promise.resolve(STATIC_GENERATED_PACKS),
		...overrides,
	};
}

export function rejectedSplit(err: unknown): AssetSplit {
	return {
		personasPromise: Promise.reject(err),
		contentPacksPromise: Promise.reject(err),
	};
}

export function hangingSplit(): AssetSplit {
	return {
		personasPromise: new Promise(() => {}),
		contentPacksPromise: new Promise(() => {}),
	};
}

export function mockBootstrap(overrides: BootstrapOverrides = {}): void {
	vi.doMock("../../game/bootstrap.js", async (importOriginal) => ({
		...(await importOriginal<typeof import("../../game/bootstrap.js")>()),
		generateNewGameAssetsSplit: () => assetSplit(),
		generateContentPacksOnlySplit: (personas: typeof STATIC_PERSONAS) =>
			assetSplit({ personasPromise: Promise.resolve(personas) }),
		...overrides,
	}));
}
