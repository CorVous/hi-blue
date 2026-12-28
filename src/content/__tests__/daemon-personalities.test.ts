import { describe, expect, it } from "vitest";
import { COLOR_PALETTE } from "../color-palette";
import { DAEMON_PERSONALITIES } from "../daemon-personalities";
import {
	PERSONA_GOAL_POOL,
	TEMPERAMENT_POOL,
	TYPING_QUIRK_POOL,
} from "../pools";

const entries = Object.entries(DAEMON_PERSONALITIES);

describe("DAEMON_PERSONALITIES", () => {
	it("defines exactly four personalities keyed by their id", () => {
		expect(entries).toHaveLength(4);
		for (const [key, persona] of entries) {
			expect(persona.id).toBe(key);
			expect(persona.name).toBe(key);
		}
	});

	it.each(entries)("%s has a 4-char lowercase alphanumeric id", (id) => {
		expect(id).toMatch(/^[a-z0-9]{4}$/);
	});

	it.each(entries)("%s uses a color from the palette", (_id, persona) => {
		expect(COLOR_PALETTE).toContain(persona.color);
	});

	it.each(entries)("%s has two temperaments from the pool", (_id, persona) => {
		expect(persona.temperaments).toHaveLength(2);
		for (const t of persona.temperaments) {
			expect(TEMPERAMENT_POOL).toContain(t);
		}
	});

	it.each(entries)("%s has a persona goal from the pool", (_id, persona) => {
		expect(PERSONA_GOAL_POOL).toContain(persona.personaGoal);
	});

	it.each(
		entries,
	)("%s has 1+ typing quirks from the pool, no repeats", (_id, persona) => {
		expect(persona.typingQuirks.length).toBeGreaterThanOrEqual(2);
		expect(new Set(persona.typingQuirks).size).toBe(
			persona.typingQuirks.length,
		);
		for (const q of persona.typingQuirks) {
			expect(TYPING_QUIRK_POOL).toContain(q);
		}
	});

	it.each(
		entries,
	)("%s has a blurb of 80 to 120 words that names it and avoids meta terms", (id, persona) => {
		const words = persona.blurb.trim().split(/\s+/).length;
		expect(words).toBeGreaterThanOrEqual(80);
		expect(words).toBeLessThanOrEqual(120);
		expect(persona.blurb.startsWith(id)).toBe(true);
		expect(persona.blurb).not.toMatch(/\bAI\b|assistant|\broom\b|color/i);
	});

	it.each(
		entries,
	)("%s has exactly three one-sentence voice examples not naming it", (id, persona) => {
		expect(persona.voiceExamples).toHaveLength(3);
		for (const line of persona.voiceExamples) {
			expect(line).not.toContain(id);
			expect(line.match(/[.!?](\s|$)/g)?.length ?? 0).toBeLessThanOrEqual(1);
			expect(line).not.toMatch(/\broom\b|\bAI\b|assistant/i);
		}
	});

	it("gives every personality a distinct id and color", () => {
		expect(new Set(entries.map(([id]) => id)).size).toBe(4);
		expect(new Set(entries.map(([, p]) => p.color)).size).toBe(4);
	});
});
