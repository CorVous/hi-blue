import { generateDualContentPacks } from "../../content/content-pack-generator.js";
import { generatePersonas } from "../../content/persona-generator.js";
import { SINGLE_GAME_CONFIG } from "../../content/phases.js";
import { SETTING_POOL } from "../../content/pools.js";
import type { ContentPackProvider } from "./content-pack-provider.js";
import { BrowserContentPackProvider } from "./content-pack-provider.js";
import { GameSession } from "./game-session.js";
import type { LlmSynthesisProvider } from "./llm-synthesis-provider.js";
import { BrowserSynthesisProvider } from "./llm-synthesis-provider.js";
import {
	type AiId,
	type AiPersona,
	type ContentPack,
	emptyContentPack,
	type ObjectiveType,
} from "./types.js";

export interface NewGameAssets {
	personas: Record<AiId, AiPersona>;
	contentPacksA: ContentPack[];
	contentPacksB: ContentPack[];
	objectiveTypes?: ObjectiveType[];
}

interface GeneratedContentPacks {
	packsA: ContentPack[];
	packsB: ContentPack[];
	objectiveTypes: ObjectiveType[];
}

export interface SplitNewGameAssets {
	personasPromise: Promise<Record<AiId, AiPersona>>;
	contentPacksPromise: Promise<GeneratedContentPacks>;
}

export interface BootstrapOpts {
	synthesis?: LlmSynthesisProvider;
	packProvider?: ContentPackProvider;
	rng?: () => number;
	personasRng?: () => number;
	contentPackRng?: () => number;
	engagementClauses?: boolean;
	actionProfiles?: boolean;
	signal?: AbortSignal;
}

async function generateContentPacks(
	rng: () => number,
	packLLM: ContentPackProvider,
	aiIds: AiId[] | Promise<AiId[]>,
): Promise<GeneratedContentPacks> {
	const { packA, packB, objectiveTypes } = await generateDualContentPacks(
		rng,
		SETTING_POOL,
		SINGLE_GAME_CONFIG,
		packLLM,
		aiIds,
	);
	return { packsA: [packA], packsB: [packB], objectiveTypes };
}

function suppressUnhandledRejection(promise: Promise<unknown>): void {
	promise.catch(() => {});
}

export function generateNewGameAssetsSplit(
	opts: BootstrapOpts = {},
): SplitNewGameAssets {
	const { signal, rng = Math.random } = opts;
	const synth = opts.synthesis ?? new BrowserSynthesisProvider({ signal });
	const packLLM =
		opts.packProvider ?? new BrowserContentPackProvider({ signal });

	const personasPromise = generatePersonas(opts.personasRng ?? rng, synth, {
		engagementClauses: opts.engagementClauses ?? false,
		actionProfiles: opts.actionProfiles ?? true,
	});
	suppressUnhandledRejection(personasPromise);
	const aiIdsPromise = personasPromise.then((p) => Object.keys(p));
	suppressUnhandledRejection(aiIdsPromise);

	const contentPacksPromise = generateContentPacks(
		opts.contentPackRng ?? rng,
		packLLM,
		aiIdsPromise,
	);
	suppressUnhandledRejection(contentPacksPromise);

	return { personasPromise, contentPacksPromise };
}

export function generateContentPacksOnlySplit(
	personas: Record<AiId, AiPersona>,
	opts?: { signal?: AbortSignal },
): SplitNewGameAssets {
	const contentPacksPromise = generateContentPacks(
		Math.random,
		new BrowserContentPackProvider({ signal: opts?.signal }),
		Object.keys(personas),
	);
	suppressUnhandledRejection(contentPacksPromise);

	return { personasPromise: Promise.resolve(personas), contentPacksPromise };
}

export const BOOTSTRAP_LOADING_TIMEOUT_MS = 300_000;

class NewRoomTimeoutError extends Error {
	constructor() {
		super("content-pack generation timed out");
		this.name = "NewRoomTimeoutError";
	}
}

interface SameDaemonsOpts {
	rng?: () => number;
	signal?: AbortSignal;
	timeoutMs?: number;
}

function rejectOnAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	suppressUnhandledRejection(work);
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise<T>((resolve, reject) => {
		const rejectWithReason = (): void => reject(signal.reason);
		signal.addEventListener("abort", rejectWithReason, { once: true });
		work.then(resolve, reject).finally(() => {
			signal.removeEventListener("abort", rejectWithReason);
		});
	});
}

function followCallerAbort(
	callerSignal: AbortSignal | undefined,
	controller: AbortController,
): () => void {
	if (!callerSignal) return () => undefined;
	const abortWithCallerReason = (): void =>
		controller.abort(callerSignal.reason);
	if (callerSignal.aborted) abortWithCallerReason();
	callerSignal.addEventListener("abort", abortWithCallerReason, {
		once: true,
	});
	return () => callerSignal.removeEventListener("abort", abortWithCallerReason);
}

export async function buildSameDaemonsSession(
	personas: Record<AiId, AiPersona>,
	opts: SameDaemonsOpts = {},
): Promise<GameSession> {
	const controller = new AbortController();
	const stopFollowingCaller = followCallerAbort(opts.signal, controller);
	const timeoutId = setTimeout(
		() => controller.abort(new NewRoomTimeoutError()),
		opts.timeoutMs ?? BOOTSTRAP_LOADING_TIMEOUT_MS,
	);
	try {
		const packs = await rejectOnAbort(
			generateContentPacks(
				opts.rng ?? Math.random,
				new BrowserContentPackProvider({ signal: controller.signal }),
				Object.keys(personas),
			),
			controller.signal,
		);
		return buildSessionFromAssets(newGameAssets(personas, packs), opts);
	} finally {
		clearTimeout(timeoutId);
		stopFollowingCaller();
	}
}

export function newGameAssets(
	personas: Record<AiId, AiPersona>,
	{ packsA, packsB, objectiveTypes }: GeneratedContentPacks,
): NewGameAssets {
	return {
		personas,
		contentPacksA: packsA,
		contentPacksB: packsB,
		objectiveTypes,
	};
}

export function buildSessionFromAssets(
	assets: NewGameAssets,
	opts?: { rng?: () => number },
): GameSession {
	return new GameSession(
		assets.contentPacksA[0] ?? assets.contentPacksB[0] ?? emptyContentPack(),
		assets.personas,
		assets.contentPacksA,
		assets.contentPacksB,
		opts?.rng,
		assets.objectiveTypes,
	);
}
