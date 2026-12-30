import { describe, expect, it } from "vitest";
import { byDescendingCount, countOccurrences } from "../counts.js";

describe("countOccurrences", () => {
	it("counts each key", () => {
		expect(countOccurrences(["go", "use", "go"])).toEqual({ go: 2, use: 1 });
	});
});

describe("byDescendingCount", () => {
	it("sorts by count and keeps the original order of ties", () => {
		expect(byDescendingCount({ go: 1, message: 3, use: 1 })).toEqual([
			["message", 3],
			["go", 1],
			["use", 1],
		]);
	});
});
