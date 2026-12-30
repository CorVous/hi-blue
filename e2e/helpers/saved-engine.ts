import { expect, type Page } from "@playwright/test";
import { deobfuscateEngineBlob, obfuscateEngineBlob } from "./engine-blob.js";
import {
	activeSessionId,
	readStorageItem,
	requireActiveSessionId,
	writeStorageItems,
} from "./sessions.js";
import { sessionFileKey } from "./storage-keys.js";
import { type GridPosition, isGridPosition } from "./vista-geometry.js";

const NEARLY_SPENT_USD = 0.001;
const ROUND_BEYOND_ANY_SPEC = 100;

export interface SealedEntity {
	id: string;
	kind: string;
	name: string;
	holder: string | GridPosition;
}

interface SealedContentPack {
	setting: string;
	wallName: string;
	entities: SealedEntity[];
}

export interface SealedEngine {
	schemaVersion: number;
	personaSpatial: Record<string, { position: GridPosition }>;
	world: { entities: SealedEntity[] };
	contentPacksA: SealedContentPack[];
	contentPacksB: SealedContentPack[];
	activePackId: "A" | "B";
	complicationSchedule: { countdown: number; settingShiftFired: boolean };
	activeComplications: SealedComplication[];
	budgets: Record<string, { total: number; remaining: number }>;
	isComplete: boolean;
}

interface SealedComplication {
	kind: string;
	target?: string;
	resolveAtRound?: number;
}

export interface SealedConversationEntry {
	kind: string;
	round: number;
	actor?: string;
	actionKind?: string;
	direction?: string;
	toolName?: string;
	success?: boolean;
	diskDelta?: string;
	content?: string;
	from?: string;
	to?: string;
}

interface SealedDaemonFile {
	aiId: string;
	persona: { name: string };
	conversationLog: SealedConversationEntry[];
}

export function activePackOf(sealed: SealedEngine): SealedContentPack {
	const packs =
		sealed.activePackId === "B" ? sealed.contentPacksB : sealed.contentPacksA;
	const pack = packs[0];
	if (!pack) throw new Error("e2e: no active content pack in engine.dat");
	return pack;
}

export function obstacleCellsOf(pack: SealedContentPack): GridPosition[] {
	return pack.entities
		.filter((entity) => entity.kind === "obstacle")
		.map((entity) => entity.holder)
		.filter(isGridPosition);
}

export function lockChatWith(sealed: SealedEngine, aiId: string): void {
	sealed.activeComplications.push({
		kind: "chat_lockout",
		target: aiId,
		resolveAtRound: ROUND_BEYOND_ANY_SPEC,
	});
}

export function nearlySpendBudget(sealed: SealedEngine, aiId: string): void {
	const budget = sealed.budgets[aiId];
	if (!budget) throw new Error(`e2e: no budget for ${aiId} in engine.dat`);
	budget.remaining = NEARLY_SPENT_USD;
}

async function readSessionEngine(
	page: Page,
	sessionId: string,
): Promise<SealedEngine | null> {
	const blob = await readStorageItem(
		page,
		sessionFileKey(sessionId, "engine.dat"),
	);
	return blob === null ? null : JSON.parse(deobfuscateEngineBlob(blob));
}

export async function readActiveSessionEngine(
	page: Page,
): Promise<SealedEngine> {
	const sealed = await readSessionEngine(
		page,
		await requireActiveSessionId(page),
	);
	if (sealed === null) throw new Error("e2e: no engine.dat in localStorage");
	return sealed;
}

export async function waitForActiveSessionEngine(page: Page): Promise<void> {
	await expect
		.poll(async () => {
			const sessionId = await activeSessionId(page);
			if (sessionId === null) return false;
			return (await readSessionEngine(page, sessionId)) !== null;
		})
		.toBe(true);
}

export async function editActiveSessionEngine(
	page: Page,
	edit: (sealed: SealedEngine) => void,
): Promise<void> {
	const sessionId = await requireActiveSessionId(page);
	const sealed = await readActiveSessionEngine(page);
	edit(sealed);
	await writeStorageItems(page, {
		[sessionFileKey(sessionId, "engine.dat")]: obfuscateEngineBlob(
			JSON.stringify(sealed),
		),
	});
}

export async function findDaemonFile(
	page: Page,
	sessionId: string,
	aiId: string,
): Promise<SealedDaemonFile | null> {
	const raw = await readStorageItem(
		page,
		sessionFileKey(sessionId, `${aiId}.txt`),
	);
	return raw === null ? null : JSON.parse(raw);
}

export async function readDaemonFile(
	page: Page,
	sessionId: string,
	aiId: string,
): Promise<SealedDaemonFile> {
	const daemonFile = await findDaemonFile(page, sessionId, aiId);
	if (daemonFile === null)
		throw new Error(`e2e: ${aiId}.txt not found in localStorage`);
	return daemonFile;
}

export async function waitForSavedPosition(
	page: Page,
	sessionId: string,
	aiId: string,
	expectedPosition: GridPosition,
): Promise<void> {
	await expect
		.poll(
			async () =>
				(await readSessionEngine(page, sessionId))?.personaSpatial[aiId]
					?.position,
			{ timeout: 30_000 },
		)
		.toMatchObject({ row: expectedPosition.row, col: expectedPosition.col });
}
