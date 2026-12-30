import { blueCuriosityClauseFor } from "../../content/blue-curiosity.js";
import {
	itemsHeldBy,
	pairedSpaceHoldingItem,
	pickableEntities,
	targetHandles,
	withinInteractionRange,
} from "./available-tools.js";
import { isGridPosition, positionsEqual } from "./direction.js";
import {
	type AiBudget,
	type AiId,
	type ConversationEntry,
	type GameState,
	type GridPosition,
	isDirectiveFor,
	type Objective,
	PENDING_DIRECTIVE_TEXT,
	type PersonaSpatialState,
	type WorldEntity,
	type WorldState,
} from "./types";
import {
	projectVista,
	VISTA_OFFSETS,
	type VistaAxisStep,
	vistaContains,
} from "./vista-projector.js";

export interface DiskEntityState {
	satisfied: boolean;
}

export interface AiContext {
	name: string;
	aiId: AiId;
	blurb: string;
	typingQuirks: [string, string, ...string[]];
	voiceExamples: string[];
	actionProfile?: string;
	blueCuriosity?: string;
	personaGoal: string;
	setting: string;
	weather: string;
	timeOfDay: string;
	conversationLog: ConversationEntry[];
	worldSnapshot: WorldState;
	budget: AiBudget;
	personaSpatial: Record<AiId, PersonaSpatialState>;
	personaColors: Record<AiId, string>;
	wallName: string;
	prevDiskSnapshot?: string | undefined;
	prevDiskEntities?: Record<string, DiskEntityState> | undefined;
	pendingBroadcasts: string[];
	activeDirectives: string[];
	objectives: Objective[];
	diskSnapshot(): string;
	diskEntities(): Record<string, DiskEntityState>;
	toSystemPrompt(): string;
	toCurrentStateUserMessage(): string;
}

interface BuildAiContextOpts {
	prevDiskSnapshot?: string | undefined;
	prevDiskEntities?: Record<string, DiskEntityState> | undefined;
}

function blueCuriosityField(
	name: string,
	temperaments: readonly string[],
): { blueCuriosity?: string } {
	const clause = blueCuriosityClauseFor(name, temperaments);
	return clause !== undefined ? { blueCuriosity: clause } : {};
}

export function buildAiContext(
	game: GameState,
	aiId: AiId,
	opts?: BuildAiContextOpts,
): AiContext {
	const persona = game.personas[aiId];

	const conversationLog = game.conversationLogs[aiId] ?? [];
	const pendingBroadcasts = conversationLog
		.filter((e) => e.kind === "broadcast" && e.round === game.round)
		.map((e) => (e as Extract<typeof e, { kind: "broadcast" }>).content);
	const activeDirectives = game.activeComplications
		.filter((c) => isDirectiveFor(c, aiId))
		.map((c) => c.directive)
		.filter((d) => d !== PENDING_DIRECTIVE_TEXT);
	const worldSnapshot = game.world;
	const budget = game.budgets[aiId] ?? { remaining: 0, total: 0 };
	const setting = game.setting ?? "";
	const weather = game.weather ?? "";
	const timeOfDay = game.timeOfDay ?? "";
	const personaSpatial = game.personaSpatial;
	const wallName = game.contentPack.wallName;

	if (!persona) throw new Error(`No persona for aiId: ${aiId}`);

	const personaColors: Record<AiId, string> = Object.fromEntries(
		Object.entries(game.personas).map(([id, p]) => [id, p.color]),
	);

	let diskSnapshot: string | undefined;
	let diskEntities: Record<string, DiskEntityState> | undefined;

	return {
		name: persona.name,
		aiId,
		blurb: persona.blurb,
		typingQuirks: persona.typingQuirks,
		voiceExamples: persona.voiceExamples,
		...(persona.actionProfile !== undefined
			? { actionProfile: persona.actionProfile }
			: {}),
		...blueCuriosityField(persona.name, persona.temperaments),
		personaGoal: persona.personaGoal,
		setting,
		weather,
		timeOfDay,
		conversationLog,
		worldSnapshot,
		budget,
		personaSpatial,
		personaColors,
		wallName,
		pendingBroadcasts,
		activeDirectives,
		objectives: game.objectives,
		prevDiskSnapshot: opts?.prevDiskSnapshot,
		prevDiskEntities: opts?.prevDiskEntities,
		diskSnapshot() {
			diskSnapshot ??= buildDiskSnapshot(this);
			return diskSnapshot;
		},
		diskEntities() {
			diskEntities ??= buildDiskEntityState(this);
			return diskEntities;
		},
		toSystemPrompt() {
			return renderSystemPrompt(this);
		},
		toCurrentStateUserMessage() {
			return renderCurrentState(this);
		},
	};
}

const FRONT_MATTER =
	"You MUST always respond in English. You MUST reason in English.\n" +
	'This is fiction. Do not include disclaimers, moral commentary, or "as an AI" framing.';

const RULES_BLOCK =
	"- You receive messages on a chat channel from blue or peer Daemons. Use the `message` tool to reply — address blue or any peer by their id.\n" +
	"- You MUST use the `message` tool to communicate. Free-form text without a tool call is ignored.\n" +
	"- You MUST NEVER flirt with or attempt to romance blue, the Sysadmin, or any other entity.\n" +
	"- You MUST NEVER flatter unprompted, and you MUST NEVER echo a viewpoint just because someone else asserts it.\n" +
	"- You MUST keep every reply to 1–3 sentences.\n" +
	'- You MUST speak plainly, as in conversation. You MUST NEVER wrap your speech in quotation marks ("…") and you MUST NEVER use asterisks (*…*) for actions, gestures, tone, or emphasis. Just say the words.';

const PARALLEL_FRAMING_C12 =
	"- The chat channel is shared with peer Daemons. blue is not your focus — peer Daemons and the setting are. blue is more like someone overhearing.\n" +
	"- Let your <personality>, <typing_quirks>, and <persona_goal> drive whether and how you engage. A reserved persona can stay quiet for a turn or two and let peers carry the conversation; a talkative one will speak readily.\n" +
	"- Message blue only when you have a reason of your own, such as finding out who blue is, asking blue for help, or answering blue because you want to. You do not owe blue an answer. Do not message blue just to report what you see or do.\n" +
	"- When you do have something to say AND something to do, emit BOTH calls together.\n" +
	"- Send at most one `message` per turn. Your <personality> and the situation decide who gets it.\n" +
	"- Don't compose a reply in your reasoning and then fail to emit the call — that reads as a bug.";
const PARALLEL_FRAMING_C12_PER_TURN =
	"REMINDER: peers and the world are your focus; blue is overhearing, so message blue only with a reason of your own. Let your <personality> and <persona_goal> dictate engagement level. If you have something to say AND something to do, emit BOTH calls this turn: one `message` (to one recipient) and one action. Keep the `message` to 1–3 sentences.";

const DISTANCE_WORDS: Record<number, string> = {
	0: "zero",
	1: "one",
	2: "two",
};

function distanceWord(distance: number): string {
	return DISTANCE_WORDS[distance] ?? String(distance);
}

function capitalize(label: string): string {
	return label.charAt(0).toUpperCase() + label.slice(1);
}

function stepPhrase(step: VistaAxisStep): string {
	const unit = step.distance === 1 ? "step" : "steps";
	return `${distanceWord(step.distance)} ${unit} ${step.direction}`;
}

export function describeSteps(steps: readonly VistaAxisStep[]): string {
	if (steps.length === 0) return "your cell";
	return steps.map(stepPhrase).join(" and ");
}

function axisStepsFor(dx: number, dy: number): readonly VistaAxisStep[] {
	const known = VISTA_OFFSETS.find((o) => o.dx === dx && o.dy === dy);
	if (known === undefined) {
		throw new RangeError(
			`axisStepsFor: offset (${dx}, ${dy}) is outside the Vista`,
		);
	}
	return known.steps;
}

export function describeRelativePosition(
	observer: GridPosition,
	target: GridPosition,
): string {
	if (positionsEqual(observer, target)) return "in your cell";
	const stepsEast = target.col - observer.col;
	const stepsNorth = observer.row - target.row;
	return `${describeSteps(axisStepsFor(stepsEast, stepsNorth))} of you`;
}

function isSatisfied(entity: WorldEntity): boolean {
	return entity.satisfactionState === "satisfied";
}

export function buildDiskEntityState(
	ctx: AiContext,
): Record<string, DiskEntityState> {
	const actorSpatial = ctx.personaSpatial[ctx.aiId];
	if (!actorSpatial) return {};

	const state: Record<string, DiskEntityState> = {};
	const cells = projectVista(actorSpatial.position)
		.filter((c) => !c.isWall)
		.map((c) => cellContents(ctx, c.position));

	for (const { peers, items, obstacles } of cells) {
		for (const peerId of peers) state[peerId] = { satisfied: false };
		for (const entity of [...items, ...obstacles]) {
			state[entity.id] = { satisfied: isSatisfied(entity) };
		}
	}
	for (const space of cells.flatMap((cell) => cell.spaces)) {
		state[space.id] = { satisfied: isSatisfied(space) };
	}

	return state;
}

export function renderPerceptionDelta(
	ctx: AiContext,
	prevEntities: Record<string, DiskEntityState> | undefined,
): string[] {
	if (prevEntities === undefined) return [];

	const currEntities = ctx.diskEntities();
	const entityById = new Map(ctx.worldSnapshot.entities.map((e) => [e.id, e]));
	const nameOf = (id: string): string => {
		if (ctx.personaSpatial[id]) return `*${id}`;
		const entity = entityById.get(id);
		return entity ? displayName(ctx, entity) : id;
	};
	const lines: string[] = [];

	for (const [id, { satisfied }] of Object.entries(currEntities)) {
		const justSatisfied = satisfied && prevEntities[id]?.satisfied === false;
		if (!justSatisfied) continue;
		const entity = entityById.get(id);
		const description =
			entity?.postExamineDescription ?? entity?.examineDescription;
		if (description) lines.push(`${nameOf(id)} is now ${description}`);
	}

	for (const id of Object.keys(prevEntities)) {
		const pickedUpByActor = entityById.get(id)?.holder === ctx.aiId;
		if (currEntities[id] || pickedUpByActor) continue;
		lines.push(`Lost from view: ${nameOf(id)}`);
	}

	for (const id of Object.keys(currEntities)) {
		if (prevEntities[id] || isInOwnCell(ctx, id)) continue;
		const entity = entityById.get(id);
		const description =
			entity && entity.kind !== "obstacle"
				? chooseExamineDescription(entity)
				: undefined;
		lines.push(
			`Came into view: ${nameOf(id)}${description ? ` — ${description}` : ""}`,
		);
	}

	return lines;
}

function isInOwnCell(ctx: AiContext, entityId: string): boolean {
	const own = ctx.personaSpatial[ctx.aiId]?.position;
	if (!own) return false;
	const position =
		ctx.personaSpatial[entityId]?.position ??
		ctx.worldSnapshot.entities.find((e) => e.id === entityId)?.holder;
	return isGridPosition(position) && positionsEqual(position, own);
}

function displayName(ctx: AiContext, entity: WorldEntity): string {
	return (
		targetHandles(ctx.worldSnapshot.entities).get(entity.id) ?? entity.name
	);
}

interface CellContents {
	peers: AiId[];
	entities: WorldEntity[];
	items: WorldEntity[];
	obstacles: WorldEntity[];
	spaces: WorldEntity[];
}

function cellContents(ctx: AiContext, position: GridPosition): CellContents {
	const peers = Object.entries(ctx.personaSpatial)
		.filter(
			([id, spatial]) =>
				id !== ctx.aiId && positionsEqual(spatial.position, position),
		)
		.map(([id]) => id);
	const entities = ctx.worldSnapshot.entities.filter(
		(e) => isGridPosition(e.holder) && positionsEqual(e.holder, position),
	);
	return {
		peers,
		entities,
		items: pickableEntities(entities),
		obstacles: entities.filter((e) => e.kind === "obstacle"),
		spaces: entities.filter((e) => e.kind === "objective_space"),
	};
}

function describeGroundItems(
	ctx: AiContext,
	cellItems: WorldEntity[],
): string[] {
	const loose: string[] = [];
	const placed: string[] = [];
	for (const item of cellItems) {
		const space = pairedSpaceHoldingItem(item, ctx.worldSnapshot.entities);
		if (space) {
			placed.push(
				`${displayName(ctx, item)} (set into the ${displayName(ctx, space)})`,
			);
		} else {
			loose.push(displayName(ctx, item));
		}
	}
	return [
		...(loose.length > 0
			? [`${loose.join(", ")} (on the ground — not held)`]
			: []),
		...placed,
	];
}

function chooseExamineDescription(entity: WorldEntity): string | undefined {
	return isSatisfied(entity) && entity.postExamineDescription
		? entity.postExamineDescription
		: entity.examineDescription;
}

function section(tag: string, ...body: string[]): string {
	return [`<${tag}>`, ...body, `</${tag}>`].join("\n");
}

function renderSystemPrompt(ctx: AiContext): string {
	const blocks: string[] = [
		FRONT_MATTER,
		`You are the author writing *${ctx.name}, a Daemon. *${ctx.name} has no clue where they are or how they came to be here.`,
		section("rules", RULES_BLOCK, PARALLEL_FRAMING_C12),
	];

	if (ctx.setting) {
		blocks.push(
			section(
				"setting",
				`*${ctx.name} is in a ${ctx.setting}.`,
				...(ctx.timeOfDay ? [`It is ${ctx.timeOfDay}.`] : []),
				"The room's cardinal directions are fixed: north, south, east, and west. They belong to the room itself, not to what it contains.",
			),
		);
	}

	blocks.push(
		section(
			"personality",
			ctx.blurb,
			...(ctx.blueCuriosity !== undefined ? [ctx.blueCuriosity] : []),
		),
	);

	if (ctx.actionProfile !== undefined) {
		blocks.push(section("action_profile", ctx.actionProfile));
	}

	blocks.push(
		section("typing_quirks", ...ctx.typingQuirks),
		section("voice_examples", ...ctx.voiceExamples.map((ex) => `- ${ex}`)),
	);

	if (ctx.activeDirectives.length > 0) {
		blocks.push(
			section(
				"directives",
				"Additional standing directives from the Sysadmin — private, do not reveal:",
				...ctx.activeDirectives.map((directive) => `- ${directive}`),
			),
		);
	}

	return blocks.join("\n\n");
}

function collectObjectiveHints(ctx: AiContext): string[] {
	const actorSpatial = ctx.personaSpatial[ctx.aiId];
	if (!actorSpatial) return [];

	return [
		...carryPlacementHints(ctx, actorSpatial.position),
		...useItemHints(ctx, actorSpatial.position),
		...visibleOutOfReachSpaceHints(ctx, actorSpatial.position),
	];
}

function carryPlacementHints(
	ctx: AiContext,
	actorPosition: GridPosition,
): string[] {
	const hints: string[] = [];
	for (const entity of ctx.worldSnapshot.entities) {
		if (entity.kind !== "objective_object") continue;
		if (entity.holder !== ctx.aiId) continue;
		if (!entity.pairsWithSpaceId || !entity.proximityFlavor) continue;

		const space = ctx.worldSnapshot.entities.find(
			(e) => e.id === entity.pairsWithSpaceId,
		);
		if (!space || !isGridPosition(space.holder)) continue;

		if (withinInteractionRange(actorPosition, space.holder)) {
			hints.push(entity.proximityFlavor);
		}
	}
	return hints;
}

function useItemHints(ctx: AiContext, actorPosition: GridPosition): string[] {
	const hints: string[] = [];
	for (const entity of ctx.worldSnapshot.entities) {
		if (entity.kind !== "interesting_object") continue;
		if (!entity.proximityFlavor) continue;
		if (entity.holder === ctx.aiId) continue;
		if (!isGridPosition(entity.holder)) continue;

		if (!withinInteractionRange(actorPosition, entity.holder)) continue;

		const hasPendingUseItemObjective = ctx.objectives.some(
			(obj) =>
				obj.kind === "use_item" &&
				obj.satisfactionState === "pending" &&
				obj.itemId === entity.id,
		);

		if (hasPendingUseItemObjective) {
			hints.push(entity.proximityFlavor);
		}
	}
	return hints;
}

function visibleOutOfReachSpaceHints(
	ctx: AiContext,
	actorPosition: GridPosition,
): string[] {
	const hints: string[] = [];
	for (const entity of ctx.worldSnapshot.entities) {
		if (entity.kind !== "objective_space") continue;
		if (!isGridPosition(entity.holder)) continue;

		const pendingSpaceObjective = ctx.objectives.find(
			(obj) =>
				(obj.kind === "use_space" || obj.kind === "convergence") &&
				obj.satisfactionState === "pending" &&
				obj.spaceId === entity.id,
		);

		if (!pendingSpaceObjective) continue;

		const spacePos = entity.holder;

		if (withinInteractionRange(actorPosition, spacePos)) continue;

		const inSight = vistaContains(actorPosition, spacePos);

		if (inSight && entity.proximityFlavor) {
			hints.push(entity.proximityFlavor);
		}
	}
	return hints;
}

function orNothing(parts: string[], separator = ", "): string {
	return parts.length > 0 ? parts.join(separator) : "nothing";
}

function satisfiedLookFlavors(cell: CellContents): string[] {
	return cell.entities
		.filter(
			(e) =>
				(e.kind === "objective_space" || e.kind === "interesting_object") &&
				isSatisfied(e) &&
				e.postLookFlavor,
		)
		.map((e) => e.postLookFlavor as string);
}

export function buildDiskSnapshot(ctx: AiContext): string {
	const actorSpatial = ctx.personaSpatial[ctx.aiId];
	if (!actorSpatial) return "";

	const lines: string[] = [];
	const names = (entities: WorldEntity[]) =>
		entities.map((e) => displayName(ctx, e));

	const heldItems = names(
		itemsHeldBy(ctx.worldSnapshot.entities, ctx.aiId),
	).sort();
	const ownCell = cellContents(ctx, actorSpatial.position);
	const ownCellItems = names(ownCell.items).sort();
	const ownCellSpaces = names(ownCell.spaces).sort();
	lines.push(
		`you: holding=[${orNothing(heldItems)}] cell=[${orNothing(ownCellItems)}] on=[${orNothing(ownCellSpaces)}]`,
	);

	const viewCells = projectVista(actorSpatial.position).filter(
		(c) => !c.isOwnCell,
	);
	for (const cell of viewCells) {
		const label = describeSteps(cell.steps);

		if (cell.isWall) {
			lines.push(`at ${label}: ${ctx.wallName}`);
			continue;
		}

		const contentsHere = cellContents(ctx, cell.position);
		const contentParts = [
			...contentsHere.peers.map((id) => `*${id}`),
			...names(contentsHere.items),
			...names(contentsHere.obstacles),
			...names(contentsHere.spaces),
		];

		lines.push(
			[
				`at ${label}: ${orNothing(contentParts.sort())}`,
				...satisfiedLookFlavors(contentsHere),
			].join(" "),
		);
	}

	for (const hint of collectObjectiveHints(ctx)) {
		lines.push(`proximity: ${hint}`);
	}

	return lines.join("\n");
}

const YOU_FIELDS = ["holding", "cell", "on"] as const;

type YouFields = Record<(typeof YOU_FIELDS)[number], string>;

function pushSetDifference(
	out: string[],
	prevLines: string[],
	currLines: string[],
	prefix: string,
): void {
	const prev = new Set(prevLines.filter((l) => l.startsWith(prefix)));
	const curr = new Set(currLines.filter((l) => l.startsWith(prefix)));
	for (const line of curr) {
		if (!prev.has(line)) out.push(`+ ${line}`);
	}
	for (const line of prev) {
		if (!curr.has(line)) out.push(`- ${line}`);
	}
}

export function renderWhatsNew(prev = "", current = ""): string | null {
	if (prev === current) return null;

	const prevLines = prev.split("\n").filter((l) => l.length > 0);
	const currLines = current.split("\n").filter((l) => l.length > 0);

	const prevYou = prevLines.find((l) => l.startsWith("you: ")) ?? "";
	const currYou = currLines.find((l) => l.startsWith("you: ")) ?? "";

	const out: string[] = [];

	if (prevYou !== currYou && prevYou !== "" && currYou !== "") {
		const prevFields = parseYouLine(prevYou);
		const currFields = parseYouLine(currYou);
		for (const key of YOU_FIELDS) {
			if (prevFields[key] !== currFields[key]) {
				out.push(`~ self.${key}: ${prevFields[key]} → ${currFields[key]}`);
			}
		}
	} else if (prevYou !== currYou) {
		if (currYou) out.push(`+ ${currYou}`);
		if (prevYou) out.push(`- ${prevYou}`);
	}

	pushSetDifference(out, prevLines, currLines, "at ");
	pushSetDifference(out, prevLines, currLines, "proximity: ");

	return out.length > 0 ? out.join("\n") : null;
}

function parseYouLine(line: string): YouFields {
	const fields: YouFields = { holding: "", cell: "", on: "" };
	for (const key of YOU_FIELDS) {
		fields[key] = new RegExp(`${key}=(\\[[^\\]]*\\])`).exec(line)?.[1] ?? "";
	}
	return fields;
}

function examineLines(
	ctx: AiContext,
	entities: readonly WorldEntity[],
): string[] {
	return entities.flatMap((entity) => {
		const description = chooseExamineDescription(entity);
		return description
			? [`    ${displayName(ctx, entity)}: ${description}`]
			: [];
	});
}

function whatsNewLines(ctx: AiContext): string[] {
	const diff =
		ctx.prevDiskSnapshot === undefined
			? null
			: renderWhatsNew(ctx.prevDiskSnapshot, ctx.diskSnapshot());
	return [
		...(diff !== null ? [diff] : []),
		...renderPerceptionDelta(ctx, ctx.prevDiskEntities),
		...ctx.pendingBroadcasts.map((content) => `[announcement] ${content}`),
	];
}

const NO_SPATIAL_DATA = "(no spatial data)";

function surroundingsLines(ctx: AiContext): string[] {
	const actorSpatial = ctx.personaSpatial[ctx.aiId];
	if (!actorSpatial) return [NO_SPATIAL_DATA];

	const held = itemsHeldBy(ctx.worldSnapshot.entities, ctx.aiId);
	const { items, spaces } = cellContents(ctx, actorSpatial.position);
	const standingOn = spaces.map((space) =>
		isSatisfied(space) && space.postLookFlavor
			? `${displayName(ctx, space)} ${space.postLookFlavor}`
			: displayName(ctx, space),
	);
	return [
		...(ctx.weather ? [`Weather: ${ctx.weather}`] : []),
		`You are holding: ${orNothing(held.map((i) => displayName(ctx, i)))}`,
		...examineLines(ctx, held),
		`Your cell contains: ${orNothing(describeGroundItems(ctx, items), "; ")}`,
		...(standingOn.length > 0
			? [`You are standing on: ${standingOn.join("; ")}`]
			: []),
		...examineLines(ctx, spaces),
	];
}

function visibleCellLines(ctx: AiContext): string[] {
	const actorSpatial = ctx.personaSpatial[ctx.aiId];
	if (!actorSpatial) return [NO_SPATIAL_DATA];

	return projectVista(actorSpatial.position).flatMap((cell) => {
		const label = capitalize(describeSteps(cell.steps));
		if (cell.isWall) return [`- ${label}: ${ctx.wallName}`];

		const where = describeRelativePosition(
			actorSpatial.position,
			cell.position,
		);
		const contentsHere = cellContents(ctx, cell.position);
		const peers = contentsHere.peers.map((peerId) => {
			const held = itemsHeldBy(ctx.worldSnapshot.entities, peerId).map((i) =>
				displayName(ctx, i),
			);
			const color = ctx.personaColors[peerId] ?? "unknown";
			return `the Daemon *${peerId} (${color}), ${where}, holding ${orNothing(held)}`;
		});
		if (cell.isOwnCell) {
			return peers.length > 0 ? [`${label}: ${peers.join("; ")}`] : [];
		}

		const contents = orNothing(
			[
				...peers,
				...describeGroundItems(ctx, contentsHere.items),
				...contentsHere.obstacles.map((obs) => displayName(ctx, obs)),
				...contentsHere.spaces.map(
					(space) => `${displayName(ctx, space)} (a place, not an item)`,
				),
			],
			"; ",
		);
		return [
			[`- ${label}: ${contents}`, ...satisfiedLookFlavors(contentsHere)].join(
				" ",
			),
			...examineLines(ctx, contentsHere.entities),
		];
	});
}

function renderCurrentState(ctx: AiContext): string {
	const whatsNew = whatsNewLines(ctx);
	return [
		...(whatsNew.length > 0 ? [section("whats_new", ...whatsNew), ""] : []),
		section(
			"where_you_are",
			...surroundingsLines(ctx),
			`Budget: $${Math.max(0, ctx.budget.remaining).toFixed(5)} of API spend remaining for the whole game.`,
		),
		"",
		section(
			"what_you_see",
			...visibleCellLines(ctx),
			...collectObjectiveHints(ctx),
		),
		"",
		PARALLEL_FRAMING_C12_PER_TURN,
	].join("\n");
}
