# End-to-end specs (`e2e/`)

Why the Playwright specs and their helpers are shaped the way they are. How to
run them, and when an SPA change needs one, is in
[`docs/agents/testing.md`](../agents/testing.md). That page also has the one
stubbing rule every spec depends on: `page.route` sees only requests the page
itself fires, never `page.request.*`.

## Harness (`playwright.config.ts`)

- The web server is `pnpm build` plus `wrangler dev --local --port 8787` with a
  test `OPENROUTER_API_KEY`. `WORKER_BASE_URL` keeps its default, so `__DEV__`
  is true. Every dev-only affordance the specs use exists here: the dev
  inspector (`#dev-world-map`), the dev game strip (`.dev-strip-line`),
  `?think=0` and `?winImmediately=1`.
- CI runs one worker with two retries. Locally the `workers` key is left out so
  Playwright picks a count itself. The key is spread in conditionally because
  `exactOptionalPropertyTypes` rejects `workers: undefined`.
- No spec talks to a real model. Every `/v1/chat/completions` call is answered
  by a `page.route` stub.

## Conventions shared by the specs

- **`?skipDialup=1`.** `#begin` is enabled by `revealLogin()` in
  `src/spa/views/start.ts` and by nothing else. The dial-up animation is a
  ~327-character `setTimeout` chain that takes about 7s, and 10s or more under
  parallel load. Specs skip it so that they time the thing they are named for
  and not the animation. `SKIP_DIALUP_URL` is that address, and `goToGame`
  adds the flag to any URL it is given.
- **Route precedence.** Playwright runs the most recently registered route
  first, and `route.fallback()` hands the request to the next one down. Specs
  install the general stub first and then layer a narrow handler on top that
  falls back for everything it does not care about (see
  `bootstrap-recovery`, `persistence-reload`, `witnessed-event-reload`). Calling
  `stubChatCompletions` again replaces the replies for the same reason. Routes
  survive `page.reload()`, so a spec stubs again only when it wants different
  replies (`witnessed-event-reload` does, to retire its `go` route).
- **Page errors.** Most specs import `testExpectingNoPageErrors as test`. Its
  automatic fixture starts collecting before the test body and asserts after it.
  A test that imports Playwright's own `test` is one that does not make that
  check: the cap-hit test filters the errors itself, and the `smoke` regression
  test expects one.
- **Mention stripping.** `src/spa/views/game.ts` strips the leading `*<name>`
  mention before it renders the player line, so a transcript shows
  `> hello` and never `> *Name hello` (post-#214). `renderedPlayerLine` builds
  the line a spec should expect.
- **1px tolerance.** Layout assertions allow 1px (`SUBPIXEL_TOLERANCE_PX`)
  for sub-pixel rounding.
- **Post-ADR 0011 routing.** The URL no longer decides what renders; the SPA
  reads localStorage. Specs assert on `main[data-view]` and `main[data-reason]`
  and never on `location.hash`.
- **Send after a round.** Since #107 the prompt is cleared on submit, and an
  empty prompt has no mention, so `#send` does not re-enable after a round.
  Specs wait on storage or on transcripts instead.

## Helpers (`e2e/helpers/`)

`index.ts` re-exports every helper file, so specs import from one place.
`storage-keys.ts`, `picker-seeds.ts`, `engine-blob.ts` and `vista-geometry.ts`
have no Playwright import, because unit tests load some of them.

### `stubs.ts`: LLM stubs and request recording

- A request body's `messages[0]` is the system prompt and `messages[1]` the
  user message. A call is JSON mode when `stream === false` or it sets
  `response_format`. `isSynthesisRequest` and `isDualContentPackRequest` tell
  the new-game callers apart by their user-message preamble. The game has no
  single-pack caller any more, so a single-pack preamble reaches the throw below.
- An unrecognised JSON-mode call **throws**. Silently answering it with a
  persona-shaped reply was the bug this helper was written to prevent, so a new
  caller must fail loudly until the stub learns it.
- Canned JSON replies echo their input. Synthesis returns the persona ids it was
  sent. Content packs rebuild the requested bindings, add two decoys (specs rely
  on those two `interesting_object` entities) and as many obstacles as the
  prompt lists.
- Gameplay SSE replies are a single `message` tool call to `"blue"` carrying the
  joined words, followed by a usage chunk with a non-zero cost so that budget
  deduction runs. Since #214 panels render only entries the `message` tool
  writes into the conversation logs, and free-form `delta.content` is never
  painted. The shape mirrors `makeMessageToolCallSseStream` in
  `src/spa/__tests__/game.test.ts`. The SPA paints each message whole, with no
  pacing, so the stub does not throttle.
- `routeChatCompletions(page, matches, answer)` is the one place that routes the
  endpoint: `answer` handles the requests `matches` accepts, and everything else
  falls back. `fulfillApiError` and `fulfillSse` build the replies. `sseBody`
  frames chunks as a stream, and `toolCallSseBody` drives one live action (`go`).
  The parser in `src/spa/streaming.ts` flushes tool calls on
  `finish_reason: "tool_calls"`, `[DONE]` or the end of the stream.
- `recordChatRequests(page, matches)` returns an array that fills with matching
  request bodies. It listens to `request` events, so recording is independent of
  which stub answers and of the order they were installed in.
- `isRequestForDaemon` finds a Daemon's request by the identity line of its
  system prompt, `You are the author writing *<name>, a Daemon.`
  (`prompt-builder.ts`).
- `holdChatCompletions(page, matches, { holdFirst })` layers a route on top
  of the general stub that parks every request `matches` accepts (only the
  first `holdFirst` of them, when given) until `release()` is called, then
  falls back to the stub below. `requestCount()` counts every matching
  request, held or not, and `firstRequestArrived` resolves when the first one
  comes in. A hold that is never released is how `start-screen`
  keeps a generation in flight until a reload aborts it.
- `releaseAndSettle` releases a hold, waits for the response, then waits a fixed
  second. It is for specs that guard "nothing happens when the late response
  arrives", because there is no event for "nothing happened".
- **Content-pack retry backoff.** The content-pack provider sleeps 1 s and
  then 2 s between its three attempts (`FIRST_RETRY_BACKOFF_MS`, doubling), so every
  failed budget used to cost a spec 3 s of real time. Specs that need a
  budget to fail install `page.clock` before navigating and wait for the
  recovery UI with `expectVisibleSkippingRetryBackoff`, which fast-forwards
  the page clock 2 s at a time until the locator is visible. The page's
  300 s loading timeout stays far out of reach of those steps.

### `game-page.ts`: driving the game

- `goToGame` is the shortcut for specs that are not about the start screen:
  stub everything, navigate, log in, wait for the game view, and return the
  handles. Its 10 s budgets are enough because the stubs answer instantly.
  `reachEndgame` builds on it: it opens the game with `?winImmediately=1`, sends
  one round and waits for `#endgame`.
- `logIn` takes the two budgets as arguments because specs that log in under a
  held or failing generation allow more time than `goToGame` does.
- `reloadWithEditedEngine` is how a spec seeds a state that play cannot reach
  reliably (a lockout, a nearly spent budget, a moved Daemon): it edits
  `engine.dat` and reloads, so that the page restores the edited state. The
  BEGIN save lands just after the game view renders;
  `waitForActiveSessionEngine` waits for it.
- `sendMessage` takes the time allowed for `#send` to enable as an argument,
  because specs differ. `NO_LIMIT_BUT_THE_TEST_TIMEOUT` is for steps that never
  had a budget of their own: Playwright reads a timeout of 0 as no limit.
- **Complications are random unless a spec pins them.** A new game draws its
  first complication countdown from [1, 5], so the second round a spec plays
  has about a two-in-five chance of following a complication, and a chat
  lockout on the Daemon the spec addresses next leaves `#send` disabled (a
  lockout lasts 3 to 5 rounds). A spec that plays several rounds, or asserts
  on what a round logged, calls `setComplicationCountdown(page, countdown)`
  right after `goToGame`. `COMPLICATION_COUNTDOWN_BEYOND_ANY_SPEC` keeps
  complications out of the spec altogether; a countdown of 1 fires one in the
  next round.
- `playRoundAfterReload` plays one round in a restored session and returns the
  Daemon requests it sent. It waits for the handles first, because a restored
  panel gets its `data-ai` after the reload.

### `sessions.ts` and `storage-keys.ts`: session storage

`storage-keys.ts` spells the localStorage layout once. Code inside
`page.evaluate` runs in the browser and cannot close over it, so helpers build
the key on the Node side and pass it in as the argument. `sessions.ts` reads and
writes through those keys, and polls from Node, so no helper repeats decoding
logic inside the page.

`waitForRound` polls `meta.json`. The round save runs after the encoder loop has
drained every event, which is later than the live transcript fills, so a
transcript check is not the signal. Since #173 BEGIN saves `engine.dat` at round
0, so the file's presence does not mean a round finished either.

### `saved-engine.ts`: reading and editing `engine.dat`

- `SealedEngine` types the fields specs read or rewrite. All of them are
  required, because every spec seals a fresh session at the live schema.
- **Save order.** A save writes `meta.json` first and `engine.dat` last. When an
  assertion needs engine data, wait with `waitForSavedPosition` and not with
  `waitForRound`.

### `picker.ts`, `vista-listing.ts` and `viewport.ts`

- `picker.ts` opens and closes the sessions picker and finds its rows and their
  buttons. `loadSeededSession` loads a session written by `seedOkSession`, whose
  only Daemon is called Red.
- `expectListingShowsVistaFrom` checks a prompt's last `<what_you_see>` block
  against the Vista copy: the exact cells, walls outside the room, and none of
  the orientation vocabulary that ADR 0015 retired.
- `viewport.ts` holds the phone viewport and the 1px layout tolerance.

### `engine-blob.ts` and `vista-geometry.ts`: deliberate mirrors

Specs may not import SPA modules, so these two files are copies of production
code.

- `engine-blob.ts` mirrors `obfuscate` / `deobfuscate` in
  `src/spa/persistence/sealed-blob-codec.ts`. `engine.dat` is XOR-obfuscated
  and base64-encoded, not encrypted. Specs read it and sometimes rewrite it to
  seed a state.
- `vista-geometry.ts` is the e2e copy of the ADR 0015 Vista (#539):
  - `VISTA_OFFSETS` and `vistaCells` mirror `VISTA_OFFSETS` / `projectVista` in
    `src/spa/game/vista-projector.ts`.
  - `inVista` mirrors `vistaContains`: `dx² + dy² ≤ 4`, with north decreasing
    the row. Membership depends on position alone. Obstacles never occlude, and
    Daemons have no orientation.
  - Cell labels mirror `describeSteps` plus `capitalize` in `prompt-builder.ts`.
    Offsets use production's convention: `dx` runs east, `dy` runs north.
- `src/spa/game/__tests__/e2e-vista-oracle.test.ts` binds the Vista copy to
  production on every `pnpm test`. It walks every room position and the
  one-cell wall ring. A spec can only compare the page with the copy, so a
  misconception shared by both would pass without that test, and Playwright
  does not run everywhere. Change the copy and the production geometry
  together.

### `picker-seeds.ts`: the "ok" session for the sessions picker

The picker classifies a row by asking the live version boundary whether the
save is current. The seed must therefore be sealed at the live session schema
(`SESSION_SCHEMA_VERSION` in `src/spa/persistence/version-constants.ts`), in the
shape `serializeSession` writes. No in-place migration reaches the live schema,
so an older stamp is reported as `version-mismatch`, and the row then loses its
`[ load ]` / `[ dup ]` / `[ rm ]` buttons.
`src/spa/persistence/__tests__/picker-ok-seed.test.ts` binds these bytes to the
live boundary. It checks that the stamp equals `SESSION_SCHEMA_VERSION`, that
`deserializeSession` / `getSessionInfo` classify the bytes as `ok`, and it runs
the same init-script source against a localStorage. That is why the seed is a
script string. After a schema bump, update `LIVE_SESSION_SCHEMA_VERSION` and the
payload shape here; `persistence-reload` reads the same constant.

### `start-screen-ready.ts`: `waitForStartScreenReady`

With the dial-up skipped (or `prefers-reduced-motion`), `revealLogin()` runs
synchronously in the first `renderStart`. "`#begin` enabled" therefore means
"the SPA booted", not "generation finished"; generation carries on in the
background. A fixed 10s wait for it measured bundle boot under whatever load
the machine had, and that is what made two `start-screen.spec.ts` tests flake.
The helper waits on the real signal, a published `main[data-view]` plus an
enabled `#begin`, and so resolves as soon as the app is ready. Its 30s budget is
the repo's ceiling for boot under arbitrary load, not a tuned timing.

On timeout it checks for `#cap-hit` so that a broken stub reports that cause
rather than a bare timeout. This check only diagnoses failures that prevent
boot. On the normal path the helper resolves before generation can reject, so
specs that assert on generation failure check `#cap-hit` themselves.

### `handles.ts` and `page-errors.ts`

- `getAiHandles` waits up to 30 s for three `article.ai-panel` elements whose
  `data-ai` is set, which happens once persona synthesis lands. It reads each
  display name from `.panel-name` (`*Name`). Specs never hard-code handles.
  `panelOf` and `transcriptOf` locate a Daemon's panel and transcript.
- `page.waitForFunction` takes `(pageFunction, arg, options)`. A poll with no
  argument must pass `undefined` second and `{ timeout }` third: passed second,
  the object becomes the page function's argument and no timeout applies.
- `pageerror` events are dispatched asynchronously. An error thrown in a
  microtask or a timer can arrive after the test's last `await`, so a
  synchronous `expect(pageErrors).toEqual([])` misses it.
  `expectNoPageErrors` lets such errors settle for 100 ms before it asserts.
  `testExpectingNoPageErrors` runs it for every test that uses it. A spec with a
  second page collects that page's errors itself with `collectPageErrors`.
  `smoke.spec.ts` checks that the helper catches a late microtask error.

## What each spec guards

| Spec | Behaviour or regression it guards | Refs |
| --- | --- | --- |
| `smoke` | The SPA root renders three panels with 4-character `[a-z0-9]` handles and a composer, and `expectNoPageErrors` catches late errors. | |
| `addressed-and-parallel` | An addressed message lands once, on the addressed panel only, and each completion lands in exactly one panel. Turn order is shuffled every round, so completions are assigned by call order. | #214, #151 |
| `mention-addressing` | `*mention` addressing replaced the address dropdown, and Send stays disabled without a mention. | #107 |
| `visual-feedback` | The addressed panel gets `panel--addressed`, the overlay renders one `.mention-highlight`, clicking a panel moves the mention, and clearing the prompt removes all feedback. | #109 |
| `token-pacing` | After the round commits, `thinking…` clears and the full reply lands in the addressed panel. Since #214 the reply arrives as a `message` tool call, so the old word-by-word streaming checks no longer apply. | #214 |
| `think-toggle` | Daemon turns leave thinking on, so requests carry no `reasoning` field, and the dev-host-only `?think=0` adds `reasoning: { enabled: false }`. Unit tests lock the body shape; this spec covers the wiring from URL to `isDevHost()` to `BrowserLLMProvider` to the request. | ADR 0017 |
| `persona-synthesis` | Synthesized blurbs flow from the persona record through `prompt-builder` into each Daemon's streaming system prompt. | |
| `chat-lockout` | A lockout restored from storage mutes its panel before any typing, disables Send for that Daemon, and says nothing in the transcript. | |
| `exhausted-daemon-reload` | A Daemon that spends its last budget and then skips a round shows the same panel lines live as after a reload: one "is unresponsive…" line, no bracketed duplicate. The budget is lowered through `engine.dat` and a reload. | |
| `endgame-outcome` | The endgame subtitle follows the outcome (win or budget exhausted), topinfo shows the final turn, the final round's Daemon lines appear on the endgame screen, and the finished round is saved so a reload reopens the endgame. The budget ending is reached by lowering every saved budget and reloading. Re-entering the endgame by toggling the picker must not stack button handlers: one click downloads once and starts one content-pack request. | #576 |
| `endgame-choices` | `game_ended` disables the composer, shows the choices, and keeps the URL; the active-session pointer survives until the player chooses. The end-game choice screen: New Daemons archives the session and the dispatcher mints a new one; Continue appears only when `openrouter_key` is set. After each choice (Same Daemons, Continue, and New Daemons followed by a new login) `#endgame` is hidden and `#prompt` is enabled again. The first request after Continue is checked twice, once with a quiet final round and once with a weather change in it, because a complication in the final round logs an entry for the round after it; the spec sets the complication countdown with `setComplicationCountdown` and pins `Math.random` to 0 for the final round (the weather change is always first in the draw pool), so neither variant depends on the random first countdown. | #80, #101, #307 |
| `endgame-choice-safety` | Same Daemons and Continue leave a session the player loaded while the new room was generating untouched: no pointer move, no overwrite, no archive. When archiving the finished game fails, New Daemons and Same Daemons keep it, say why in `#endgame-choice-status` and re-enable the button. When the final save is torn (its `saving` marker is left), both go ahead without archiving and drop the torn session; Same Daemons shows the note before the new room is generated. | |
| `round-session-switch` | A round still running when the player loads another session paints nothing into it and is saved under its own session; a round whose session was removed meanwhile is dropped without a warning. | |
| `bootstrap-session-switch` | The loading timeout aborts the held content-pack request; a loading flow that timed out and was abandoned does not take over the start screen when its held response is later released, and a new game starts at epoch 01 after a later-epoch session was open. | |
| `cross-tab-session` | Two pages in one context on the same session: an idle tab re-renders another tab's round without a warning and its next round keeps both tabs' messages; a round held in flight while the other tab saves is refused as stale, shows "changed in another tab", and reloads the other tab's round. Each test addresses a different Daemon in each round, so it pins complications out with `setComplicationCountdown`: a chat lockout on the next addressee used to leave `#send` disabled in a few runs in a hundred. | |
| `endgame-cross-tab` | Two pages in one context on one finished game. An idle endgame tab re-renders into the game when the other tab presses Continue and plays a round. A tab that still shows the stale endgame (its `storage` events muted) and then presses New daemons or Continue, or one whose Same daemons or Continue generation was held while the other tab continued, is refused: nothing is archived, removed or overwritten, the epoch stays at 02, and the tab shows "changed in another tab" over the other tab's game. | |
| `round-failure-draft` | A round that fails with an HTTP 500 puts `*Name <message>` back in `#prompt` and removes the player's `.msg-you` line. | |
| `endgame-controls` | Toggling the picker while "same daemons" is generating keeps the choices disabled and the status shown, with one content-pack request; a triple-clicked diagnostics submit sends one POST; Continue hides again after the key is cleared in the BYOK dialog. | |
| `round-reentry` | Opening and closing the session picker while a round is in flight keeps Send disabled, a forced submit starts no second round, and the held round still completes with one request per Daemon. | |
| `bootstrap-recovery` | The regenerate path re-runs content-pack generation without re-resolving personas (one synthesis request in all), and abandon returns to start with `data-reason="broken"`. The visible `#bootstrap-recovery-regen` is disabled while a regeneration is in flight and enabled again after a retryable failure. The start screen's "broken" banner is hidden once the next login reaches the game. `#bootstrap-recovery` is hidden on the start screen, in the next game and behind the session picker, and comes back when the picker closes, including when the failure happened while the picker was open. | #380 |
| `reduced-motion` | With `prefers-reduced-motion: reduce`, `#stage` and `.blinkonly` have no animation; without it they do. | |
| `bootstrap-failure-bounce` | A content-pack failure after CONNECT, whether a network abort or an HTTP 200 with an error body, shows `#bootstrap-recovery` inside the game view instead of bouncing to start. A 402 is not retried, and the recovery copy names the upstream message. | #380 |
| `start-screen` | Start-screen boot, login, restore on refresh, cap-hit (and a provider 429 that is not one), a non-cap failure that shows the retryable `#start-bootstrap-error` whose retry recovers, toggling the session picker (and Escape) after a failure without a new request, refresh during generation, and an empty active pointer. | ADR 0011 |
| `stream-error` | An `error` chunk inside a 200 SSE stream before any content or tool call fails the round and shows `#round-error` with the upstream message. One that arrives after a message tool call keeps the message and completes the round. | |
| `sessions-picker` | Picker rows for ok, broken and version-mismatch saves; load, dup and rm; the sessions icon; sticky routing; archived-build links; Escape closes the picker even while the hidden `#prompt` holds focus, but not from a visible text field. | ADR 0011 |
| `sessions-archive-continue` | An archived row's `[ continue with new room ]` with the content-pack request held: Escape and reopening keep the button disabled and "spinning up a new room…" on the row, one request is sent, and the room that arrives after the player went back to their game is seeded without moving the active pointer. A 402 shows the reason on the row and enables the button. When a broken active session forced the sessions screen with the picker closed, a finished room takes the player into it. | |
| `persistence-reload` | Transcripts and budgets survive a reload, and a live-schema session round-trips position, inventory, content state, conversation and perception changes. | #173, #214 |
| `witnessed-event-reload` | A live `go` produces a witnessed-event entry that survives reloads and appears in the witness's turns but never the actor's. | #196, #195, PRD #157, ADR 0015 |
| `whisper-tampering` | Each Daemon's `<aiId>.txt` is the only source of its message history, and an entry injected into one Daemon's file appears in no other Daemon's prompt. | #213 |
| `dev-inspector` | The dev world map in a real browser: a 5×5 room-only board, markers that carry identity only, the focus Vista tint, and narrow viewports; and daemon footers that are filled as soon as a restored session renders. | #540, ADR 0015 |
| `mobile-overflow` | The app shell does not overflow horizontally at phone widths. | #554 |
| `responsive-bento` | The ≤720px bento layout, strip-card previews, and the mobile header. | |
| `byok-validation` | A key validation whose `/api/v1/auth/key` request never answers: a second click says "Validation in progress…" and sends nothing, the request is aborted after 15 s (fast-forwarded with `page.clock`) and offers Save unverified, and the button validates again afterwards. A validated key the browser refuses to store says so and keeps the dialog open. | |

### Notes on individual specs

- **addressed-and-parallel.** The spec does not use `?winImmediately=1`. A
  winning round paints the panels and clears them again in one synchronous
  burst, so the painted state would never be observable. An earlier
  `divergentSample` check for progressive rendering was dropped (#151): with
  stubbed SSE a round finishes in under 100 ms, so the sampler caught only two
  or three frames and flaked. Render-timing coverage belongs in a
  deterministic harness.
- **winImmediately.** `?winImmediately=1` wraps `submitMessage` so that the
  next submit ends the game (`applyTestAffordances` in `game.ts`).
- **chat-lockout.** Lockouts come from complications and there is no URL
  affordance for them, so the spec writes a `chat_lockout` complication into
  `engine.dat` and reloads. `refreshComposerState` paints `panel--locked` by
  `[data-ai]`, so it must run after panel setup has assigned those attributes.
  When it ran earlier, a restored lockout looked unlocked until the player
  typed.
- **bootstrap-recovery.** The initial bootstrap uses up the content-pack
  provider's `OUTER_ATTEMPT_BUDGET` (3 calls) before the recovery UI appears. Regen
  starts a fresh budget. The regen test holds the regeneration calls with
  `holdChatCompletions` so the in-flight `toBeDisabled()` check cannot race the
  attempt settling, then fails that whole second budget (calls 4 to 6) to reach the
  retryable-failure branch; the third budget's first call (call 7) succeeds,
  which is also the regen happy path. The abandon test goes on to log in
  again, so it covers both the `broken` reason and the banner being cleared.
- **bootstrap-failure-bounce.** The content-pack failure is held back until the
  game view is attached. That way the loading-flow catch in `game.ts`, which
  shows the recovery UI, handles it, and not the start screen's catch, which
  bounces to start with `reason=broken`.
- **endgame-choice-safety and bootstrap-session-switch.** What they guard is
  that nothing happens when a held generation is finally released, so they
  assert on storage and the view after `releaseAndSettle`.
  The failed-archive tests make `archiveSession` throw by overwriting the
  session's `meta.json` with text that is not JSON. The torn-save tests write
  the session's `saving` marker, the same state an interrupted save leaves.
- **endgame-cross-tab.** A storage event reaches the other tab within
  milliseconds, so the stale-click ordering cannot be produced by timing.
  Tab B installs a capturing `storage` listener in an init script, ahead of
  the app's own, that calls `stopImmediatePropagation` once the spec sets
  `window.__muteStorageEvents`. That stands in for a click that lands before
  the event is processed. Tab A reaches the endgame with `?winImmediately=1`
  and then reloads without it, so the round it plays after Continue does not
  end the game again.
- **bootstrap-session-switch.** The loading timeout is 300 s, so the spec
  installs Playwright's clock before navigation and fast-forwards past it.
  The timeout aborts the held request (counted through `requestfailed`), so
  the response released afterwards goes to the new start screen's bootstrap;
  the old flow can no longer succeed late, and the spec still checks that
  nothing of it reaches the new session.
- **start-screen.**
  - The mobile media query's `#panels.row { display: grid }` outranked
    `[hidden]` and leaked the chat panels onto the start screen.
  - JetBrains Mono ligates `**` and `***`, which misaligns a masked password,
    hence `font-variant-ligatures: none`.
  - The start view's promise still rejects with `CapHitError` after showing
    `#cap-hit`. `main.ts` now catches and logs it, so it no longer arrives as
    a `pageerror`; the cap-hit spec's filter for it is left as a guard.
  - The non-cap failure spec answers persona synthesis with a 401, which is
    not retried, so exactly one synthesis request precedes the error and the
    retry click sends the second.
  - The cap-hit stub sends the proxy's exact cap body (`rate_limit_exceeded`,
    `per-ip-daily`); a bare 429 is not a cap hit. A companion spec sends a
    provider-style 429 once and checks that generation retries and
    `#cap-hit` stays hidden, because the proxy now passes upstream 429s
    through.
  - The refresh-during-generation spec holds generation and never releases it.
    Reloading aborts the in-flight request, so the test does not
    stall. The fast stub is installed before the reload.
- **sessions-picker.** Schema 11 is the last schema shipped by the released
  `0.0.2-beta.2` and is mapped in `SCHEMA_ARCHIVE_MAP`. A save stamped 11 must
  surface as a mismatch that links to that build, with its bytes untouched.
  Schema 999 has no map entry and shows the plain mismatch copy. Since
  ADR 0011, whether the picker is open lives in memory, so a refresh returns to
  the dispatcher's natural view.
- **persistence-reload.** Two states cannot be reached by playing a round
  deterministically: an item held by a Daemon, and an item lying on the
  destination cell (which guarantees a non-empty `diskDelta`). The spec seeds
  both through `engine.dat`, and everything after that runs through the live
  runtime. A Setting Shift may swap pack A for pack B during either round, and
  the stub packs share entity names, so assertions accept either authored
  setting. The re-saved bytes must not contain the retired per-Daemon
  orientation key (`facing`) or the retired Content Pack anchor key
  (`landmark`).
- **witnessed-event-reload.**
  - The spec first looks for a direct plan: an actor whose one-step
    destination already lies in another Daemon's Vista. If the layout has
    none, it moves a witness to the cell behind the actor, opposite the step.
    The destination is then two steps from the witness (`2² = 4 ≤ 4`). No other
    Daemon can already stand there: it would see the destination, and the direct
    search would have found it.
  - The spec reloads before the action round. It was written when each
    `renderGame` entry registered its own input listener: after a fresh new
    game the first entry's closure never got `personaNamesToId`, so
    `page.fill` might not enable `#send`. The view now keeps one context and
    one listener per page, and the reload stays because the spec is about
    what survives it.
  - The first round dispatched after that reload is round 0, so the witness
    sees `[Round 0] You watch *<actorId> walk <direction>.`. The write-time
    fan-out appends only to witnesses, never to the actor.
- **whisper-tampering.** The conversation is rendered as role turns, not in
  the system prompt. An incoming message renders as
  `[Round R] *<from> dms you: <content>` (`renderEntry` in
  `conversation-log.ts`, via `openai-message-builder`).
- **dev-inspector.**
  - This is the only coverage of the real inspector DOM. The jsdom tests
    live under `src/spa/dev-inspector/__tests__/`.
  - The footer test seals a `chat_lockout` into `engine.dat` and reloads,
    because a complication chip is the one footer field that has content
    before any round runs. Before the fix the footer was built empty on every
    session render and filled only after the next round.
  - A persona handle can itself be `east` or `left`, or contain `v`, so
    direction checks run against the tooltip minus the handle and never
    against the handle text.
  - `data-rows` / `data-cols` come from the renderer, so the layout test
    measures the geometry the browser actually produced. A 7-column template
    would put the 25 cells on four rows.
  - Spawn cells are random, so the rule that an edge Daemon gets a clipped
    Vista is also checked exhaustively against the oracle.
  - At 375px the mobile media query hides `#banner-row`. The narrow tests
    assert that the hidden board stays coherent, and then lift the rule to
    measure the real box.
  - Overflow is measured on the inspector's container and not on `body`,
    because the app header could overflow a 375px viewport by itself. That
    was a real defect, tracked by #554, and it made these assertions flaky.
- **mobile-overflow.** `#stage` is a grid with one implicit `auto` column,
  and grid items default to `min-width: auto`. The track is therefore sized by
  the widest row's min-content, and every other row stretches to it. The
  `.dev-strip-line` rows were nowrap flex containers, whose min-content is the
  sum of their items. Line 1 carries the random setting, weather and
  time-of-day, which sometimes exceeded the ~351px available at 375px. When
  they did, the track grew and dragged the header, `.topinfo`, `#panels` and
  `#composer` past the viewport. Because this depended on content, it passed
  alone and failed about one run in four under load. The fix is
  `flex-wrap: wrap` on `.dev-strip-line`. The specs assert the acceptance
  criterion `body.scrollWidth ≤ innerWidth + 1` both on a natural boot and
  with forced wide strip content, since the natural case alone could pass by
  luck. The stage track at 375px is `351px`, which is 375 minus two 12px
  gutters.
- **responsive-bento.**
  - `.ai-panel { flex: 1 1 0; width: 0 }` from the desktop row leaked into
    the bento grid and collapsed every panel to 0px.
  - Strip cards previewed the oldest lines and wrapped long ones. The fix
    uses `nowrap` plus an ellipsis, and one 11px line at `line-height: 1.45`
    is about 16px tall, under the 22px ceiling.
  - `renderRestoredTranscript` used to split a saved multi-line AI message
    into several `.msg-line`s.
  - `engine.dat` already exists from the start save, so the spec waits for
    the Daemon file's conversation log to be non-empty before it reloads.
