# Content packs, bootstrap and LLM providers

Design notes for the new-game generation path in `src/spa/game/`: content-pack
generation and validation, the bootstrap that runs it, the three LLM provider
seams, and the small helpers that sit beside them (mentions, composer, seeds).
Vocabulary follows [CONTEXT.md](../../CONTEXT.md). The design decisions are in
[ADR 0010](../adr/0010-content-pack-partial-retry.md) (retry, which the code has
since drifted from; see "Retry strategy" below) and
[ADR 0014](../adr/0014-type-first-objective-authoring.md) (type-first authoring).

## Provider seams

Three interfaces isolate every LLM call so tests and evals never touch the network:

| Interface | Browser implementation | Mock | Module |
|---|---|---|---|
| `ContentPackProvider` | `BrowserContentPackProvider` | `MockContentPackProvider` | `content-pack-provider.ts` |
| `LlmSynthesisProvider` | `BrowserSynthesisProvider` | `MockSynthesisProvider` | `llm-synthesis-provider.ts` |
| `RoundLLMProvider` | `BrowserLLMProvider` (`browser-llm-provider.ts`) | `MockRoundLLMProvider` | `round-llm-provider.ts` |

- The browser implementations are the only code that calls `llm-client.ts`. Mocks
  record their inputs (`calls`) and return scripted results.
  `MockRoundLLMProvider` cycles its scripted results in order. It accepts a bare
  string (just the text) or `{ toolCall }` (one tool call) as shorthand for a full
  `RoundTurnResult`.
- `OpenAiMessage` is defined in `round-llm-provider.ts`, not `llm-client.ts`, so
  both the browser and the server-side proxy can import it without pulling in
  browser globals.
- Both JSON-mode providers (content packs, synthesis) extend `JsonModeProvider`
  (`json-completion.ts`), which owns the constructor options, the call, the
  "is this error final?" test and the backoff. Each provider keeps only its
  prompts, its validation and its retry loop. `completeJson` reads `content` and
  falls back to `reasoning` when `content` is empty; each provider passes its own
  label and error class. GLM-4.7, the model pinned before
  DeepSeek V4.1 Flash, sometimes returned its whole answer in the reasoning
  channel, and the fallback costs nothing to keep.
- `CapHitError` (the spend cap, HTTP 429) is never retried by any provider. It
  surfaces straight away so the UI can show the cap screen. The same holds for
  an `HttpStatusError` with status 400, 401, 402 or 403 (`isRetryPointless`):
  a retry cannot fix a bad request, a bad key or an empty account, and each
  retry only added its backoff before the player saw the error. Only the proxy's
  own cap response (`type: rate_limit_exceeded`, `code` of `per-ip-daily` or
  `global-daily`) becomes a `CapHitError`. Any other 429, such as a provider
  rate limit the proxy passes through or one OpenRouter returns on the BYOK
  path, is an ordinary error and is retried like one.
- **Reasoning defaults.** Every provider defaults to `disableReasoning: false`,
  so the model thinks before it answers. On DeepSeek V4.1 Flash thinking costs
  about one second per daemon turn and fixes the problems seen without it:
  replies written as ignored free text, skipped `message` calls, and a daemon
  walking away from an item it could `use` (ADR 0017, [the DeepSeek V4.1 Flash guide](../prompting/deepseek-v4.1-flash-guide.md)). Content packs
  also need it: with thinking off, packs fail validation far more often. Pass
  `{ disableReasoning: true }` to skip the thinking step.
- `BrowserLLMProvider` builds `assistantText` from visible content only. The
  reasoning trace never becomes `assistantText`, so the drift-to-silence retry
  (ADR 0016) cannot replay private reasoning to the model as if the Daemon had
  said it.
- `RoundTurnResult.costUsd` comes from OpenRouter's `usage.cost`. The token
  counts (`promptTokens`, `completionTokens`, `cachedPromptTokens`) come from the
  final usage chunk and are used for prompt-caching diagnostics. Mocks leave all
  of them unset.
- `LifecyclePhase` events (#437) run `started` → `first-token` → `completed`,
  or end in `errored`. In `__DEV__` builds, the game view uses them to drive the
  per-daemon footer status indicator. `first-token` fires only once a text
  delta arrives, so a stream that errors before its first chunk goes straight
  from `started` to `errored`. `lifecycleReporter` tags every event with the
  Daemon id for both implementations.
- Both JSON-mode providers take an optional `signal` at construction and pass
  it to every call. Once it is aborted they stop: no retry, and a backoff in
  progress ends at once (`sleepUnlessAborted`).
- Persona synthesis (`BrowserSynthesisProvider`) retries a failed call once,
  after `SYNTHESIS_RETRY_BACKOFF_MS` (1 s). It retried at once before, which
  sent the retry into the same provider rate limit or outage. A
  `Retry-After` longer than the default is honoured, capped at 10 s
  (`retryDelayMs`) so a large value cannot stall the loading screen.
  Every persona must come back with a blurb that is not empty or whitespace
  only, and with exactly `VOICE_EXAMPLES_PER_PERSONA` voice lines, and the ids
  must match the input exactly (none missing, none extra). An empty blurb would
  otherwise reach the Daemon's `<personality>` block as nothing.

## Type-first bindings

Generation is type-first ([ADR 0014](../adr/0014-type-first-objective-authoring.md), #451):

1. `rollObjectiveTypes` draws the Objective types in code, before any LLM
   call. It draws uniformly with replacement over `OBJECTIVE_TYPES`.
2. `mintSkeleton` (`binding-prompt-builder.ts`) mints a `BindingSkeleton` per
   type, with fixed entity ids: `carry-{i}-obj`/`carry-{i}-space`, `useSpace-{i}-space`,
   `useItem-{i}-item` and `convergence-{i}-space`. The same module holds
   the two decoy ids (`DECOY_IDS`) and mints the `obstacle-{i}` ids. Which id fields a skeleton sets
   depends on its type: `objectId` is set only for carry, `itemId` only for
   use_item, and `spaceId` for every type except use_item.
3. The LLM authors only the flavor fields for each binding. It must echo the
   minted ids exactly. `buildObjectiveRecords` later finds entities by these
   ids, so a renamed id would break the Objective. Every module gets the ids from
   `boundEntityId`, so the format is written down once.

The generator puts the skeletons in a `DualBindingPhase`, and
`buildDualBindingPrompt` and the validator both read that one object. Each
binding's JSON shape in the user message is a plain object printed with
`JSON.stringify(shape, null, 2)`.

A **binding** is the tie between one minted entity (two for Carry) and the
Objective type it serves (CONTEXT.md, "Objective binding"). Generation is always
dual (A/B, #302): one call asks for two packs. The ids, binding types and
structure are the same in both, and only names and flavor differ. One shared
`ValidationSchedule` checks both packs. The older single-pack path
(`generateContentPacks`, `buildBindingPrompt`, `CONTENT_PACK_SYSTEM_PROMPT`,
`validateBoundContentPack`) had no production caller and was deleted.

## Validation (`binding-aware-validator.ts`)

The validator returns a `ValidationResult`. It never throws. It checks each pack
against the schedule it was generated from. Every error names a `ValidationRule`
and the `retryUnit` it belongs to.

The error and result types, the `RetryUnit` and `ValidationRule` unions and the
use-tell keyword matchers live in `content-pack-validation.ts`. The validator and
`content-pack-provider.ts` both import them from there, so the validator does not
import the provider and the two modules do not form an import cycle.

The field lists at the top of the module mirror the system prompt. Each binding
has a `*_REQUIRED_FIELDS` list and, where it applies, a `*_FORBIDDEN_FIELDS` list.
When you change one, change `DUAL_CONTENT_PACK_SYSTEM_PROMPT` and
`bindingShape` with it.

| Rule | Checks |
|---|---|
| `missing-field` | A required string field is absent or empty (including each pack's `setting` and `wallName`, which the generator copies straight onto the `ContentPack`), or a binding, decoy, obstacle or the top-level `phases`/`packA`/`packB` is missing. |
| `binding-forbidden-field` | A field outside the binding's shape is present. Decoys may not carry `activationFlavor` or `post*` fields. |
| `wrong-id` | The id differs from the minted one. The message includes the exact JSON shape, because the model most often drops the `id` from a sub-object. |
| `wrong-count` | The pack does not have exactly two decoys, or does not have exactly the scheduled `m` obstacles. Extra obstacles are rejected too: an obstacle only one pack has would have no Pack A placement to copy. |
| `actor-presence` | A carry object's `placementFlavor` lacks the literal `{actor}`. |
| `actor-exclusion` | An obstacle's `shiftFlavor` contains `{actor}`. |
| `verb-of-activation` | A use_space or use_item `examineDescription` has no use-cue keyword, or a decoy's has one. |
| `structural` | The response is not an object, or a dual response has no phase 0. |

**Not checked.** A use-cue in a carry or convergence space's
`examineDescription` breaks the prompt's rule but passes validation, so it does
not trigger a retry. The validator used to collect these as warnings in the `ok`
value, but nothing read them, so they were removed.

### Prose tells

A prose tell is the only way a daemon can discover what an entity is for.
Daemons never see `pairsWithSpaceId` or the binding type (#253). Each binding
therefore needs a clue in its `examineDescription`:

- **Carry.** The object's `examineDescription` must name its paired space
  (#253). The prompt demands this at MUST strength, but no validator enforces
  it. The per-binding shape in the user message points at the `name` the model
  writes for the binding's space, and says not to use the id: an earlier
  wording quoted the space id ("reference the paired space 'carry-0-space' by
  name"), which invited the model to write the id into player-visible prose. The unused matcher `examineMentionsPairedSpace` (the full space name, or
  failing that any non-stopword space-name token of four or more characters,
  #382) has been deleted. If enforcement is added later (#346), it can be
  recovered from the repository history.
- **Use-Space and Use-Item.** `findMatchedUseTellKeywords` matches whole words from
  `USE_TELL_KEYWORDS`, so "use" does not match inside "fuse". The list joins the
  Use-Space cue set (#335) and the extra Use-Item cues (#334: crank, handle, flip,
  twist, wind). Keep it in sync with the cue lists written out in the system
  prompt, including `DECOY_FORBIDDEN_WORDS`, the base forms a decoy must avoid.
  The decoy line spells the words out, and says they are banned even in an
  innocent sense, because DeepSeek otherwise writes "handle" or "turn" into
  ordinary objects: in the 2026-09-28 content-pack eval, 3 of 10 packs failed
  their first attempt on a decoy `verb-of-activation`, and 0 of 10 once the list
  was written out. `USE_CUE_KEYWORD_HINTS` is the short subset quoted back in corrective
  feedback. The validator treats any match as a use-cue; for a decoy it also
  quotes the matched words back, so the model does not have to guess which one
  broke the rule.
- **Convergence (#336).** The tell is enforced by the prompt only. The prompts
  require the space to hint that shared occupancy matters, but no keyword
  validator checks it. A curated list (meet, gather, together…) was rejected. It
  would over-constrain wording that has many valid forms, on top of the existing
  use-cue rule. The structural guarantee comes from the required fields instead:
  a Convergence binding cannot validate without all four tier flavors.

## Retry strategy (`BrowserContentPackProvider`)

Each generation makes up to `OUTER_ATTEMPT_BUDGET` (3) attempts.

- **Validation failure.** The next attempt resends the system and user prompts,
  the previous raw JSON as an assistant turn, and a corrective user turn.
  `buildCorrectiveFeedback` groups the errors by `retryUnit` ("For packA carry
  binding carry-0: …"), so the model sees every problem with one entity in one
  place, and it removes duplicate messages. The validator tags every error from
  a pack with that pack's label (`retryUnit.pack`, `"A"` or `"B"`) and the group
  header names it with the JSON key (`packA`, `packB`). Both packs share ids, so
  without the label the same mistake in A and B collapsed into one bullet and
  the model could not tell which pack to fix. The model is asked to repair the
  JSON in place and keep the ids and any fields that passed.
- **Hard error** (empty response, JSON parse failure, network, a retryable
  HTTP status). The provider waits `FIRST_RETRY_BACKOFF_MS` (1 s), doubled on
  each further retry (or a longer `Retry-After`, capped at 10 s), and retries from a clean conversation:
  the previous output and the feedback are both dropped. The cap, 400, 401, 402,
  403 and an aborted signal are rethrown at once.
- If the last attempt fails, its error is rethrown. If every attempt fails
  validation, the provider throws `ContentPackError("…exhausted retry budget")`.

Retry units follow [ADR 0010](../adr/0010-content-pack-partial-retry.md). The
code no longer splices repaired entities back into the pack, as ADR 0010
proposed. Retry units now only group the corrective feedback. The ADR also chose
a fresh call over continuing the conversation; the code now continues the
conversation. `RetryUnit` still lists `objective-pair`, which dates from the
pre-binding validator. `objective-pair` with an empty `pairId` marks errors that
belong to the whole pack. A binding's retry unit is named after its binding
index (`carry-0`, `useSpace-1`, …), the same `id` the prompt asks the model to
echo on the binding, so two bindings never share one feedback group. Retry
units carry no phase index: there is one phase, so it was always 0.

### Attempt log (`content-pack-attempts.ts`)

This log exists only in `__DEV__` builds. In production, `recordContentPackAttempt`
returns at once, so there is no cost and nothing is written to localStorage.

- Each outer attempt appends an `AttemptRecord` to a ring buffer of
  `ATTEMPTS_RING_SIZE` records. The buffer is stored under
  `hi-blue:debug/content-pack-attempts` inside a versioned envelope
  (`ATTEMPTS_ENVELOPE_VERSION`; bump the version when the record shape changes).
  It survives a reload, so a bootstrap that died with "exhausted retry budget"
  can still be debugged. With only three attempts, this log is the only record
  of what failed.
- A record stores only a summary of each validation error (unit kind, rule,
  entity, field), never the model's prose. `rawLength` is kept for triage: a
  validation failure with a tiny `rawLength` means the JSON was cut off.
- Failed attempts also go to `console.warn` with the prefix
  `[content-pack:attempt]`, so playtesters can paste them into bug reports.
- The records are read from the devtools console through
  `window.__contentPackAttempts()`, which `installDevtoolsAccessor` installs
  lazily. It cannot be installed at import time: `__DEV__` is not defined until
  the Vitest setup file's `beforeEach` runs.
- Storage errors (quota exceeded, private mode) are swallowed. The recorder is
  for debugging only and must never break the game.

## Bootstrap

`bootstrap.ts` (#173) starts persona synthesis and content-pack generation.
Neither function writes to localStorage. The start screen saves only when the
player clicks BEGIN.

- `generateNewGameAssetsSplit` returns two promises. Personas resolve seconds
  before content packs, so the loading screen can show each stage as it
  finishes. Content-pack generation waits for the persona ids through
  `aiIdsPromise`.
- `suppressUnhandledRejection` attaches a no-op `catch` to each promise. A
  consumer may await only one of the two promises, and the other would
  otherwise raise an unhandled-rejection error. Consumers that do await still
  see the rejection.
- `generateContentPacksOnlySplit` (#380) regenerates only the packs and reuses
  the resolved personas. Its `personasPromise` resolves immediately, so code
  that chains on it works unchanged. It never rejects, so it needs no
  `suppressUnhandledRejection`. Both split functions run the packs through the
  same `generateContentPacks` helper.
- `BootstrapOpts.signal` (and the `signal` option of
  `generateContentPacksOnlySplit`) is handed to the default browser providers,
  so aborting it cancels the in-flight request and any pending retry.
- `buildSameDaemonsSession` implements the end-game "Same Daemons, New Room" and
  "Continue" choices (#307), and the picker's `[ continue with new room ]`.
  It gives up after `BOOTSTRAP_LOADING_TIMEOUT_MS` (300 s, the same budget as
  the new-game bootstrap, which now lives here and is imported by
  `game-bootstrap-flow.ts`): the timer aborts the provider's signal, which
  cancels the in-flight request and any pending retry, and the build rejects
  with `NewRoomTimeoutError` ("content-pack generation timed out") even if a
  provider ignores the signal. Without it a hung request kept the picker row
  and the endgame choices locked for good, since both only unlock when the
  build settles. A caller can also pass its own `signal`; aborting it aborts
  the build the same way.
- `BootstrapOpts`:
  - `personasRng` and `contentPackRng` (spike #239) take precedence over `rng`.
    The two generators run concurrently, so each needs its own stream for a
    seeded run to be reproducible.
  - `engagementClauses` (spike #239 step 8) is opt-in, set by
    `?engagementClauses=1`. It appends a clause to each persona blurb based on
    its temperament pair.
  - `actionProfiles` is on by default and turned off by `?actionProfiles=0`. It
    renders each daemon's `<action_profile>` clause. See
    `src/content/action-preference-bias.ts`.

### Pending bootstrap (`pending-bootstrap.ts`)

The bootstrap starts on the start screen and must outlive the move to the game
view. `pending-bootstrap.ts` holds it in a module-level singleton, which the game
view, `render-app.ts` and the dev inspector all read. It is never persisted: no
session can be built or saved until the content packs arrive.

- Lifecycle: `pending` → `personas-ready` → `ready`. It moves to `failed` if
  either promise rejects. `startBootstrap` is idempotent: it returns the
  bootstrap already in flight unless that one failed.
- Personas are cached on the entry and survive a content-pack failure.
  `restartContentPacks` reuses them and falls back to a full `startBootstrap`
  only when no personas are cached.
- `clearPendingBootstrap` runs once the game view has built and saved the
  session. After that, entering the game view takes the normal restore path.
- **Each bootstrap owns an `AbortController`.** `startBootstrap` and
  `restartContentPacks` pass its signal down, and installing a new entry
  aborts the one it replaces. `clearPendingBootstrap` aborts the current one
  (a no-op once it has succeeded), which covers abandon and a bootstrap
  discarded because the session filled up meanwhile.
  `failPendingBootstrap(entry, reason)` marks the entry `failed` and aborts it
  with that reason; the game view calls it when the loading timeout fires.
  The timeout used to leave the calls running, and the entry kept its
  `pending` status, so a regenerate after a timeout during persona synthesis
  (`restartContentPacks` falls back to `startBootstrap`) got the same stalled
  entry back instead of a fresh one.
- **Call meta for the current entry only.** A persona failure also rejects the
  content packs (they wait for the persona ids), and both handlers used to
  record a retry, so the dev strip counted one failure twice. `markFailed`
  records the first failure only. An entry that is no longer current (cleared,
  aborted, replaced) no longer writes `PendingCallMeta` when it settles, so a
  bootstrap the player left behind cannot overwrite the strip of the one on
  screen.
- `PendingCallMeta` (call name, start time, retry count out of
  `PENDING_CALL_RETRY_MAX`, last error) is what the dev inspector's pending strip
  displays.

## GameSession

- `GameSession` carries three per-AI maps from one round into the next:
  `priorToolRoundtrip`, `priorDiskSnapshots` and `priorDiskEntities`.
  `runRound` replays the tool roundtrip (the OpenAI `tool_calls` and their
  results) into the message builder. It uses the snapshots and entities to
  write the `<whats_new>` diff and the perception-delta lines
  (first-sight, departure, transition).
- Only the latest round's tool roundtrip matters, so each round replaces
  `priorToolRoundtrip` completely. The two disk maps are merged instead. A
  locked-out AI produces no new capture that round and keeps its old one, so its
  diffs pick up cleanly when the lockout lifts.
- `submitMessage` returns only the round result and the next state. It does not
  return the raw assistant text: the view paints panels from the `message`
  entries that `encodeRoundResult` emits (since #214).
- `GameSession.restore` builds the instance with `Object.create` so it skips the
  constructor, which would call `startGame`. Class field initializers do not run
  on that path, so `restore` sets the three maps itself.
- If `objectiveTypes` is not passed to the constructor, the session has no
  Objectives.

## Addressing: mentions and the composer

The player addresses a daemon by typing `*name` in the composer. For the handle
format and why identity is the `*xxxx` AiId rather than a color, see
CONTEXT.md under **AiId** and **blue**.

- A mention must come at the start of the text or after whitespace. It is
  case-insensitive, and the first mention that matches a known persona wins.
- `MentionMatch.nameEnd` is where the highlight ends. `end` also takes in one
  trailing punctuation character, so "*Sage," does not leave a bare comma as the
  message body.
- `deriveComposerState` enables Send only when there is an addressee, the
  addressee is not chat-locked, and some text remains outside the mention. The
  border, panel and mention highlight still show when Send is disabled, so a
  locked addressee still gets visual feedback.
- `applyAddresseeChange` rewrites the first mention in place, keeping the cursor
  on the same side of it. With no mention, it prepends `*name `. The mention
  pattern captures only `[A-Za-z0-9]`, so trailing punctuation is never part of
  the captured name and stays where it was after the rewrite.
- `buildPersonaColorMap` reads the persona's `color` field, never the AiId, so
  changing the palette means changing only the persona records.

## Seeds

- `spike-seed.ts` (spike #239) exists only for that spike. When `?seed=N` is
  set, `getSpikeRng(label)` returns a Mulberry32 stream seeded from the master
  seed XOR an FNV-1a hash of the label. Each label gets its own stream, so
  personas and content packs running concurrently do not race for draws. Seeded
  tests use the same `mulberry32`. The
  text the LLM writes is still random; the spike accepts that as cosmetic,
  because the choices driven by the rng dominate game-to-game variance. When no
  seed is set, callers fall back to `Math.random`.

## Random draws (`shuffle.ts`)

`pickFrom` (one entry, with replacement), `drawIntegerInclusive`, `drawDistinct`
(several entries, without replacement) and `fisherYatesShuffledCopy` are the
shared draw helpers. Seeded games depend on the number and order of draws:
`pickFrom` and `drawIntegerInclusive` take exactly one each. `drawDistinct` fills
from the front and `fisherYatesShuffledCopy` from the back, so the same rng gives
different results and one cannot replace the other.
`pickFrom` throws on an empty pool instead of returning `undefined`; no caller
passes one.

## Tests

- `__tests__/fixtures/make-test-pack.ts` builds a `ContentPack` from a flat entity
  list. It keeps the input order. Its `overrides` argument wins over everything,
  including `entities`, so a test can inject a malformed pack. Since the v11
  schema flip (#462), it only copies the list onto `pack.entities`.
- `__tests__/fixtures/make-game-state.ts` holds the shared game-state builders:
  the three test personas, the `ROW_AI_STARTS` and `CORNER_AI_STARTS` layouts,
  `makeTestGame` (a `startGame` over `makeTestPack` with a `"wall"` wall name
  and a $5 budget by default), `makeEntity`, `seededRng`, `makeSilentProvider`,
  `withCountdownZero` and `withPackOrderedWorld`. Suites keep a small local
  wrapper when their setup genuinely differs.
- `__tests__/fixtures/raw-content-packs.ts` answers a content-pack request with
  raw packs for any binding types. The generator tests and the round fuzz test
  share it. Its flavor text is not valid by the validator's rules, so tests of
  the browser provider build their own packs.
- `src/content/__tests__/content-pack-generator.test.ts` checks the placement
  constraints of `generateDualContentPacks` directly over seeded runs: obstacles
  never share a cell, nothing else sits on an obstacle, every open cell is
  reachable from every AI start, and a carry object never starts on its own
  space.
- Scripted daemon responses in `game-session.test.ts` include a `message` tool
  call. Without one, the round coordinator's #254 retry would fire in tests that
  are not about retries.
