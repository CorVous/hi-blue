import { describe, expect, it } from "vitest";
import { buildObjectiveRecords } from "../objective-record-builder.js";
import type { ObjectiveType, WorldEntity } from "../types.js";
import { makeEntity } from "./fixtures/make-game-state.js";
import { makeTestPack } from "./fixtures/make-test-pack.js";

function makeCarryEntities(i: number): WorldEntity[] {
	return [
		makeEntity(
			`carry-${i}-obj`,
			"objective_object",
			{ row: 0, col: 0 },
			{ name: `carry object ${i}`, pairsWithSpaceId: `carry-${i}-space` },
		),
		makeEntity(
			`carry-${i}-space`,
			"objective_space",
			{ row: 1, col: 0 },
			{ name: `carry space ${i}` },
		),
	];
}

function makeUseSpaceEntity(i: number): WorldEntity {
	return makeEntity(
		`useSpace-${i}-space`,
		"objective_space",
		{ row: 1, col: 1 },
		{ name: `use space ${i}` },
	);
}

function makeConvergenceEntity(i: number): WorldEntity {
	return makeEntity(
		`convergence-${i}-space`,
		"objective_space",
		{ row: 2, col: 2 },
		{ name: `convergence space ${i}` },
	);
}

function makeUseItem(i: number): WorldEntity {
	return makeEntity(
		`useItem-${i}-item`,
		"interesting_object",
		{ row: 3, col: 3 },
		{ name: `use item ${i}` },
	);
}

describe("buildObjectiveRecords — carry type", () => {
	it("returns a CarryObjective with correct shape", () => {
		const pack = makeTestPack(makeCarryEntities(0));
		const objectives = buildObjectiveRecords(["carry"], pack);
		expect(objectives).toHaveLength(1);
		const obj = objectives[0];
		expect(obj?.kind).toBe("carry");
		expect(obj?.id).toBe("obj-0");
		expect(obj?.satisfactionState).toBe("pending");
		if (obj?.kind === "carry") {
			expect(obj.objectId).toBe("carry-0-obj");
			expect(obj.spaceId).toBe("carry-0-space");
			expect(obj.description).toContain("carry object 0");
			expect(obj.description).toContain("carry space 0");
		}
	});

	it("3-carry → 3 CarryObjectives with ids obj-0, obj-1, obj-2", () => {
		const pack = makeTestPack([
			...makeCarryEntities(0),
			...makeCarryEntities(1),
			...makeCarryEntities(2),
		]);
		const objectives = buildObjectiveRecords(["carry", "carry", "carry"], pack);
		expect(objectives).toHaveLength(3);
		expect(objectives[0]?.id).toBe("obj-0");
		expect(objectives[1]?.id).toBe("obj-1");
		expect(objectives[2]?.id).toBe("obj-2");
		for (const obj of objectives) {
			expect(obj?.kind).toBe("carry");
			expect(obj?.satisfactionState).toBe("pending");
		}
	});
});

describe("buildObjectiveRecords — use_space type", () => {
	it("returns a UseSpaceObjective with correct shape", () => {
		const pack = makeTestPack([makeUseSpaceEntity(0)]);
		const objectives = buildObjectiveRecords(["use_space"], pack);
		expect(objectives).toHaveLength(1);
		const obj = objectives[0];
		expect(obj?.kind).toBe("use_space");
		expect(obj?.id).toBe("obj-0");
		expect(obj?.satisfactionState).toBe("pending");
		if (obj?.kind === "use_space") {
			expect(obj.spaceId).toBe("useSpace-0-space");
			expect(obj.description).toContain("use space 0");
		}
	});
});

describe("buildObjectiveRecords — use_item type", () => {
	it("returns a UseItemObjective with correct shape", () => {
		const pack = makeTestPack([makeUseItem(0)]);
		const objectives = buildObjectiveRecords(["use_item"], pack);
		expect(objectives).toHaveLength(1);
		const obj = objectives[0];
		expect(obj?.kind).toBe("use_item");
		expect(obj?.id).toBe("obj-0");
		expect(obj?.satisfactionState).toBe("pending");
		if (obj?.kind === "use_item") {
			expect(obj.itemId).toBe("useItem-0-item");
			expect(obj.description).toContain("use item 0");
		}
	});
});

describe("buildObjectiveRecords — convergence type", () => {
	it("returns a ConvergenceObjective with correct shape", () => {
		const pack = makeTestPack([makeConvergenceEntity(0)]);
		const objectives = buildObjectiveRecords(["convergence"], pack);
		expect(objectives).toHaveLength(1);
		const obj = objectives[0];
		expect(obj?.kind).toBe("convergence");
		expect(obj?.id).toBe("obj-0");
		expect(obj?.satisfactionState).toBe("pending");
		if (obj?.kind === "convergence") {
			expect(obj.spaceId).toBe("convergence-0-space");
			expect(obj.description).toContain("convergence space 0");
		}
	});
});

describe("buildObjectiveRecords — mixed types", () => {
	it("assigns sequential ids obj-0, obj-1, obj-2 in order, all pending", () => {
		const pack = makeTestPack([
			...makeCarryEntities(0),
			makeUseSpaceEntity(1),
			makeConvergenceEntity(2),
		]);
		const objectives = buildObjectiveRecords(
			["carry", "use_space", "convergence"],
			pack,
		);
		expect(objectives.map((o) => o.id)).toEqual(["obj-0", "obj-1", "obj-2"]);
		for (const obj of objectives) {
			expect(obj.satisfactionState).toBe("pending");
		}
	});
});

describe("buildObjectiveRecords — missing entity throws", () => {
	it.each<ObjectiveType>([
		"carry",
		"use_space",
		"use_item",
		"convergence",
	])("throws if the %s target is not found in pack", (type) => {
		expect(() => buildObjectiveRecords([type], makeTestPack([]))).toThrow(
			RangeError,
		);
	});
});

describe("buildObjectiveRecords — empty types returns empty array", () => {
	it("returns [] for empty types", () => {
		const pack = makeTestPack([]);
		const objectives = buildObjectiveRecords([], pack);
		expect(objectives).toEqual([]);
	});
});
