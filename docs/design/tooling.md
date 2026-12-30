# Tooling design notes

Why the scripts under `scripts/` and the Worker deploy workflow behave the way
they do. Read this next to the code; anything the names already say is not
repeated here.

`paths.mjs` is the one place that works out the repo root and the SPA output
directory, so `build-spa.mjs` and `generate-version-list.mjs` always write to
the same `dist/`.

## `check-schema-map.mjs`: the save-format bump gate

The CI gate behind AGENTS.md "Bumping save-format versions". It covers two
axes, listed in `SAVE_FORMAT_AXES`:

- **Session schema** (`SESSION_SCHEMA_VERSION`). A bump passes if
  `SCHEMA_ARCHIVE_MAP` has an entry for the superseded number, or if HEAD
  defines a `migrateV<old>To...` function that migrates those saves in place.
- **Game save** (`GAME_SAVE_VERSION`, the "gs" axis). Only a
  `GAME_SAVE_ARCHIVE_MAP` entry for the superseded number passes. This axis has
  no migrate fallback (`allowsMigrationFallback: false`).

A bump supersedes the version that was live before it. Saves sealed at that
version still need a route to a released build, so the gate asks about that
exact version and no other.

### It reads real file contents, not diff prose

The superseded version comes from the constant's value in the base revision.
The archive maps are parsed out of the object literals declared at HEAD. A
diff line that only mentions `SCHEMA_ARCHIVE_MAP` (a comment, a doc string, an
import) counts for nothing. An earlier version of the check treated any
added or removed line that named the map as "the map changed", so a bump whose
only map edit was prose got through. Two tests pin this down: "a comment naming
the map" and "a comment claims a bump but the constant keeps its number".

Some consequences:

- A change that leaves a constant's number alone (a re-export, a reformat, a
  doc edit next to it) supersedes nothing and passes.
- A map entry must name an archived build. `NAMES_NO_BUILD` rejects empty,
  `null`, `undefined` and `""` values, and the failure message tells a blank
  entry apart from a missing one.
- A migration only counts if it starts from the superseded version: a
  `migrateV8ToV9` would not cover a 9 → 10 bump. (No migration functions
  exist today; see persistence.md, "Session schema history".)
- A migration only counts if it is declared, as `function migrateV<old>To...`
  or `const migrateV<old>To... =`, in a non-test source file. A bare call to
  the name, or a declaration inside `__tests__/`, `*.test.*` or `*.spec.*`,
  migrates no real save, so it does not satisfy the gate.
- The object-literal reader skips string contents and `//` and `/* */`
  comments while it counts braces, so braces inside them do not end the map
  early.

### It fails loudly when the base revision is missing

`assertBaseRevisionResolvable` exits with status 1 when `origin/<base>` cannot
be resolved. Without the base there is nothing to compare against. Every
lookup would then find no constant and the check would quietly pass. Set
`GITHUB_BASE_REF` to compare against a branch other than `main`.

### `GIT_OUTPUT_MAX_BUFFER_BYTES`

Node's default `execFileSync` buffer is 1 MiB. A PR that touches large
committed artifacts, such as eval JSON dumps under `docs/evals/`, produces git
output bigger than that, and the script would crash with `ENOBUFS`. 256 MiB is
far more than any real diff needs.

### Tests must not touch the developer's real checkout

`scripts/__tests__/check-schema-map.test.ts` builds a throwaway repo in a temp
dir and runs git there. Git environment variables (`GIT_DIR`,
`GIT_WORK_TREE`, `GIT_INDEX_FILE` and the rest of `AMBIENT_GIT_POINTER_VARS`)
take priority over the `cwd` passed to `spawnSync`. Husky's `pre-push` hook
runs `pnpm run test` with those variables set. Before the fix, the scaffolding
ran against the real checkout instead of the temp repo: it moved the branch
pointer onto junk `baseline`/`change` commits, emptied the index, overwrote
`origin/main` and flipped `core.bare`. The tests still passed, so nothing
flagged the damage. `envWithoutAmbientGitPointers` removes those variables from
every spawned git command, and from the script under test, since the script
also runs git in its own cwd.

The isolation test checks `git rev-parse --absolute-git-dir`, not
`--show-toplevel`. A leaked `GIT_DIR` changes which git dir is opened, but
`--show-toplevel` still answers from the cwd, so it cannot see the leak. With
`GIT_DIR` pointing at repo A and the cwd in repo B, `--show-toplevel` reports B
while `--absolute-git-dir` correctly reports A. An earlier version of this test
used `--show-toplevel` and passed against the unfixed code. The expected value
ends in `/.git` because `--absolute-git-dir` reports the git directory itself.

## `check-no-comments.mjs`: the no-comments rule

The second half of `pnpm lint` (AGENTS.md "Code comments"). The code carries
no comments; the reasons live in these design docs, the ADRs and
`CONTEXT.md`, where they can be read as a whole and kept current in one place.

- **What it scans.** `src/`, `e2e/`, `evals/`, `scripts/` and the root config
  files listed in `ROOTS`, skipping `node_modules`, `dist` and `.wrangler`.
  Pass paths to check only those.
- **How it finds comments.** Script and JSON files go through the TypeScript
  parser (`ts.getLeadingCommentRanges` / `getTrailingCommentRanges` on every
  node), so `//` inside a string or a URL is never mistaken for a comment.
  The other languages get a small scanner each, kept deliberately simple:
  - *Shell*: a `#` at the start of a word, outside single or double quotes,
    starts a comment, so trailing ` # note` comments are caught while `$#`,
    `${#arr[@]}` and `foo#bar` are not. Heredoc bodies (`<<EOF`, `<<-'EOF'`)
    are skipped up to their terminator, because they are data (a Markdown
    heading in a heredoc is not a comment). The same character scan finds
    the heredoc starts, so a `<<EOF` inside quotes, a shift inside
    arithmetic (`$((x<<y))`, `((x<<=1))`) and a here-string (`<<<`) do not
    start one; with a regex over the whole line they did, and the rest of the
    file was skipped as a heredoc body. Several heredocs started on one line
    are skipped one after the other. A leading `#!` is kept.
  - *CSS*: `/* */` outside string literals and unquoted `url(...)`, so a data
    URL or a `content: "/*"` is not a comment.
  - *HTML*: `<!-- -->` outside `<script>` elements. The contents of each
    `<script>` go through the TypeScript scanner like a `.js` file, so a
    `"<!--"` in a string is not flagged and a `//` comment is.
  The tests in `scripts/__tests__/check-no-comments.test.ts` pin each of these
  cases down.
- **Kept directives** (`KEPT_DIRECTIVES`): `biome-ignore`, `@ts-expect-error`,
  `@ts-ignore`, `/// <reference>`, `@vitest-environment` (line or block form,
  since Vitest reads either), `v8`/`c8` ignore hints and `@__PURE__` (also
  spelled `#__PURE__`, which esbuild and Rollup accept too). These change what
  a tool does, so they are code, not commentary.
- **`--fix`** removes every reported comment, and the whole line when the
  comment was alone on it.

## `build-spa.mjs`

- **Content-hashed entry names** (`[name]-[hash]`). A new commit changes the
  asset URLs, so downstream caches are invalidated automatically. The Worker
  pairs this with long-lived `Cache-Control` headers on `/assets/*`, which
  makes the bundles immutable and cacheable.
- **`deleteStaleHashedAssets`** runs before every build. esbuild does not clean
  its `outdir`, so without it old hashes would pile up in `dist/assets/` across
  rebuilds.
- **`wireHashedAssetsIntoIndexHtmlPlugin`**: `src/spa/index.html` keeps the
  unhashed `./assets/index.{js,css}` paths so it stays a valid template. After
  each build (including watch rebuilds) the plugin looks up the hashed output
  names in the esbuild metafile and writes `dist/index.html` with them. The
  build is the only place hashes get wired in.
- **Template failures fail the build.** If the plugin cannot find the metafile
  or the hashed outputs, or cannot write `dist/index.html`, it logs the reason
  and, outside watch mode, sets a non-zero exit code; the version list is then
  skipped. It used to only log, so `pnpm build` exited 0 with a stale or
  missing `dist/index.html`. In watch mode it only logs, so one bad rebuild
  does not end the watcher.
- **`__DEV__`** is true exactly when `WORKER_BASE_URL` is the default
  `http://localhost:8787` (`IS_DEV_BUILD`). An empty `WORKER_BASE_URL` counts
  as unset (`||`, not `??`): a blank variable in a shell or CI config would
  otherwise bake `""` in as the API base. Any other base URL, including the
  LAN URL that `pnpm dev:lan` bakes in, produces a non-dev build with no dev
  inspector, debug footers or BYOK localhost shortcut (ADR 0013).
- **Release constants.** `__RELEASE_VERSION__` is the version of a `v*` tag
  sitting exactly on HEAD, or null. It decides the "exactly on a release"
  branch of the banner suffix. `__LATEST_RELEASE_VERSION__` is the latest `v*`
  tag that is an ancestor of HEAD.
- **Version list.** A one-shot build then runs `generate-version-list.mjs`. A
  failure there is logged as a warning and does not fail the build.
- **`SPA_DIST_DIR`** moves the output (assets, `index.html` and the version
  list) out of `dist/`. Only `scripts/__tests__/build-spa.test.ts` sets it,
  to a temporary directory. The test used to build into `dist/`, and
  `deleteStaleHashedAssets` empties `dist/assets/` before esbuild writes the
  new bundles, so a `pnpm test` run alongside the Playwright server (which
  serves `dist/`) made page loads fail with a 500 on the bundle and specs
  time out on a page that never started.

## `generate-version-list.mjs`

Writes `dist/v/index.html` (`$SPA_DIST_DIR/v/index.html` when that is set), a page listing every `v*` tag from highest to
lowest (`sort -V | tac`) with its commit date and a Beta badge for `-beta` tags.
Errors are logged and swallowed so the SPA build never fails because of this
page (ADR 0012 covers the versioned URLs it links to).

## `repeat.mjs`

Flake hunter behind `pnpm test:repeat` (`repeat.mjs vitest`) and
`pnpm smoke:repeat` (`repeat.mjs playwright`): run the suite `iterations`
times (the default is 20 for Vitest and 10 for Playwright; a leading numeric
argument overrides it, and every other argument goes to the runner) and stop at
the first failure. A count below 1 is rejected rather than reporting a pass
after zero runs. A run killed by a signal has a null status, so the one
non-zero-status check covers it and names the signal. Ctrl-C reports the
current iteration and exits with 130, the shell convention for SIGINT.

## `dev-lan.mjs`

See AGENTS.md "Local development". It prefers a private-range IPv4 address
(10/8, 172.16/12, 192.168/16) over any other non-internal address, since that is
the one another device on the LAN can reach.

## `playtest/`: the `/playtest` driver

`start.sh`, `daemon.mjs` and `cmd.sh` back the `/playtest` skill in
`.claude/skills/playtest/`. `start.sh` builds the SPA, runs `wrangler dev
--local` with the real `OPENROUTER_API_KEY` and a CORS override for its origin,
then starts `daemon.mjs` and prints `READY` (or `FAILED: <reason>`) once the
daemon logs that the game route is stable. `start.sh` finds that out by
searching the daemon log for the exact text `game route loaded — daemon ready`,
so the two files have to change together. The FIFO defaults are likewise
written in both `daemon.mjs` and `cmd.sh`.

The playtest serves on `http://127.0.0.1:$PORT` rather than `localhost`, and
builds with that as `WORKER_BASE_URL`, so the SPA is a non-dev build (see
`__DEV__` above) and the daemon's origin fails the dev-host checks. The agent
should see the game a player sees: no dev inspector, debug footers, commit
line or `?winImmediately` / `?think=0` affordances. `start.sh` passes the
origin to the daemon as `PLAYTEST_ORIGIN`. It also sets `WORKER_BASE_URL` on
`wrangler dev` itself: `wrangler.jsonc` declares `pnpm build` as a custom
build, which `wrangler dev` runs on startup (and again on changes under
`src`), so without the variable that rebuild overwrites `dist/` with a dev
build before the daemon ever loads the page. A build left in `dist/` by a
playtest is therefore a non-dev build until the next plain `pnpm build`.

`daemon.mjs` holds one headless Chromium page open and reads one JSON command
per line from the `/tmp/playtest-in` FIFO, writing the reply to
`/tmp/playtest-out`. `cmd.sh` opens the out FIFO for reading before it writes
the command, so the daemon never writes into a pipe that nobody holds open.
Every command gets a reply, an empty one and bad JSON included, because
`cmd.sh` blocks until one arrives. The log is written with `appendFileSync`
rather than through a shell, since log lines carry page text and a shell
command built from them could run it.
`PLAYTEST_IN` and `PLAYTEST_OUT` override the paths so several daemons can run
side by side.

The daemon waits for "stable" rather than for the composer to appear: `#prompt`
enabled and `#stage` with no `data-load-state`. Persona synthesis and the
batched content-pack call can take several minutes, and a `send` before then
would land on a loading screen. It exits early if `#bootstrap-recovery` or
`#cap-hit` shows up, because `cmd.sh` cannot reach those buttons.

`SPIKE_SEED` and `SPIKE_ENGAGEMENT_CLAUSES` add `?seed=` and
`?engagementClauses=` to the start URL (see views.md for what they do).

The game exists only in the page's localStorage, so a closed browser is a lost
game. `save` copies every `hi-blue` localStorage key to a JSON file
(`/tmp/playtest-saves/<sessionId>.json` by default, `PLAYTEST_SAVE_DIR`
overrides the directory), and `shutdown` saves before it closes the browser
unless the command carries `"save": false`. `start.sh --resume <file>` (or
`PLAYTEST_RESTORE`) hands the file to the daemon, which serves an empty page at
`/__playtest-seed` on the worker's origin through `page.route`, writes the keys
into that origin's localStorage, and only then loads the SPA. The active-session
pointer then routes straight to the game view, so the daemon skips the password
screen, and it exits if the SPA lands anywhere else (a broken or
version-mismatched save). Seeding from a stub page rather than the SPA itself
keeps the start view from minting a session before the keys are in place.

`start.sh` checks its PID files against the process's command line, not just
`kill -0`, because a stopped daemon's PID can be reused and a resume is usually
run right after a shutdown.

Snapshots return transcripts as deltas against the last snapshot so a long
session doesn't refill the agent's context with the same early lines. `send`
waits on `#stage[data-round-in-flight]` to clear instead of a fixed sleep. If
the attribute never appears within 5 s, the round never started, and waiting
longer would not help.

## `.github/workflows/ci.yml`

The `smoke` job is pinned to `ubuntu-24.04` because `playwright install
--with-deps` only supports the Ubuntu versions its release knows. Playwright
1.59.1 stops at 24.04, and `ubuntu-latest` has moved to 26.04. The pin can go
once Playwright is upgraded to a version that supports the newer image.

## `.github/workflows/deploy-worker.yml`

The deploy job runs on a manual dispatch, or after the CI workflow finishes on
`main`. `workflow_run` fires on `completed`, which includes failed and cancelled
runs, so the job's `if` also requires that CI concluded with `success`.

There is no separate build step because `wrangler deploy` runs the `build`
block in `wrangler.jsonc` (`pnpm build`) itself.
