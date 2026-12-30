import { describe, expect, it } from "vitest";
import {
	buildDualBindingPrompt,
	DECOY_IDS,
	mintSkeleton,
} from "../binding-prompt-builder.js";
import type { ObjectiveType } from "../types.js";

function promptForSettingA(
	types: ObjectiveType[],
	settingA: string,
	theme: string,
	weatherA: string,
	timeOfDayA: string,
	obstacleCount: number,
) {
	const skeletons = types.map(mintSkeleton);
	return {
		skeletons,
		decoys: DECOY_IDS.map((id) => ({ id })),
		userMessage: buildDualBindingPrompt({
			settingA,
			settingB: "forest clearing",
			theme,
			weatherA,
			weatherB: "clear",
			timeOfDayA,
			timeOfDayB: "dusk",
			bindings: skeletons,
			decoyIds: DECOY_IDS,
			obstacleCount,
		}),
	};
}

describe("buildDualBindingPrompt — ID minting", () => {
	it.each<[ObjectiveType, Record<string, string>]>([
		["carry", { objectId: "carry-0-obj", spaceId: "carry-0-space" }],
		["use_space", { spaceId: "useSpace-0-space" }],
		["use_item", { itemId: "useItem-0-item" }],
		["convergence", { spaceId: "convergence-0-space" }],
	])("%s: mints ids with the correct pattern", (type, ids) => {
		const { skeletons } = promptForSettingA(
			[type],
			"lab",
			"mundane",
			"foggy",
			"dawn",
			0,
		);
		expect(skeletons).toEqual([{ type, ...ids }]);
	});

	it("IDs are stable/deterministic given the same types array", () => {
		const types: ObjectiveType[] = ["carry", "use_item", "convergence"];
		const r1 = promptForSettingA(types, "s", "t", "w", "tod", 0);
		const r2 = promptForSettingA(types, "s", "t", "w", "tod", 0);
		expect(r1.skeletons).toEqual(r2.skeletons);
	});

	it("3-carry: 3 pairs (6 inner ids) plus 2 decoys", () => {
		const { skeletons, decoys } = promptForSettingA(
			["carry", "carry", "carry"],
			"s",
			"t",
			"w",
			"tod",
			0,
		);
		expect(skeletons).toHaveLength(3);
		expect(decoys).toHaveLength(2);
		const innerIds = skeletons.flatMap((sk) => [sk.objectId, sk.spaceId]);
		expect(innerIds.filter(Boolean)).toHaveLength(6);
		expect(skeletons[0]?.objectId).toBe("carry-0-obj");
		expect(skeletons[0]?.spaceId).toBe("carry-0-space");
		expect(skeletons[1]?.objectId).toBe("carry-1-obj");
		expect(skeletons[2]?.objectId).toBe("carry-2-obj");
	});

	it("3-use_item: 3 useItem entities plus 2 decoys", () => {
		const { skeletons, decoys } = promptForSettingA(
			["use_item", "use_item", "use_item"],
			"s",
			"t",
			"w",
			"tod",
			0,
		);
		expect(skeletons).toHaveLength(3);
		expect(decoys).toHaveLength(2);
		expect(skeletons[0]?.itemId).toBe("useItem-0-item");
		expect(skeletons[1]?.itemId).toBe("useItem-1-item");
		expect(skeletons[2]?.itemId).toBe("useItem-2-item");
	});
});

describe("buildDualBindingPrompt — decoys", () => {
	it("always returns exactly 2 decoys", () => {
		const types: ObjectiveType[] = ["carry", "use_space", "use_item"];
		const { decoys } = promptForSettingA(types, "s", "t", "w", "tod", 0);
		expect(decoys).toHaveLength(2);
		expect(decoys[0]?.id).toBe("decoy-0");
		expect(decoys[1]?.id).toBe("decoy-1");
	});
});

describe("buildDualBindingPrompt — userMessage", () => {
	it("mentions every minted entity id", () => {
		const types: ObjectiveType[] = ["carry", "use_item", "convergence"];
		const { skeletons, decoys, userMessage } = promptForSettingA(
			types,
			"abandoned lab",
			"mundane",
			"overcast",
			"afternoon",
			2,
		);
		for (const sk of skeletons) {
			if (sk.objectId) expect(userMessage).toContain(sk.objectId);
			if (sk.spaceId) expect(userMessage).toContain(sk.spaceId);
			if (sk.itemId) expect(userMessage).toContain(sk.itemId);
		}
		for (const d of decoys) {
			expect(userMessage).toContain(d.id);
		}
	});

	it("mentions obstacle ids when obstacleCount > 0", () => {
		const { userMessage } = promptForSettingA(
			["carry"],
			"s",
			"t",
			"w",
			"tod",
			3,
		);
		expect(userMessage).toContain("obstacle-0");
		expect(userMessage).toContain("obstacle-1");
		expect(userMessage).toContain("obstacle-2");
	});

	it("includes setting, theme, weather, timeOfDay in message", () => {
		const { userMessage } = promptForSettingA(
			["use_space"],
			"abandoned station",
			"technological",
			"heavy rain",
			"midnight",
			0,
		);
		expect(userMessage).toContain("abandoned station");
		expect(userMessage).toContain("technological");
		expect(userMessage).toContain("heavy rain");
		expect(userMessage).toContain("midnight");
	});
});

describe("buildDualBindingPrompt", () => {
	it("produces a single userMessage referencing both settings", () => {
		const types: ObjectiveType[] = ["carry", "use_item"];
		const { userMessage } = promptForSettingA(
			types,
			"subway station",
			"magical",
			"foggy",
			"dawn",
			2,
		);
		expect(userMessage).toContain("subway station");
		expect(userMessage).toContain("forest clearing");
	});
});

describe("buildDualBindingPrompt — carry prose tell", () => {
	it("asks for the paired space's name, not its id", () => {
		const { userMessage } = promptForSettingA(
			["carry"],
			"lab",
			"mundane",
			"foggy",
			"dawn",
			0,
		);
		const objectExamineLine = userMessage
			.split("\n")
			.find((line) => line.includes('"examineDescription"'));
		expect(objectExamineLine).toContain("space.name");
		expect(objectExamineLine).toContain("never by its id");
		expect(objectExamineLine).not.toContain("carry-0-space");
	});
});
