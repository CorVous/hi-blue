import type { LlmSynthesisProvider } from "../spa/game/llm-synthesis-provider.js";
import { fisherYatesShuffledCopy, pickFrom } from "../spa/game/shuffle.js";
import type { AiId, AiPersona } from "../spa/game/types.js";
import { actionProfileFor } from "./action-preference-bias.js";
import { COLOR_PALETTE } from "./color-palette.js";
import {
	biasSum,
	bucketFor,
	engagementClauseFor,
} from "./engagement-clauses.js";
import {
	PERSONA_GOAL_POOL,
	TEMPERAMENT_POOL,
	TYPING_QUIRK_POOL,
} from "./pools.js";

const NAME_CHARS = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
const NAME_LENGTH = 4;
const PERSONA_COUNT = 3;
const RANDOM_NAME_ATTEMPTS_BEFORE_ENUMERATING = 64;
const EXTRA_TYPING_QUIRK_DIE_SIDES = 6;

function generatePersonaName(
	rng: () => number,
	taken: ReadonlySet<string>,
): string {
	for (
		let attempt = 0;
		attempt < RANDOM_NAME_ATTEMPTS_BEFORE_ENUMERATING;
		attempt++
	) {
		const name = Array.from({ length: NAME_LENGTH }, () =>
			pickFrom(rng, NAME_CHARS),
		).join("");
		if (!taken.has(name)) return name;
	}
	return firstUnusedNameInOrder(taken);
}

function firstUnusedNameInOrder(taken: ReadonlySet<string>): string {
	for (const a of NAME_CHARS) {
		for (const b of NAME_CHARS) {
			for (const c of NAME_CHARS) {
				for (const d of NAME_CHARS) {
					const candidate = a + b + c + d;
					if (!taken.has(candidate)) return candidate;
				}
			}
		}
	}
	throw new Error("Exhausted persona-name space");
}

function buildBlurb({ id, temperaments, personaGoal }: PersonaTraits): string {
	const [t1, t2] = temperaments;
	const temperamentSentence =
		t1 === t2 ? `${id} is intensely ${t1}.` : `${id} is ${t1} and ${t2}.`;
	return `${temperamentSentence} ${personaGoal}`;
}

function buildFallbackVoiceExamples([t1, t2]: [string, string]): string[] {
	return [
		`Something ${t1} just to set a tone.`,
		`A ${t2} remark in the same breath.`,
		`One more line that sounds the same.`,
	];
}

function rollsTopFace(rng: () => number, sides: number): boolean {
	return Math.floor(rng() * sides) + 1 === sides;
}

function drawWithoutReplacement<T>(remaining: T[], rng: () => number): T {
	const [drawn] = remaining.splice(Math.floor(rng() * remaining.length), 1);
	return drawn as T;
}

interface PersonaTraits {
	id: AiId;
	temperaments: [string, string];
	personaGoal: string;
	typingQuirks: [string, string, ...string[]];
}

function rollTraits(rng: () => number, id: AiId): PersonaTraits {
	const temperaments: [string, string] = [
		pickFrom(rng, TEMPERAMENT_POOL),
		pickFrom(rng, TEMPERAMENT_POOL),
	];
	const personaGoal = pickFrom(rng, PERSONA_GOAL_POOL);
	const unusedQuirks = [...TYPING_QUIRK_POOL];
	const typingQuirks: PersonaTraits["typingQuirks"] = [
		drawWithoutReplacement(unusedQuirks, rng),
		drawWithoutReplacement(unusedQuirks, rng),
	];
	while (
		unusedQuirks.length > 0 &&
		rollsTopFace(rng, EXTRA_TYPING_QUIRK_DIE_SIDES)
	) {
		typingQuirks.push(drawWithoutReplacement(unusedQuirks, rng));
	}
	return { id, temperaments, personaGoal, typingQuirks };
}

export async function generatePersonas(
	rng: () => number = Math.random,
	llm?: LlmSynthesisProvider,
	opts?: { engagementClauses?: boolean; actionProfiles?: boolean },
): Promise<Record<AiId, AiPersona>> {
	const names = new Set<string>();
	for (let i = 0; i < PERSONA_COUNT; i++) {
		names.add(generatePersonaName(rng, names));
	}
	const colors = fisherYatesShuffledCopy(COLOR_PALETTE, rng);
	const allTraits = [...names].map((name) => rollTraits(rng, name));

	const synthesis = await llm?.synthesizePersonas(allTraits);
	const synthesizedById = new Map(synthesis?.personas.map((p) => [p.id, p]));

	const personas: Record<AiId, AiPersona> = {};
	for (const [i, traits] of allTraits.entries()) {
		const { id, temperaments, personaGoal, typingQuirks } = traits;
		const [t1, t2] = temperaments;
		const synthesized = synthesizedById.get(id);
		let blurb = synthesized?.blurb ?? buildBlurb(traits);
		if (opts?.engagementClauses) {
			blurb = `${blurb} ${engagementClauseFor(id, t1, t2)}`;
			console.log(
				`[engagement] *${id} temperaments=[${t1},${t2}] sum=${biasSum(t1, t2)} bucket=${bucketFor(t1, t2)}`,
			);
		}
		personas[id] = {
			id,
			name: id,
			color: colors[i] as string,
			temperaments,
			personaGoal,
			typingQuirks,
			blurb,
			voiceExamples:
				synthesized?.voiceExamples ?? buildFallbackVoiceExamples(temperaments),
			...(opts?.actionProfiles
				? { actionProfile: actionProfileFor(id, t1, t2) }
				: {}),
		};
	}
	return personas;
}
