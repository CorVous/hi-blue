import {
	expect,
	type Locator,
	type Page,
	type Request,
	type Route,
} from "@playwright/test";

const CHAT_COMPLETIONS_PATH = "/v1/chat/completions";

const HELD_RESPONSE_SETTLE_MS = 1_000;

export type WordsFactory = (request: Request) => string[];

type ParsedBody = {
	stream?: boolean;
	response_format?: unknown;
	messages?: Array<{ role?: string; content?: string }>;
} | null;

export type ChatRequestBody = NonNullable<ParsedBody>;

type BodyPredicate = (body: ParsedBody) => boolean;

export function parseRequestBody(request: Request): ParsedBody {
	try {
		return JSON.parse(request.postData() ?? "null") as ParsedBody;
	} catch {
		return null;
	}
}

export function isJsonModeRequest(body: ParsedBody): boolean {
	return (
		body !== null && (body.stream === false || body.response_format != null)
	);
}

export function isGameplayRequest(body: ParsedBody): boolean {
	return !isJsonModeRequest(body);
}

function userMessageContent(body: ParsedBody): string {
	return body?.messages?.[1]?.content ?? "";
}

export function isSynthesisRequest(body: ParsedBody): boolean {
	return userMessageContent(body).startsWith(
		"Synthesize blurbs for these personas:",
	);
}

export function isDualContentPackRequest(body: ParsedBody): boolean {
	return userMessageContent(body).startsWith(
		"Generate a dual A/B content pack for:",
	);
}

export function systemPromptOf(body: ParsedBody): string {
	return body?.messages?.[0]?.content ?? "";
}

export function messageContents(body: ParsedBody): string[] {
	return (body?.messages ?? []).map((message) => message.content ?? "");
}

export function isRequestForDaemon(
	body: ParsedBody,
	daemonName: string,
): boolean {
	return systemPromptOf(body).includes(`writing *${daemonName}, a Daemon.`);
}

export function findRequestForDaemon(
	bodies: ChatRequestBody[],
	daemonName: string,
): ChatRequestBody {
	const body = bodies.find((b) => isRequestForDaemon(b, daemonName));
	expect(
		body,
		`No request body found for ${daemonName}. ` +
			`Captured ${bodies.length} bodies.`,
	).toBeDefined();
	return body as ChatRequestBody;
}

export function recordChatRequests(
	page: Page,
	matches: BodyPredicate,
): ChatRequestBody[] {
	const bodies: ChatRequestBody[] = [];
	page.on("request", (request) => {
		if (!request.url().endsWith(CHAT_COMPLETIONS_PATH)) return;
		const body = parseRequestBody(request);
		if (body !== null && matches(body)) bodies.push(body);
	});
	return bodies;
}

export async function routeChatCompletions(
	page: Page,
	matches: BodyPredicate,
	answer: (route: Route, body: ParsedBody) => Promise<void>,
): Promise<void> {
	await page.route(`**${CHAT_COMPLETIONS_PATH}`, async (route, request) => {
		const body = parseRequestBody(request);
		if (matches(body)) await answer(route, body);
		else await route.fallback();
	});
}

function fulfillJson(
	route: Route,
	status: number,
	payload: unknown,
	headers: Record<string, string> = {},
): Promise<void> {
	return route.fulfill({
		status,
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(payload),
	});
}

export function fulfillApiError(
	route: Route,
	status: number,
	error: { message: string; type?: string; code?: string | number },
	headers?: Record<string, string>,
): Promise<void> {
	return fulfillJson(route, status, { error }, headers);
}

export function fulfillSse(route: Route, body: string): Promise<void> {
	return route.fulfill({
		status: 200,
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			"X-Content-Type-Options": "nosniff",
		},
		body,
	});
}

export function sseBody(...chunks: object[]): string {
	const events = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
	return `${events.join("")}data: [DONE]\n\n`;
}

export function toolCallChunk(
	name: string,
	args: Record<string, string>,
): object {
	return {
		choices: [
			{
				delta: {
					tool_calls: [
						{
							index: 0,
							id: "call_e2e_tc",
							function: { name, arguments: JSON.stringify(args) },
						},
					],
				},
			},
		],
	};
}

export function toolCallSseBody(
	name: string,
	args: Record<string, string>,
): string {
	return sseBody(toolCallChunk(name, args), {
		choices: [{ delta: {}, finish_reason: "tool_calls" }],
	});
}

function messageToBlueSseBody(content: string): string {
	return sseBody(
		{
			choices: [
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: "call_msg",
								function: { name: "message", arguments: "" },
							},
						],
					},
				},
			],
		},
		{
			choices: [
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								function: {
									arguments: JSON.stringify({ to: "blue", content }),
								},
							},
						],
					},
					finish_reason: "tool_calls",
				},
			],
		},
		{ choices: [], usage: { cost: 0.01, total_tokens: 100 } },
	);
}

function defaultStubBlurb(personaId: string): string {
	return `Stub blurb for ${personaId}.`;
}

function buildSynthesisReply(
	synthesisUserMessage: string,
	blurbFor: (personaId: string) => string,
): object {
	const idMatches = synthesisUserMessage.matchAll(/id:\s*"([a-z0-9]{4})"/g);
	return {
		personas: Array.from(idMatches, ([, id = ""]) => ({
			id,
			blurb: blurbFor(id),
			voiceExamples: [
				`Stub voice 1 for ${id}.`,
				`Stub voice 2 for ${id}.`,
				`Stub voice 3 for ${id}.`,
			],
		})),
	};
}

type BindingSpec = {
	type: "carry" | "use_space" | "use_item" | "convergence";
	index: number;
};

type DualBindingContentPackSpec = {
	settingA: string;
	settingB: string;
	bindings: BindingSpec[];
	obstacleCount: number;
};

function parseDualBindingContentPackSpec(
	userMsg: string,
): DualBindingContentPackSpec {
	const settingAMatch = /settingA="([^"]*)"/.exec(userMsg);
	const settingBMatch = /settingB="([^"]*)"/.exec(userMsg);
	const settingA = settingAMatch?.[1] ?? "stub-setting-a";
	const settingB = settingBMatch?.[1] ?? "stub-setting-b";

	const bindingMatches = [
		...userMsg.matchAll(/Binding\s+(\d+)\s+\(([^)]+)\):/g),
	];
	const bindings: BindingSpec[] = bindingMatches.map((m) => ({
		index: Number(m[1]),
		type: m[2] as BindingSpec["type"],
	}));

	const obstacleIds = [...userMsg.matchAll(/obstacle id="([^"]+)"/g)];
	const obstacleCount = obstacleIds.length;

	return { settingA, settingB, bindings, obstacleCount };
}

function buildBoundPack(
	setting: string,
	bindings: BindingSpec[],
	obstacleCount: number,
): object {
	const builtBindings = bindings.map((sk) => {
		const i = sk.index;
		switch (sk.type) {
			case "carry":
				return {
					id: `carry-${i}`,
					type: "carry",
					object: {
						id: `carry-${i}-obj`,
						name: `Stub carry object ${i}`,
						examineDescription: `A stub carry object; place it at the carry-${i}-space.`,
						useOutcome: "Nothing happens.",
						placementFlavor: "{actor} sets it down carefully.",
						proximityFlavor: "Something draws your attention nearby.",
					},
					space: {
						id: `carry-${i}-space`,
						name: `Stub carry space ${i}`,
						examineDescription: `A stub destination space, awaiting delivery.`,
						proximityFlavor: "A quiet pull draws you toward this area.",
					},
				};
			case "use_space":
				return {
					id: `useSpace-${i}`,
					type: "use_space",
					space: {
						id: `useSpace-${i}-space`,
						name: `Stub use-space ${i}`,
						examineDescription: `A stub interactive surface — use the lever to activate it.`,
						proximityFlavor: "An activatable surface beckons.",
						activationFlavor: "The surface hums as you engage the lever.",
						satisfactionFlavor: "The surface settles into completion.",
						postExamineDescription:
							"The surface sits dormant after activation.",
						postLookFlavor: "The surface rests, purpose fulfilled.",
					},
				};
			case "use_item":
				return {
					id: `useItem-${i}`,
					type: "use_item",
					item: {
						id: `useItem-${i}-item`,
						name: `Stub use-item ${i}`,
						examineDescription: `A stub item — press the button to activate.`,
						proximityFlavor: "The item draws your eye.",
						useOutcome: "Nothing changes.",
						activationFlavor:
							"The item clicks into action as you press the button.",
						postExamineDescription: "The item sits used and inert.",
						postLookFlavor: "The item rests, spent.",
					},
				};
			case "convergence":
				return {
					id: `convergence-${i}`,
					type: "convergence",
					space: {
						id: `convergence-${i}-space`,
						name: `Stub convergence space ${i}`,
						examineDescription: `A stub gathering point — a meeting place where two are needed.`,
						proximityFlavor: "The space seems to anticipate company.",
						convergenceTier1Flavor: `A presence lingers at the convergence space.`,
						convergenceTier2Flavor: `Two presences converge at the space.`,
						convergenceTier1ActorFlavor: `You stand alone; the space awaits another presence.`,
						convergenceTier2ActorFlavor: `You share this space with another presence.`,
					},
				};
			default:
				throw new Error(`Unknown binding type: ${sk.type}`);
		}
	});

	const decoys = [
		{
			id: "decoy-0",
			name: "Stub decoy A",
			examineDescription: "A harmless stub item.",
			proximityFlavor: "Something inert nearby.",
			useOutcome: "Nothing happens.",
		},
		{
			id: "decoy-1",
			name: "Stub decoy B",
			examineDescription: "Another harmless stub item.",
			proximityFlavor: "Something inert nearby.",
			useOutcome: "Nothing happens.",
		},
	];

	const obstacles = Array.from({ length: obstacleCount }, (_, i) => ({
		id: `obstacle-${i}`,
		name: `Stub obstacle ${i}`,
		examineDescription: `A stub obstacle.`,
		shiftFlavor: `The obstacle grinds across the floor.`,
	}));

	return {
		setting,
		wallName: "stub boundary wall",
		bindings: builtBindings,
		decoys,
		obstacles,
	};
}

function buildDualContentPackReply(contentPackUserMessage: string): object {
	const { settingA, settingB, bindings, obstacleCount } =
		parseDualBindingContentPackSpec(contentPackUserMessage);
	return {
		phases: [
			{
				packA: buildBoundPack(settingA, bindings, obstacleCount),
				packB: buildBoundPack(settingB, bindings, obstacleCount),
			},
		],
	};
}

function buildJsonModeReply(
	body: ParsedBody,
	blurbFor: (personaId: string) => string,
): object {
	const userMessage = userMessageContent(body);
	if (isSynthesisRequest(body)) {
		return buildSynthesisReply(userMessage, blurbFor);
	}
	if (isDualContentPackRequest(body)) {
		return buildDualContentPackReply(userMessage);
	}
	throw new Error(
		`stubs.ts: unrecognised JSON-mode ${CHAT_COMPLETIONS_PATH} caller. ` +
			`User message preamble: ${userMessage.slice(0, 80)}`,
	);
}

export async function stubChatCompletions(
	page: Page,
	wordsOrFactory: string[] | WordsFactory = ["stub reply"],
	blurbFor: (personaId: string) => string = defaultStubBlurb,
): Promise<void> {
	await routeChatCompletions(
		page,
		() => true,
		async (route, body) => {
			if (isJsonModeRequest(body)) {
				const content = JSON.stringify(buildJsonModeReply(body, blurbFor));
				await fulfillJson(route, 200, { choices: [{ message: { content } }] });
				return;
			}
			const words =
				typeof wordsOrFactory === "function"
					? wordsOrFactory(route.request())
					: wordsOrFactory;
			await fulfillSse(route, messageToBlueSseBody(words.join("")));
		},
	);
}

export interface HeldChatCompletions {
	release(): void;
	requestCount(): number;
	firstRequestArrived: Promise<void>;
}

export async function holdChatCompletions(
	page: Page,
	matches: BodyPredicate,
	{ holdFirst = Number.POSITIVE_INFINITY }: { holdFirst?: number } = {},
): Promise<HeldChatCompletions> {
	let requests = 0;
	let release: () => void = () => undefined;
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	let signalFirstRequest: () => void = () => undefined;
	const firstRequestArrived = new Promise<void>((resolve) => {
		signalFirstRequest = resolve;
	});
	await routeChatCompletions(page, matches, async (route) => {
		requests++;
		signalFirstRequest();
		if (requests <= holdFirst) await released;
		await route.fallback();
	});
	return { release, requestCount: () => requests, firstRequestArrived };
}

export async function releaseAndSettle(
	page: Page,
	held: HeldChatCompletions,
): Promise<void> {
	const heldResponseServed = page.waitForResponse((response) =>
		response.url().endsWith(CHAT_COMPLETIONS_PATH),
	);
	held.release();
	await heldResponseServed;
	await page.waitForTimeout(HELD_RESPONSE_SETTLE_MS);
}

const LONGEST_CONTENT_PACK_RETRY_BACKOFF_MS = 2_000;
const RETRY_BACKOFF_POLL_MS = 250;

export async function expectVisibleSkippingRetryBackoff(
	page: Page,
	locator: Locator,
): Promise<void> {
	await expect(async () => {
		await page.clock.fastForward(LONGEST_CONTENT_PACK_RETRY_BACKOFF_MS);
		await expect(locator).toBeVisible({ timeout: RETRY_BACKOFF_POLL_MS });
	}).toPass({ timeout: 30_000 });
}
