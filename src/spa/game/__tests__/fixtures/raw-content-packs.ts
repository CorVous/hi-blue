import type {
	RawBinding,
	RawBoundPack,
} from "../../binding-aware-validator.js";
import {
	type BindingSkeleton,
	bindingId,
	type DualBindingPhase,
	obstacleIds,
} from "../../binding-prompt-builder.js";
import type {
	DualBindingContentPackInput,
	DualBindingContentPackProviderResult,
} from "../../content-pack-provider.js";

function rawBinding(
	{ type, objectId, spaceId, itemId }: BindingSkeleton,
	index: number,
	suffix: string,
): RawBinding {
	const id = bindingId(type, index);
	const common = {
		examineDescription: `Something ${index} ${suffix}.`,
		proximityFlavor: `Something ${index} is near.`,
	};
	switch (type) {
		case "carry":
			return {
				id,
				type,
				object: {
					...common,
					id: objectId as string,
					name: `relic ${index} ${suffix}`,
					useOutcome: "{actor} turns it over.",
					placementFlavor: "{actor} sets it down.",
				},
				space: {
					...common,
					id: spaceId as string,
					name: `plinth ${index} ${suffix}`,
				},
			};
		case "use_space":
			return {
				id,
				type,
				space: {
					...common,
					id: spaceId as string,
					name: `panel ${index} ${suffix}`,
					activationFlavor: "The panel wakes.",
					satisfactionFlavor: "The panel is awake.",
					postExamineDescription: "An awake panel.",
					postLookFlavor: "It hums.",
				},
			};
		case "convergence":
			return {
				id,
				type,
				space: {
					...common,
					id: spaceId as string,
					name: `circle ${index} ${suffix}`,
					convergenceTier1Flavor: "One stands in the circle.",
					convergenceTier2Flavor: "Two stand in the circle.",
					convergenceTier1ActorFlavor: "You stand in the circle.",
					convergenceTier2ActorFlavor: "The circle closes.",
				},
			};
		case "use_item":
			return {
				id,
				type,
				item: {
					...common,
					id: itemId as string,
					name: `switch ${index} ${suffix}`,
					useOutcome: "{actor} flicks it.",
					activationFlavor: "The switch clicks on.",
					postExamineDescription: "A switch, on.",
					postLookFlavor: "It glows.",
				},
			};
	}
}

function rawBoundPack(
	phase: DualBindingPhase,
	setting: string,
	suffix: string,
): RawBoundPack {
	return {
		setting,
		wallName: `wall ${suffix}`,
		bindings: phase.bindings.map((b, i) => rawBinding(b, i, suffix)),
		decoys: phase.decoyIds.map((id, i) => ({
			id,
			name: i === 0 ? `lamp ${suffix}` : `Lamp ${suffix}`,
			examineDescription: "A lamp.",
			proximityFlavor: "A lamp is near.",
			useOutcome: "{actor} clicks the lamp.",
		})),
		obstacles: obstacleIds(phase.obstacleCount).map((id, i) => ({
			id,
			name: `crate ${i} ${suffix}`,
			examineDescription: "A crate.",
			shiftFlavor: "The crate slides.",
		})),
	};
}

export function answerWithRawPacks(
	input: DualBindingContentPackInput,
): DualBindingContentPackProviderResult {
	return {
		phases: input.phases.map((phase) => ({
			rawPackA: rawBoundPack(phase, phase.settingA, "A"),
			rawPackB: rawBoundPack(phase, phase.settingB, "B"),
		})),
	};
}
