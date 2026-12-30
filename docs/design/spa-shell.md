# SPA shell design notes

Covers the root files of `src/spa/` (`main.ts`, `render-app.ts`,
`current-view.ts`, `bbs-chrome.ts`, `byok-modal.ts`, `llm-client.ts`,
`openrouter-key.ts`, `streaming.ts`, `env.d.ts`, `test-setup.ts`), the dev
inspector, `styles.css`, and the SPA test harness. Save formats are covered
in [persistence.md](persistence.md).

## Rendering without a router (`main.ts`, `render-app.ts`, `current-view.ts`)

ADR 0011 removed URL routing. `main.ts` registers the three views, performs
one boot render, and wires the sessions icon and Escape. After that, every
re-render is a call to `renderApp` from a view.

- **Legacy save.** At boot, if the old single-key save (`hi-blue-game-state`)
  exists and no session pointer is set, the save is deleted and the one-shot
  boot reason `legacy-save-discarded` is stored. The first `renderApp`
  displays it. If localStorage is unavailable, this step is skipped silently.
- **In-memory state** in `render-app.ts` consists of `pickerOpen` and
  `pendingBootReason`. The sessions icon and Escape toggle `pickerOpen`, and
  route navigations clear it. `pendingBootReason` is consumed by the first
  render.
- **Reason precedence** (`takeEffectiveReason`) is: an explicit `opts.reason`
  (even `null`), then the one-shot boot reason, then the reason derived from
  the view.
- **Pending bootstrap owns a fresh session**
  (`pendingBootstrapOwnsFreshSession`). After CONNECT, a bootstrap may still be
  generating content for a freshly minted session (`empty` or
  `no-active-pointer`). While it runs, the game view shows the
  progressive-loading UI instead of bouncing back to start. This never
  overrides a sticky `broken` / `version-mismatch` session: a bootstrap must
  not save new content under a stale session's id. The regression test for
  this is in `game.test.ts`, "version-mismatch session with pending
  bootstrap".
- **`schemaVersion`** is passed to a view only when the effective reason is
  `version-mismatch`. An explicit `opts.schemaVersion` takes priority over the
  dispatcher's value; `game.ts` passes one after `clearActiveSession`.
- **`currentView` combine rule.** A `#/sessions` verdict (broken or
  version-mismatch) is sticky: `pickerOpen` is ignored and the verdict's
  reason reaches the banner. Otherwise, `pickerOpen` shows the picker with no
  reason, because the user opened it. Otherwise, the verdict's route
  determines the view.
- **Escape closes the picker** unless the BYOK dialog is open or the player
  is typing in a visible, enabled input or textarea
  (`isTypingInVisibleField`). The picker hides the composer, but `#prompt`
  can keep focus inside the hidden form (the player sent a round and then
  opened the picker without clicking elsewhere, or the browser does not move
  focus to the icon button). A plain "focus is in an input" check then
  swallowed every Escape until the player clicked somewhere.
- **`main.ts` catches what a render rejects with** (`renderAppLoggingFailures`)
  and logs it. The start view's promise rejects when generation fails, after
  it has already painted `#cap-hit` or the retryable error; without the catch
  every such failure surfaced as an unhandled rejection. The catch only logs,
  so it never hides the UI a view chose to show.

## BBS chrome (`bbs-chrome.ts`)

- **Build-time defines are read behind `typeof` guards.** Vitest does not
  inject the esbuild defines, and the IIFE that builds `BANNER` runs at module
  load, before any `beforeEach` stub.
- **Version suffix.** A release build shows `bbs terminal · v<version>`. Any
  other build shows `v<latest ancestor tag> · 0x<short sha>`. If no `v*` tag
  exists yet, the `package.json` version is used.
- **Banner rows** are `[amberPrefix, blueLetters, amberSuffix]`. The blue
  segment is 33 characters wide in every row, which keeps the columns aligned.
  Only the meta row has a suffix. Each `║` is wrapped in `.banner-side` so the
  CSS can fill the gaps between lines (see Styles).
- **Panel chrome.** The border glyph text is filled in once per panel. The
  thin/heavy swap on selection is pure CSS (`.panel--addressed`). The HTML
  scaffold leaves `data-transcript` empty so that AiIds are not hard-coded;
  `initPanelChrome` fills it in from the persona id.
- **`LoadState`.** `loading-daemons` and `generating-room` are the
  progressive boot phases. `unstable` is set when a round fails with an error
  other than cap-hit, such as a transient upstream 502/503/504 (#231). The
  next successful round clears it.

## BYOK (`byok-modal.ts`, `llm-client.ts`)

- **Validation** calls OpenRouter's `/api/v1/auth/key`.
  - 401 and 402 are rejections.
  - Other 4xx responses are `rejected-other`.
  - 5xx responses and network failures offer "save unverified". It saves
    the key that failed to validate (`keyAwaitingUnverifiedSave`), never the
    input's text: after Re-validate the input only shows the masked
    `sk-or-v1-••••<suffix>`, and after Validate & save the player may have
    edited it since.
  - Only one validation runs at a time (`runExclusiveValidation`). A second
    click on Validate & save or Re-validate while a request is out is
    ignored, so one key is not checked, and written, twice; the status line
    says "Validation in progress…" so the click does not look dead. The
    request is aborted after `KEY_VALIDATION_TIMEOUT_MS` (15 s) and then
    counts as a network failure, so a stalled fetch cannot hold the lock
    forever. An abort while the body is being read also counts as a network
    failure, not as an unparseable 200.
  - A 200 response that reports `usage >= limit` is treated as a 402.
  - A 200 response whose body cannot be parsed counts as validated
    (`readAuthKeyInfoOrNull` returns `null`). The endpoint has already
    accepted the key, and the limit check is only advisory.
- **Build info** (the commit SHA) is shown only when the SPA runs on the
  local dev host.
- **Target resolution.** When a non-empty key is stored, requests go directly
  to OpenRouter. Otherwise they go to the Worker proxy. If localStorage
  cannot be read, the SPA behaves as if no key were stored.
- **Storage can refuse the key.** `writeKeyAndMeta` and `clearKey` return
  `false` instead of throwing when localStorage is blocked or full (private
  mode, a quota). The modal then says it could not store (or clear) the key
  and keeps the dialog open. Before, the throw escaped the click handler and
  the status line stayed on "Validating…" forever. A write that fails half way
  (key written, meta refused) puts back the key and meta that were stored
  before the write, or removes them when there were none, so the SPA never
  runs on a key the modal says it did not save. Removing them outright used
  to delete a key that was working: a failed replacement left the player
  with no key at all.
- **Key storage.** `openrouter-key.ts` owns the storage key
  (`OPENROUTER_KEY_STORAGE_KEY`) and `readStoredByokKey`, which returns
  `null` when localStorage cannot be read. The modal, `llm-client.ts` and
  the session picker all read the key through it.

## LLM request shape (`llm-client.ts`)

- **`usage: { include: true }`** asks OpenRouter to report cost in USD. For
  streams, the final SSE chunk carries it. For JSON calls, the proxy's
  reconciliation prefers this authoritative `usage.cost` over recomputing
  cost from token counts, which keeps JSON calls consistent with streaming
  calls.
- **`stream_options.include_usage`** is required for OpenRouter to emit the
  usage chunk on a stream. The proxy also injects it, but BYOK requests skip
  the proxy.
- **`tools`** are sent only when the list is non-empty; the request never
  contains an empty array.
- **`parallel_tool_calls: true`** comes from spike #239, which tested whether
  GLM-4.7 emits a message and an action in one assistant turn. The
  coordinator still drops the tail. The flag only makes the behaviour
  measurable.
- **`reasoning: { enabled: false }`** skips the thinking step entirely.
  `{ exclude: true }` would still think and only hide the trace. Daemon turns
  leave reasoning on by default (`BrowserLLMProvider`, ADR 0017), and the
  `?think=0` dev affordance turns it off.
- **`provider: PINNED_PROVIDER_ROUTING`** (`src/model.ts`) sends every request
  to DeepSeek's own endpoint with fallbacks off. The same body goes out on the
  BYOK path and through the proxy, which also overwrites whatever `provider` a
  caller sends. OpenRouter serves DeepSeek V4.1 Flash from many hosts whose
  prices, quantisations and speeds differ widely; pinning keeps behaviour and
  cost the same as what the evals measured (ADR 0017).
- A 200 response whose body contains an `error` object throws
  `UpstreamErrorBodyError`.
- **One request path.** `streamCompletion` and `chatCompletionJson` share
  `completionRequestBody` (model, provider, messages, usage, reasoning) and
  `postCompletion` (target, fetch, error mapping). Both take an optional
  `AbortSignal` and hand it to `fetch`, which also cancels reading the body.
  The bootstrap uses it to abort stalled generation calls.
- **Errors (`llm-errors.ts`).** A non-2xx response becomes `CapHitError` when
  the body is the proxy's own cap, and otherwise `HttpStatusError` with the
  `status`, the OpenRouter `error.message` (`upstreamMessage`, `null` when the
  body has none) and `Retry-After` in seconds (a number or an HTTP date). The
  message used to be only `HTTP <status>: <statusText>`, so a 401 or 402 gave
  the player no hint of the cause. `isRetryPointless` is true for the cap and
  for 400, 401, 402 and 403: a bad request, a missing or wrong key and an empty
  account fail the same way on every retry, and retrying them only delayed the
  error by the backoff. `upstreamMessageOf` gives the text the views show
  (`HTTP 402: Insufficient credits`, or an error body's message). The error
  classes live in their own module so `streaming.ts` can throw them without
  importing `llm-client.ts`, which imports it. `llm-client.ts` re-exports them.

## JSON narrowing (`json-narrowing.ts`)

`asRecord`, `stringOr` and `numberOr` narrow parsed JSON from `unknown` for the
LLM client, the SSE parser and the persistence layer. The module imports
nothing, so any module can use it without an import cycle. `asRecord` accepts
arrays, and `numberOr` accepts `NaN` and `Infinity` (`JSON.parse` turns `1e999`
into `Infinity`). A caller that must reject those checks for them itself, as
the codec does for a daemon's `persona` and the engine's `schemaVersion`.

## SSE parsing (`streaming.ts`)

- Line endings are normalised (`\r\n` and a bare `\r` become `\n`) before
  events are split on blank lines, since SSE allows all three. A `\r` at the
  very end of a read is held back until the next read, because it may be the
  first half of a `\r\n` pair split across chunks. The unfinished trailing
  event stays in the buffer until the next read.
- When the stream closes, the buffer is parsed as a final event even though
  no blank line ended it, so an upstream that closes without `[DONE]` does
  not lose its last chunk. Tool calls still accumulated at that point are
  flushed only if some chunk carried a `finish_reason` (for example `stop`
  with tool calls and no `[DONE]`): the model finished, so the calls are
  whole. Without one, the stream was cut off (a mid-stream error, then a
  close), the arguments may be truncated, and the calls are dropped.
- Tool calls accumulate by `index`. The id and name arrive in the first
  fragment, and later fragments append to the arguments. The accumulated
  calls are flushed on `finish_reason: "tool_calls"`, `[DONE]` or the end of
  a stream that carried a `finish_reason`.
- **Usage.** OpenRouter's final chunk has empty `choices` and a populated
  `usage` (`usageFromChunk`). `cached_tokens` is read from the OpenAI-style
  `prompt_tokens_details.cached_tokens`, falling back to the Anthropic-style
  `cache_read_input_tokens`. It is left undefined when the provider does not
  report caching.
- **Errors inside a 200 stream.** OpenRouter reports a failure that happens
  after the stream has started (the provider disconnects, a moderation stop)
  as a chunk with an `error` object and `finish_reason: "error"`, because the
  status line has already gone out. What happens depends on what the turn
  already received:
  - The chunk's usage is reported through `onUsage` first, whatever follows.
    The call is billed even when it fails, and the spend must be counted.
  - If no content and no tool call arrived before the error (reasoning does
    not count), `UpstreamErrorBodyError` is thrown, so the round fails and
    shows `#round-error`. There is nothing to commit for that Daemon.
  - If content or a tool call already arrived, the turn ends with what was
    received: accumulated tool calls are flushed and parsing stops, without
    a throw. Throwing here used to discard the whole round, including the
    turns other Daemons had already taken and been billed for. A tool call
    cut off mid-arguments fails argument parsing in the coordinator and is
    recorded as a tool failure, like any other malformed call.
  - `finish_reason: "error"` without an `error` object does not throw by
    itself. It counts as a finish reason, so the turn keeps what it received;
    a turn that received nothing becomes a pass.

  The error check runs outside the `try` that swallows malformed chunks;
  inside it, the throw was dropped like a parse error.
- **Why a failed turn still fails the round.** An upstream failure with
  nothing received is not turned into an "is unresponsive…" turn by the
  round coordinator. That line belongs to a Daemon whose budget is spent:
  it makes no LLM call and is charged nothing, and the game treats it as a
  lasting state. A provider hiccup is transient, and the SPA already models
  it as a failed round: `#round-error` with the upstream message and the
  `connection unstable` pip (views.md, "Round errors"), after which the
  player can send again. Folding it into a pass would silently spend the
  player's round and hide the failure.
- Malformed JSON chunks are dropped. A separate `try` block wraps the
  callbacks, so an exception thrown by `onDelta` or another callback while it
  handles a chunk is dropped too.

## Build-time globals (`env.d.ts`, `test-setup.ts`)

`scripts/build-spa.mjs` defines `__WORKER_BASE_URL__`, `__COMMIT_SHA__`,
`__VERSION__`, `__RELEASE_VERSION__`, `__LATEST_RELEASE_VERSION__` and
`__DEV__`. `__DEV__` is true exactly when `WORKER_BASE_URL` is
`http://localhost:8787` (ADR 0013).

`test-setup.ts` stubs the Worker URL and `__DEV__ = true` before every jsdom
and node-environment (`logic` project) test, and resets `location.search`
when there is a `window`. The `setSearch()` helpers use
`history.replaceState`, which persists between tests, so a leaked test
affordance such as `?winImmediately=1` would change a later test's round.

## Dev inspector (`dev-inspector/`)

- **One gate.** `renderInspector` is the only entry point, and its
  `if (!__DEV__) return` is the only check. The sub-modules trust it and have
  no guard of their own. esbuild folds the constant and removes the inspector
  from the production JS. The CSS is not tree-shaken, so the inspector's
  selectors remain in the stylesheet as dead bytes, which reveals nothing.
  `dev-gating.test.ts` exercises the `__DEV__ === false` branch.
- **Three modes.** A session shows the game strip, the world map and the
  per-Daemon footers. A pending bootstrap shows only the pending strip. With
  neither, everything is hidden.
- **Side-channel records.** Turn results, system prompts, errors and rounds
  are not part of `GameState`. The provider wrapper in `views/game.ts`
  (`withDevInspectorRecording`) records them in module-level maps in
  `dev-inspector/daemon-footer.ts`. Every session render clears the turn results
  so that data from a previous session does not appear.
- **A session render is complete on its own.** After it rebuilds each footer,
  `renderSessionInspector` fills the summary and details from the session
  (last tools, complication chips) and calls `setMapFocus(getMapFocus())`. The
  footers' focus buttons are new elements, so without that call a focused
  Vista stayed tinted while every button read inactive, and the footers stayed
  blank until the next round.
- **Update invariants.** `refreshDaemonFooter` fills the summary and the
  details together, because every caller needs both. It never touches the pip,
  which only `setDaemonFooterInFlight` changes, and it never replaces a
  `<details>` element or its `open` attribute, so a block the user expanded
  stays open. The persona card is filled in once. `renderGameStrip` builds
  empty spans from the same field table that `updateGameStripSummary` fills,
  so the two cannot drift, and `updateGameStripSummary` keeps the strip's
  `<details>` element. `renderWorldMap` and `updateWorldMap` share one
  `paintCell`; the update mutates the existing cells and never creates or
  removes nodes.
- **Pending strip.** A 100 ms ticker updates the elapsed time. Only
  `renderPendingStrip` restarts it; `updatePendingStrip` does not.
- **World map.** The map shows only the 5×5 room, with no wall ring and no
  out-of-bounds cells. This clipping affects only the display: Daemon
  perception still includes the Walls beyond the room. Cell precedence is
  Daemon `@ ` > obstacle `##` > objective object on its paired space `**` >
  objective object `* ` > objective space `+ ` > interesting object `o ` >
  floor `. `. A held entity has no cell of its own; it appears in its
  holder's tooltip.
- **Daemon markers are position-only** (ADR 0015). Every Daemon uses the same
  glyph. Identity comes from the colour, `data-ai` and the tooltip. There is
  no direction arrow, direction letter or movement trail.
- **Vista focus.** `vista-mask.ts` uses the shared `projectVista`, so the
  inspector and the runtime cannot disagree about what a Vista contains. The
  mask depends only on position, so two Daemons on the same cell highlight
  the same cells. Out-of-bounds Wall cells are dropped. The tint goes on
  `backgroundColor` and the marker colour on `color`, so the tint never hides
  a marker's identity. The focus follows the Daemon when the map updates.
  Clicking the active focus button again, or pressing Escape, clears the
  focus. The Escape listener is attached once per document, and
  `__resetInspectorForTests` removes it, so a leaked listener from one test
  cannot clear focus in the next.
- **Test oracles** (`vista-focus.test.ts`) come in two complementary kinds:
  1. `expectedVistaMask` is built from the runtime's `VISTA_OFFSETS`. It
     follows the geometry the game uses, but it cannot catch a wrong table,
     because `vista-mask.ts` reads the same table.
  2. The brute-force `dx² + dy² ≤ 4` check guards the table's contents. It
     deliberately does not use `projectVista` filtered by `isWall`: that is
     the implementation's own loop, so the test would only confirm that the
     code equals itself.
- **Shared fixtures.** `startGame` copies the pack's entities and start
  positions (#586), so moving a Daemon or an entity in a session does not
  change the static pack it came from. `vista-focus.test.ts` and
  `world-map.test.ts` still build each session from a `structuredClone` of
  the pack, and `world-map.test.ts` checks after every test that the shared
  pack is unchanged. jsdom converts hex colours to `rgb()`, so colour
  assertions normalise both sides.

## Styles (`styles.css`)

- **Stage grid.** `#stage` uses `height: 100%`, which resolves through
  `html` and `body` to the viewport, together with `min-height: 100dvh`. The
  definite height lets the `1fr` panels row resolve against the viewport
  instead of growing with its content. The min-height keeps the stage from
  collapsing. `#panels` is pinned to row 5 (the `1fr` row) and `#composer` to
  row 6. Without the pins, the composer would take the `1fr` row and the game
  would overflow. `stage-layout.test.ts` enforces this contract.
- **Box-drawing chrome.** Borders are runs of box-drawing glyphs. The body's
  inherited text-shadow halos overlap from glyph to glyph and make vertical
  sides look beaded, so the chrome drops the halo. The banner's `║` and the
  panel's `│` columns instead stack zero-blur text-shadow copies of the glyph
  1 and 2 px above and below it. The copies fill the gap that
  `line-height: 1` leaves between rows and align themselves with the corner
  glyphs, with no positioning math.
- **Side columns.** They use the same explicit `13px` as `.brow`. At mobile
  breakpoints the body drops to `12px`, and an inherited size would shift the
  `│` about 0.6 px away from the corner's vertical arm. They have no explicit
  width because `1ch` is the advance of `0`, and JetBrains Mono's box glyphs
  are slightly different.
- **Dashes.** Dashed rules use a gradient of 6 px ink and a 3 px gap, which
  matches how `-` renders in JetBrains Mono at 13 px. The native `dashed`
  style gives a 2/2 px stipple.
- `.banner-blue` is applied again for `.login-tag b`, because that amber rule
  has specificity (0,1,1) and beats the single-class rule.
- **Colour channels.** Colours that also appear with alpha are defined once as
  `--*-rgb` channels. The solid colour and every `rgba()` derive from them.
- **Reduced motion.** Each `prefers-reduced-motion` override comes right after
  the rule it switches off. They have the same specificity, so an override
  placed before its animation loses to it. `reduced-motion.spec.ts` guards the
  `#stage` and `.blinkonly` overrides, but not the `generating-room` one.
- **Progressive loading.** `#stage[data-load-state]` has three states:
  - `loading-daemons`: empty frames, disabled composer, red status.
  - `generating-room`: names with braille spinners and a bottom-to-top
    brightness wipe driven by `--fill-pct`, yellow status.
  - Stable: the attribute is removed.

  In the top-info colours, `.ok` is green, `.err` is red and `.warn` is
  yellow.
- **Password field** sets `font-variant-ligatures: none`. JetBrains Mono
  ligates `**` and `***` and raises the middle asterisk, which misaligns a
  masked password.
- **Bento layout (≤720px).** The addressed Daemon gets the main panel and the
  other two become strip cards about 88 px tall. The desktop
  `flex: 1 1 0; width: 0` is reset, because inside grid cells it would
  collapse the panels to zero width. Strip cards anchor the transcript to the
  bottom (absolute positioning, with the older lines clipped) and show the
  label on the top edge. The main panel keeps the scrolling transcript and the
  bottom label. Each line is wrapped in `.msg-line` so that strip cards can
  use per-line nowrap with an ellipsis, while desktop inherits `pre-wrap`.
  Strip-card rules exclude the main panel in their selector, so the main panel
  keeps its desktop styles and nothing has to be reset. With no Daemon
  addressed, the first panel is the main one.
- **Dev strip line wraps.** A nowrap flex row's min-content width is the sum
  of its items. Line 1 holds the randomized setting, weather and time-of-day
  strings, which can exceed the roughly 351 px available at a 375 px
  viewport. `#stage` has a single `auto` track and its items default to
  `min-width: auto`, so the wide row stretched the whole page. Measured over
  24 boots at 375 px, 3 overflowed without wrapping and none overflowed with
  it.

## SPA test harness (`src/spa/__tests__/`)

- `generatePersonas` and `generateDualContentPacks` are mocked to return the
  static fixtures (ids red/green/cyan, names Ember/Sage/Frost), so panel
  selectors are stable and no LLM is called. `IDENTITY_SHUFFLE_RANDOM` pins
  `Math.random` so the shuffle leaves that order unchanged.
- `game.ts` restores from an active session (#173). Without one it redirects
  to start, so tests seed a session before rendering. Call
  `seedSessionInStub` before `vi.resetModules()`, so the routes import the
  same `session-storage` instance.
- **Tests mount the real page.** `fixtures/index-page.ts` loads the body of
  `src/spa/index.html`, so the tests cannot drift from the markup the app
  ships. It also stubs `__COMMIT_SHA__` and `__COMMIT_TIMESTAMP_MS__`, which
  the BYOK dialog and the login screen read. The page contains the dev
  inspector's elements, whose pending strip runs an endless interval: with
  fake timers, use `advanceTimersByTimeAsync`, never `runAllTimersAsync`.
- **Shared fixtures** live in `fixtures/`: `sse.ts` (SSE events and streamed
  responses), `session-files.ts` (stored and archived sessions, stale schema
  versions), `mock-bootstrap.ts` (scripted generation results) and
  `static-content-packs.ts`. `STATIC_PERSONAS` is the game tests'
  `TEST_PERSONAS`.
- `mockBootstrap` replaces the module for later imports. Import error classes
  such as `CapHitError` from the current module registry (a dynamic import in
  the test), or `instanceof` checks in the views will not match.
- `html-raw.d.ts` types Vite's `?raw` import of the page. `stage-layout.test.ts`
  still reads `styles.css` through `node:fs`, because Vitest returns an empty
  string for CSS imports, `?raw` included.
- `passResponse` in `game.test.ts` emits empty content and a usage chunk. The
  SPA acts only on `message` tool calls, and free-form text would trigger the #254
  retry instead of a pass. The non-zero cost exercises budget deduction.
- `makeLocalStorageStub` copies its initial data, so tests mutate
  `stub._store`, not the object they passed in.
- `vitest.config.ts` gives the jsdom project the URL `http://localhost:8787/`
  so `location.origin` matches the wrangler-dev origin and the SPA's
  dev-affordance gates (`location.origin === __WORKER_BASE_URL__`) hold under
  test.
- `fixtures/wait-until-passes.ts` wraps `vi.waitFor` with a 1 ms poll
  interval. The default interval is 50 ms, and most of these waits pass on
  the second poll, so the default added about 50 ms per wait.
- The bootstrap-timeout tests in `game.test.ts` mock
  `BOOTSTRAP_LOADING_TIMEOUT_MS` down to one second. The generating-room
  screen runs a `requestAnimationFrame` wipe, an 80 ms spinner interval and
  the dev inspector's 100 ms ticker, and advancing fake timers through the
  real five minutes fired about 25,000 callbacks and took around a second
  per test. The timeout path is the same at either length.
