import type { BindingSkeleton } from "./binding-prompt-builder.js";
import { bindingId, obstacleIds } from "./binding-prompt-builder.js";
import type {
	PackLabel,
	ValidationError,
	ValidationResult,
} from "./content-pack-validation.js";
import {
	findMatchedUseTellKeywords,
	USE_CUE_KEYWORD_HINTS,
} from "./content-pack-validation.js";

export interface RawBindingEntity {
	id?: string;
	name?: string;
	examineDescription?: string;
	useOutcome?: string;
	placementFlavor?: string;
	proximityFlavor?: string;
	activationFlavor?: string;
	satisfactionFlavor?: string;
	postExamineDescription?: string;
	postLookFlavor?: string;
	convergenceTier1Flavor?: string;
	convergenceTier2Flavor?: string;
	convergenceTier1ActorFlavor?: string;
	convergenceTier2ActorFlavor?: string;
	shiftFlavor?: string;
	pairsWithSpaceId?: string;
	useAvailable?: boolean;
	[key: string]: unknown;
}

export interface RawBinding {
	id?: string;
	type?: string;
	object?: RawBindingEntity;
	space?: RawBindingEntity;
	item?: RawBindingEntity;
}

interface RawDecoy {
	id?: string;
	name?: string;
	examineDescription?: string;
	proximityFlavor?: string;
	useOutcome?: string;
	[key: string]: unknown;
}

interface RawObstacle {
	id?: string;
	name?: string;
	examineDescription?: string;
	shiftFlavor?: string;
	[key: string]: unknown;
}

export interface RawBoundPack {
	setting?: string;
	wallName?: string;
	bindings?: RawBinding[];
	decoys?: RawDecoy[];
	obstacles?: RawObstacle[];
}

export interface ValidationSchedule {
	skeletons: BindingSkeleton[];
	decoys: { id: string }[];
	obstacleCount: number;
}

export const CONVERGENCE_TIER_FIELDS = [
	"convergenceTier1Flavor",
	"convergenceTier2Flavor",
	"convergenceTier1ActorFlavor",
	"convergenceTier2ActorFlavor",
] as const;

export const ACTIVATION_OUTCOME_FIELDS = [
	"activationFlavor",
	"satisfactionFlavor",
	"postExamineDescription",
	"postLookFlavor",
] as const;

const CARRY_OBJECT_REQUIRED_FIELDS = [
	"name",
	"examineDescription",
	"useOutcome",
	"placementFlavor",
	"proximityFlavor",
];
const CARRY_SPACE_REQUIRED_FIELDS = [
	"name",
	"examineDescription",
	"proximityFlavor",
];
const CARRY_SPACE_FORBIDDEN_FIELDS = [
	...ACTIVATION_OUTCOME_FIELDS,
	...CONVERGENCE_TIER_FIELDS,
];

const USE_SPACE_REQUIRED_FIELDS = [
	"name",
	"examineDescription",
	"proximityFlavor",
	...ACTIVATION_OUTCOME_FIELDS,
];
const USE_SPACE_FORBIDDEN_FIELDS = [
	...CONVERGENCE_TIER_FIELDS,
	"pairsWithSpaceId",
	"placementFlavor",
];

const USE_ITEM_REQUIRED_FIELDS = [
	"name",
	"examineDescription",
	"proximityFlavor",
	"useOutcome",
	"activationFlavor",
	"postExamineDescription",
	"postLookFlavor",
];

const CONVERGENCE_SPACE_REQUIRED_FIELDS = [
	"name",
	"examineDescription",
	"proximityFlavor",
	...CONVERGENCE_TIER_FIELDS,
];
const CONVERGENCE_SPACE_FORBIDDEN_FIELDS = [
	...ACTIVATION_OUTCOME_FIELDS,
	"useAvailable",
];

const DECOY_REQUIRED_FIELDS = [
	"name",
	"examineDescription",
	"proximityFlavor",
	"useOutcome",
];
const DECOY_FORBIDDEN_FIELDS = [
	"activationFlavor",
	"postExamineDescription",
	"postLookFlavor",
];

const PACK_REQUIRED_FIELDS = ["setting", "wallName"] as const;

const OBSTACLE_REQUIRED_FIELDS = ["name", "examineDescription", "shiftFlavor"];

type RetryTarget = ValidationError["retryUnit"];

const WHOLE_PACK_RETRY_UNIT: RetryTarget = {
	kind: "objective-pair",
	pairId: "",
};

type Report = (error: Omit<ValidationError, "retryUnit">) => void;

type ReporterFor = (retryUnit: RetryTarget) => Report;

function reporter(errors: ValidationError[], retryUnit: RetryTarget): Report {
	return (error) => {
		errors.push({ ...error, retryUnit });
	};
}

function hasText(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function quotedList(words: readonly string[]): string {
	return words.map((word) => `"${word}"`).join(", ");
}

interface FieldRules {
	noun: string;
	required: readonly string[];
	forbidden?: readonly string[];
	forbiddenReason?: string;
}

function checkFields(
	entity: Record<string, unknown>,
	entityId: string,
	{ noun, required, forbidden = [], forbiddenReason = "" }: FieldRules,
	report: Report,
): void {
	for (const field of required) {
		if (hasText(entity[field])) continue;
		report({
			entityId,
			field,
			rule: "missing-field",
			message: `${noun} ${entityId}: missing required field "${field}"`,
		});
	}
	for (const field of forbidden) {
		if (entity[field] === undefined) continue;
		report({
			entityId,
			field,
			rule: "binding-forbidden-field",
			message: `${noun} ${entityId}: field "${field}" is forbidden${forbiddenReason}`,
		});
	}
}

type ExtraCheck = (
	entity: RawBindingEntity,
	entityId: string,
	report: Report,
) => void;

interface BindingEntityRule {
	subKey: "object" | "space" | "item";
	expectedId: (sk: BindingSkeleton) => string | undefined;
	shape: (id: string) => string;
	required: readonly string[];
	forbidden?: readonly string[];
	extraCheck?: ExtraCheck;
}

interface BindingRule {
	label: string;
	retryUnit: (bindingIndex: number) => RetryTarget;
	entities: readonly BindingEntityRule[];
}

const requireActorInPlacement: ExtraCheck = (entity, entityId, report) => {
	if (!hasText(entity.placementFlavor)) return;
	if (entity.placementFlavor.includes("{actor}")) return;
	report({
		entityId,
		field: "placementFlavor",
		rule: "actor-presence",
		message: `Carry object ${entityId}: placementFlavor must contain "{actor}"`,
	});
};

function requireUseCue(label: string): ExtraCheck {
	return ({ examineDescription }, entityId, report) => {
		if (!hasText(examineDescription)) return;
		if (findMatchedUseTellKeywords(examineDescription).length > 0) return;
		report({
			entityId,
			field: "examineDescription",
			rule: "verb-of-activation",
			message: `${label} ${entityId}: examineDescription must contain at least one use-cue keyword (e.g. ${quotedList(USE_CUE_KEYWORD_HINTS)}). Current text: ${JSON.stringify(examineDescription)}`,
		});
	};
}

const BINDING_RULES: Readonly<Record<BindingSkeleton["type"], BindingRule>> = {
	carry: {
		label: "Carry",
		retryUnit: (i) => ({
			kind: "carry-binding",
			bindingId: bindingId("carry", i),
		}),
		entities: [
			{
				subKey: "object",
				expectedId: (sk) => sk.objectId,
				shape: (id) =>
					`{ "type": "carry", "object": { "id": "${id}", "name": ..., "examineDescription": ..., ... }, "space": { ... } }`,
				required: CARRY_OBJECT_REQUIRED_FIELDS,
				extraCheck: requireActorInPlacement,
			},
			{
				subKey: "space",
				expectedId: (sk) => sk.spaceId,
				shape: (id) =>
					`{ "type": "carry", "object": { ... }, "space": { "id": "${id}", "name": ..., "examineDescription": ..., ... } }`,
				required: CARRY_SPACE_REQUIRED_FIELDS,
				forbidden: CARRY_SPACE_FORBIDDEN_FIELDS,
			},
		],
	},
	use_space: {
		label: "UseSpace",
		retryUnit: (i) => ({
			kind: "use-space-binding",
			bindingId: bindingId("use_space", i),
		}),
		entities: [
			{
				subKey: "space",
				expectedId: (sk) => sk.spaceId,
				shape: (id) =>
					`{ "type": "use_space", "space": { "id": "${id}", "name": ..., "examineDescription": ..., "activationFlavor": ..., ... } }`,
				required: USE_SPACE_REQUIRED_FIELDS,
				forbidden: USE_SPACE_FORBIDDEN_FIELDS,
				extraCheck: requireUseCue("UseSpace space"),
			},
		],
	},
	use_item: {
		label: "UseItem",
		retryUnit: (i) => ({
			kind: "use-item-binding",
			bindingId: bindingId("use_item", i),
		}),
		entities: [
			{
				subKey: "item",
				expectedId: (sk) => sk.itemId,
				shape: (id) =>
					`{ "type": "use_item", "item": { "id": "${id}", "name": ..., "examineDescription": ..., "useOutcome": ..., ... } }`,
				required: USE_ITEM_REQUIRED_FIELDS,
				extraCheck: requireUseCue("UseItem item"),
			},
		],
	},
	convergence: {
		label: "Convergence",
		retryUnit: (i) => ({
			kind: "convergence-binding",
			bindingId: bindingId("convergence", i),
		}),
		entities: [
			{
				subKey: "space",
				expectedId: (sk) => sk.spaceId,
				shape: (id) =>
					`{ "type": "convergence", "space": { "id": "${id}", "name": ..., "convergenceTier1Flavor": ..., ... } }`,
				required: CONVERGENCE_SPACE_REQUIRED_FIELDS,
				forbidden: CONVERGENCE_SPACE_FORBIDDEN_FIELDS,
			},
		],
	},
};

function validateBindingEntity(
	binding: RawBinding,
	sk: BindingSkeleton,
	label: string,
	entityRule: BindingEntityRule,
	report: Report,
): void {
	const { subKey, required, forbidden = [], extraCheck } = entityRule;
	const entity = binding[subKey];
	const expectedId = entityRule.expectedId(sk) ?? "";
	const shape = entityRule.shape(expectedId);

	if (!entity || typeof entity !== "object") {
		report({
			entityId: expectedId,
			field: subKey,
			rule: "missing-field",
			message:
				`${label} binding: the binding object has no "${subKey}" key. ` +
				`Add a top-level "${subKey}" sub-object with id "${expectedId}". Required shape: ${shape}`,
		});
		return;
	}

	if (entity.id !== expectedId) {
		const actual = entity.id === undefined ? "(missing)" : `"${entity.id}"`;
		report({
			entityId: entity.id ?? "",
			field: "id",
			rule: "wrong-id",
			message:
				`The "${subKey}" sub-object inside this binding must include a top-level string field "id" equal to "${expectedId}". ` +
				`Got ${actual}. Required shape: ${shape}`,
		});
	}
	checkFields(
		entity,
		expectedId,
		{
			noun: "Entity",
			required,
			forbidden,
			forbiddenReason: " for this binding type",
		},
		report,
	);
	extraCheck?.(entity, expectedId, report);
}

function checkListedId(
	noun: string,
	actualId: string | undefined,
	expectedId: string,
	report: Report,
): string {
	if (actualId !== expectedId) {
		report({
			entityId: actualId ?? "",
			field: "id",
			rule: "wrong-id",
			message: `${noun} id "${actualId}" does not match expected id "${expectedId}"`,
		});
	}
	return actualId ?? expectedId;
}

function validateDecoy(
	decoy: RawDecoy,
	expectedId: string,
	report: Report,
): void {
	const entityId = checkListedId("Decoy", decoy.id, expectedId, report);
	checkFields(
		decoy,
		entityId,
		{
			noun: "Decoy",
			required: DECOY_REQUIRED_FIELDS,
			forbidden: DECOY_FORBIDDEN_FIELDS,
		},
		report,
	);
	if (!hasText(decoy.examineDescription)) return;
	const matched = findMatchedUseTellKeywords(decoy.examineDescription);
	if (matched.length === 0) return;
	report({
		entityId,
		field: "examineDescription",
		rule: "verb-of-activation",
		message: `Decoy ${entityId}: examineDescription must NOT contain any use-cue keyword — found forbidden keyword(s): ${quotedList(matched)}. Rewrite the examineDescription using only neutral descriptive language (no activation/control verbs, no control nouns like "lever"/"button"/"switch"/"dial").`,
	});
}

function validateObstacle(
	obstacle: RawObstacle,
	expectedId: string,
	report: Report,
): void {
	const entityId = checkListedId("Obstacle", obstacle.id, expectedId, report);
	checkFields(
		obstacle,
		entityId,
		{ noun: "Obstacle", required: OBSTACLE_REQUIRED_FIELDS },
		report,
	);
	if (hasText(obstacle.shiftFlavor) && obstacle.shiftFlavor.includes("{actor}"))
		report({
			entityId,
			field: "shiftFlavor",
			rule: "actor-exclusion",
			message: `Obstacle ${entityId}: shiftFlavor must not contain "{actor}"`,
		});
}

function validateBoundPack(
	pack: RawBoundPack,
	schedule: ValidationSchedule,
	reporterFor: ReporterFor,
): void {
	const bindings = pack.bindings ?? [];
	const decoys = pack.decoys ?? [];
	const obstacles = pack.obstacles ?? [];
	const reportPack = reporterFor(WHOLE_PACK_RETRY_UNIT);

	for (const field of PACK_REQUIRED_FIELDS) {
		const value = pack[field];
		if (typeof value === "string" && value.trim().length > 0) continue;
		reportPack({
			entityId: "",
			field,
			rule: "missing-field",
			message: `Pack is missing required top-level string field "${field}"`,
		});
	}

	for (const [i, sk] of schedule.skeletons.entries()) {
		const binding = bindings[i];
		if (!binding) {
			reportPack({
				entityId: "",
				field: "bindings",
				rule: "missing-field",
				message: `Binding ${i} is missing`,
			});
			continue;
		}
		const { label, retryUnit, entities } = BINDING_RULES[sk.type];
		const report = reporterFor(retryUnit(i));
		for (const entityRule of entities) {
			validateBindingEntity(binding, sk, label, entityRule, report);
		}
	}

	if (decoys.length !== schedule.decoys.length) {
		reportPack({
			entityId: "",
			field: "decoys",
			rule: "wrong-count",
			message: `Expected ${schedule.decoys.length} decoys, got ${decoys.length}`,
		});
	} else {
		for (const [i, { id }] of schedule.decoys.entries()) {
			const report = reporterFor({ kind: "decoy", decoyId: id });
			const decoy = decoys[i];
			if (decoy) validateDecoy(decoy, id, report);
			else
				report({
					entityId: id,
					field: "decoys",
					rule: "missing-field",
					message: `Decoy ${i} is missing`,
				});
		}
	}

	const expectedObstacleIds = obstacleIds(schedule.obstacleCount);
	if (obstacles.length !== schedule.obstacleCount) {
		reportPack({
			entityId: "",
			field: "obstacles",
			rule: "wrong-count",
			message: `Expected exactly ${schedule.obstacleCount} obstacles (${quotedList(expectedObstacleIds) || "none"}), got ${obstacles.length}`,
		});
	}
	for (const [i, id] of expectedObstacleIds.entries()) {
		const report = reporterFor({ kind: "obstacle", entityId: id });
		const obstacle = obstacles[i];
		if (obstacle) validateObstacle(obstacle, id, report);
		else
			report({
				entityId: id,
				field: "obstacles",
				rule: "missing-field",
				message: `Obstacle ${i} (id="${id}") is missing`,
			});
	}
}

export function validateBoundDualContentPack(
	rawResponse: unknown,
	schedule: ValidationSchedule,
): ValidationResult {
	const errors: ValidationError[] = [];
	const reportRoot = reporter(errors, WHOLE_PACK_RETRY_UNIT);

	if (rawResponse == null || typeof rawResponse !== "object") {
		reportRoot({
			entityId: "",
			field: "<root>",
			rule: "structural",
			message: "Response is not an object",
		});
		return { ok: false, errors };
	}

	const { phases } = rawResponse as { phases?: unknown };
	if (!Array.isArray(phases) || phases.length === 0) {
		reportRoot({
			entityId: "",
			field: "phases",
			rule: "missing-field",
			message: "Response missing 'phases' array",
		});
		return { ok: false, errors };
	}

	const phase = phases[0] as Partial<
		Record<`pack${PackLabel}`, RawBoundPack>
	> | null;
	if (!phase) {
		reportRoot({
			entityId: "",
			field: "phases[0]",
			rule: "structural",
			message: "Phase 0 is missing",
		});
		return { ok: false, errors };
	}

	for (const label of ["A", "B"] as const) {
		const reporterFor: ReporterFor = (retryUnit) =>
			reporter(errors, { ...retryUnit, pack: label });
		const pack = phase[`pack${label}`];
		if (pack && typeof pack === "object") {
			validateBoundPack(pack, schedule, reporterFor);
		} else {
			reporterFor(WHOLE_PACK_RETRY_UNIT)({
				entityId: "",
				field: `pack${label}`,
				rule: "missing-field",
				message: `Phase 0 missing pack${label}`,
			});
		}
	}

	return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
