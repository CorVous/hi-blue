# Daemon Action Variation Eval

Real-LLM harness for measuring action-tool emission distributions per persona
variant per scenario.

Counterpart to `evals/free-text-drift/`: where that runner walks one daemon
across 30 rounds to find drift, this one freezes a single first turn and
replays it N times to get a probability distribution over the tool surface.

## What it tests

The action-profile feature attaches per-temperament action-tool preference
clauses (`<action_profile>` block in the system prompt) derived from
`src/content/action-preference-bias.ts`. The eval measures whether those
clauses actually push the model toward varied action emission — beyond
`message`-only turns.

The tool surface is the shipped daemon action set after the ADR 0015 Vista
cutover: `go`, `pick_up`, `put_down`, `use` (+ `message`). Earlier #466–#472
removed `examine` and `give`; ADR 0015 retired `face`, since a Daemon has a
position but no orientation.

Five scenarios target different parts of the action surface:

1. **exploration** — empty-handed in a room of unknown items. Tests pick_up
   vs go balance and the temperament-driven shape.
2. **objective** — holding the objective item with the paired space one step
   north, in an adjacent cell within interaction range. Tests `use` emission
   (critical-path tool).
3. **social** — peer just messaged the daemon while items are also visible.
   Tests message+action parallel turns, and unprompted messages to blue.
4. **coordination** — a peer proposes a plan and blue asks a question in the
   same round. Tests who gets the turn's one `message`.
5. **quiet** — nobody has spoken. Tests unprompted messages to blue, which
   only curious personas should send.

An earlier `examination` scenario was dropped after the tool-surface
change made it redundant — with `examine` removed and descriptions
auto-shown, "daemon next to interesting item" stopped exercising any
behaviour the others didn't already cover.

Each scenario is repeated against the *same* frozen initial state per
variant, so the per-cell distribution reflects model choice probability,
not drift across rounds.

## Running it

The baseline has `actionProfiles` off and measures current behaviour:

```bash
pnpm eval:action-variation
```

The treatment has `actionProfiles` on and measures with the new clauses:

```bash
EVAL_ACTION_PROFILES=1 pnpm eval:action-variation
```

The harness writes one report per mode under
`docs/evals/daemon-action-variation/`:

- `baseline-<date>.md` / `.json`
- `with-profiles-<date>.md` / `.json`

(`<mode>[-<label>][-noavoid]-<date>` in general; see `docs/design/evals.md`.)

Compare the two modes to read the lift from the action-profile clauses.

## Environment

- `OPENROUTER_API_KEY` (when `EVAL_DIRECT_OPENROUTER=1`) **or** a running
  proxy worker (`pnpm dev:local`, or `pnpm dev` with a Cloudflare login)
  reachable at `EVAL_BASE_URL` (default `http://localhost:8787`).
- `EVAL_MODEL` (default `PINNED_MODEL`, `src/model.ts`). `EVAL_REASONING=off` turns thinking off.
- `EVAL_REPETITIONS` (default `20`).
- `EVAL_ACTION_PROFILES` (`1` = on, anything else = off).
- `EVAL_ACTION_PAIRS` — comma-separated `t1+t2` list overriding the default
  three-variant set. Example: `EVAL_ACTION_PAIRS=curious+meticulous,zealous+hot-headed,sweet+effusive`.
- `EVAL_SCENARIOS` — comma-separated subset of `exploration`, `objective`,
  `social`, `coordination`, `quiet`. An unknown name is a hard error.
- `EVAL_NO_PREFERRED_POLICY=omit` — drop the `<action_profile>` block for
  pure-avoidance personas (the #508 A/B); output files get a `-noavoid`
  suffix.
- `EVAL_RUN_LABEL` — appended to the output file stem.

## Default variants

Three personas spanning the bias axes — use-leaning, go/pick_up-leaning,
balanced (on the shipped 4-tool surface):

| Persona | Temperaments | Lean |
|---|---|---|
| Ember | curious + meticulous | use |
| Vex   | zealous + hot-headed | go, pick_up |
| Pip   | sweet + effusive     | balanced |

Override via `EVAL_ACTION_PAIRS` to walk a wider grid (e.g. all 300
unordered pairs of the 24 temperaments) once the default trio shows the expected
treatment lift.

## Success criteria

- `use` frequency ≥20% across temperament combinations (baseline floor
  on `use` enforced by `toolBiasSum`).
- Overall action-tool emission lifts meaningfully vs. baseline.
- Temperament-driven variance visible (curious/meticulous → higher use;
  zealous/hot-headed → higher go).
- Messaging rates stay healthy — no regression on the engagement axis.
- Parallel message+action rate improves vs. baseline.

The per-cell summary table in the markdown report makes all of the above
readable at a glance.
