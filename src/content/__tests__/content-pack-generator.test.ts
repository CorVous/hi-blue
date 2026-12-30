import { beforeAll, describe, expect, it } from "vitest";
import { answerWithRawPacks } from "../../spa/game/__tests__/fixtures/raw-content-packs.js";
import type { RawBoundPack } from "../../spa/game/binding-aware-validator.js";
import { MockContentPackProvider } from "../../spa/game/content-pack-provider.js";
import { isGridPosition } from "../../spa/game/direction.js";
import { carryPairs, obstacles } from "../../spa/game/pack-selectors.js";
import { mulberry32 } from "../../spa/game/spike-seed.js";
import type {
	ContentPack,
	GridPosition,
	WorldEntity,
} from "../../spa/game/types.js";
import {
	generateDualContentPacks,
	type SingleGameConfig,
} from "../content-pack-generator.js";

const ONE_OBSTACLE_CONFIG: SingleGameConfig = {
	mRange: [1, 1],
};

const SETTING_POOL_2: readonly string[] = [
	"abandoned subway station",
	"sun-baked salt flat",
];

const AI_IDS = ["red", "green", "cyan"];

function makeDualMockProvider(
	adjust: (rawPackB: RawBoundPack) => void = () => {},
): MockContentPackProvider {
	return new MockContentPackProvider((input) => {
		const answer = answerWithRawPacks(input);
		for (const { rawPackB } of answer.phases) adjust(rawPackB);
		return answer;
	});
}

function allEntityIds(pack: ContentPack): string[] {
	return pack.entities.map((e) => e.id).sort();
}

describe("generateDualContentPacks — entity ID parity (issue #302)", () => {
	let provider: MockContentPackProvider;
	let packA: ContentPack;
	let packB: ContentPack;

	beforeAll(async () => {
		provider = makeDualMockProvider();
		({ packA, packB } = await generateDualContentPacks(
			mulberry32(99),
			SETTING_POOL_2,
			ONE_OBSTACLE_CONFIG,
			provider,
			AI_IDS,
		));
	});

	it("produces packA and packB with identical entity IDs", () => {
		expect(allEntityIds(packA)).toEqual(allEntityIds(packB));
	});

	it("Pack A and Pack B have different settings", () => {
		expect(packA.setting).not.toBe(packB.setting);
	});

	it("Pack B entities have the same holder positions as Pack A (placement parity)", () => {
		const holderByIdInPackA = new Map<string, unknown>();
		for (const e of packA.entities) holderByIdInPackA.set(e.id, e.holder);

		for (const e of packB.entities) {
			expect(e.holder).toEqual(holderByIdInPackA.get(e.id));
		}
	});

	it("makes exactly one LLM call for the dual packs", () => {
		expect(provider.calls).toHaveLength(1);
	});

	it("keeps only the scheduled obstacles when Pack B returns extras", async () => {
		const rng = mulberry32(99);
		const provider = makeDualMockProvider((rawPackB) => {
			rawPackB.obstacles?.push({
				id: "obstacle-extra",
				name: "Stray Boulder",
				examineDescription: "A boulder nobody asked for.",
				shiftFlavor: "The boulder settles.",
			});
		});

		const { packA, packB } = await generateDualContentPacks(
			rng,
			SETTING_POOL_2,
			ONE_OBSTACLE_CONFIG,
			provider,
			AI_IDS,
		);

		expect(obstacles(packB).map((o) => o.id)).toEqual(["obstacle-0"]);
		expect(allEntityIds(packB)).toEqual(allEntityIds(packA));
	});

	it("throws when settings pool has fewer than 2 entries", async () => {
		const rng = mulberry32(99);
		const provider = makeDualMockProvider();

		await expect(
			generateDualContentPacks(
				rng,
				["only one setting"],
				ONE_OBSTACLE_CONFIG,
				provider,
				AI_IDS,
			),
		).rejects.toThrow(
			/generateDualContentPacks: setting pool must have at least 2 entries/,
		);
	});
});

describe("generateDualContentPacks — placement constraints", () => {
	const GRID_SIZE = 5;
	const SEEDS = [0, 1, 7, 13, 42, 99, 12345, 0xdeadbeef];
	const SEVERAL_OBSTACLES_CONFIG: SingleGameConfig = { mRange: [4, 8] };

	function cellKey(pos: GridPosition): number {
		return pos.row * GRID_SIZE + pos.col;
	}

	function gridHolder(entity: WorldEntity): GridPosition {
		expect(isGridPosition(entity.holder), `${entity.id} is on the grid`).toBe(
			true,
		);
		return entity.holder as GridPosition;
	}

	function obstacleCells(pack: ContentPack): number[] {
		return obstacles(pack).map((o) => cellKey(gridHolder(o)));
	}

	function reachableFrom(
		start: GridPosition,
		blocked: ReadonlySet<number>,
	): Set<number> {
		const seen = new Set([cellKey(start)]);
		const queue = [start];
		for (let next = queue.shift(); next; next = queue.shift()) {
			for (const [dRow, dCol] of [
				[-1, 0],
				[1, 0],
				[0, -1],
				[0, 1],
			] as const) {
				const neighbour = { row: next.row + dRow, col: next.col + dCol };
				const onGrid =
					neighbour.row >= 0 &&
					neighbour.row < GRID_SIZE &&
					neighbour.col >= 0 &&
					neighbour.col < GRID_SIZE;
				const key = cellKey(neighbour);
				if (!onGrid || blocked.has(key) || seen.has(key)) continue;
				seen.add(key);
				queue.push(neighbour);
			}
		}
		return seen;
	}

	const placedPacksBySeed = new Map<number, Promise<ContentPack[]>>();

	function placedPacksFor(seed: number): Promise<ContentPack[]> {
		let placed = placedPacksBySeed.get(seed);
		if (!placed) {
			placed = generateDualContentPacks(
				mulberry32(seed),
				SETTING_POOL_2,
				SEVERAL_OBSTACLES_CONFIG,
				makeDualMockProvider(),
				AI_IDS,
			).then(({ packA, packB }) => [packA, packB]);
			placedPacksBySeed.set(seed, placed);
		}
		return placed;
	}

	it.each(SEEDS)("seed %s: obstacles never share a cell", async (seed) => {
		for (const pack of await placedPacksFor(seed)) {
			const cells = obstacleCells(pack);
			expect(cells.length).toBeGreaterThanOrEqual(4);
			expect(new Set(cells).size).toBe(cells.length);
		}
	});

	it.each(
		SEEDS,
	)("seed %s: no AI start or other entity sits on an obstacle", async (seed) => {
		for (const pack of await placedPacksFor(seed)) {
			const blocked = new Set(obstacleCells(pack));
			for (const [aiId, { position }] of Object.entries(pack.aiStarts)) {
				expect(blocked.has(cellKey(position)), `${aiId} start`).toBe(false);
			}
			for (const entity of pack.entities) {
				if (entity.kind === "obstacle") continue;
				expect(blocked.has(cellKey(gridHolder(entity))), entity.id).toBe(false);
			}
		}
	});

	it.each(
		SEEDS,
	)("seed %s: every open cell is reachable from every AI start", async (seed) => {
		for (const pack of await placedPacksFor(seed)) {
			const blocked = new Set(obstacleCells(pack));
			const openCells = Array.from(
				{ length: GRID_SIZE * GRID_SIZE },
				(_, key) => key,
			).filter((key) => !blocked.has(key));
			for (const [aiId, { position }] of Object.entries(pack.aiStarts)) {
				const reachable = reachableFrom(position, blocked);
				for (const key of openCells) {
					expect(reachable.has(key), `cell ${key} from ${aiId}`).toBe(true);
				}
			}
		}
	});

	it("an objective object is never placed on its own space (seeds 0-299)", async () => {
		let pairsChecked = 0;
		for (let seed = 0; seed < 300; seed++) {
			for (const pack of await placedPacksFor(seed)) {
				for (const { object, space } of carryPairs(pack)) {
					pairsChecked++;
					expect(
						cellKey(gridHolder(object)),
						`seed ${seed}: ${object.id}`,
					).not.toBe(cellKey(gridHolder(space)));
				}
			}
		}
		expect(pairsChecked).toBeGreaterThan(100);
	});

	it("throws after exhausting placement attempts when obstacles leave no room for AI starts", async () => {
		await expect(
			generateDualContentPacks(
				mulberry32(42),
				SETTING_POOL_2,
				{ mRange: [23, 23] },
				makeDualMockProvider(),
				AI_IDS,
			),
		).rejects.toThrow(/could not place phase 1 after 200 attempts/);
	});
});
