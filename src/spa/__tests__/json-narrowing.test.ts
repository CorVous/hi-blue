import { describe, expect, it } from "vitest";
import { asRecord, numberOr, stringOr } from "../json-narrowing.js";

describe("json-narrowing", () => {
	it("asRecord returns any non-null object as is, arrays included", () => {
		const object = { a: 1 };
		const array = [1];
		expect(asRecord(object)).toBe(object);
		expect(asRecord(array)).toBe(array);
	});

	it.each([
		null,
		undefined,
		"text",
		0,
		true,
	])("asRecord returns null for %s", (value) => {
		expect(asRecord(value)).toBeNull();
	});

	it("stringOr keeps the empty string and falls back for other types", () => {
		expect(stringOr("", "fallback")).toBe("");
		expect(stringOr(5, "fallback")).toBe("fallback");
		expect(stringOr(null, undefined)).toBeUndefined();
	});

	it("numberOr keeps zero, NaN and Infinity and falls back for other types", () => {
		expect(numberOr(0, 7)).toBe(0);
		expect(numberOr(Number.NaN, 7)).toBeNaN();
		expect(numberOr(Number.POSITIVE_INFINITY, 7)).toBe(
			Number.POSITIVE_INFINITY,
		);
		expect(numberOr("5", undefined)).toBeUndefined();
	});
});
