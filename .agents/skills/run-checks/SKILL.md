---
name: run-checks
description: Run the Noemata `pnpm all` check pipeline (dependency check, schema and skill-doc generation, ClickHouse pin sync, lint, integration install, prettier, type-check, license allowlist) and the `pnpm pre-push` gate (tests, distributable build), and interpret their results. Use whenever you need to validate the repository before committing or opening a PR, or when asked to "run checks", "run all", or fix failures reported by either.
---

# Running the `all` check pipeline

`pnpm all` is the canonical pre-commit gate. It runs every static check in
one command, parallelises what it safely can, and prints an LLM-friendly
report: a per-task pass/fail line with durations, the full output of any
failed task, and a final summary.

Always validate through `pnpm all` (or a focused script below). Never call
`tsc`, `eslint`, or `prettier` directly — the wrappers set the right flags,
paths, and project references.

[GitHub Actions](../../../.github/workflows/ci.yml) runs static checks, unit
tests, integration tests, and the distribution build on pull requests and
pushes to `main`. The parallel unit projects and integration tests use
Vitest shards. The timing-sensitive unit projects run serially on their own
runner. A failing unit test gets one retry. CI rehearses affected workspace
upgrades and checks and builds the website when the site or docs change.
Pushes to public `main` also run integration tests against Docker ClickHouse.
The Keeper deployment scenarios use four Vitest tag groups with three
scenarios each.
Set the `NOEMATA_CI_TEST_CLICKHOUSE` repository variable to `true` on a public
validation fork to run that job on pull requests there.

## Commands

```bash
pnpm all          # autofix mode: lint --fix + prettier --fix, then verify
pnpm all:check    # non-mutating: every check reports only
```

Useful flags (append after the script, e.g. `pnpm all --verbose`):

- `--check` — non-mutating mode. `lint` and `prettier` only report, and
  `gen:schema` verifies the committed schema instead of writing it (drift
  detection). Equivalent to `pnpm all:check`. Use when you must not modify
  the working tree (pre-commit verification).
- `--verbose` — also print captured output for tasks that _passed_ (default
  is to print output only for failures).
- `--all-files` — lint and format every file.
- `--base=<ref>` — lint and format the files that differ from `<ref>`. The
  pre-push gate passes the base of its unit step.

`lint` and `prettier` cover the files that differ from `origin/main` (or
`NOEMATA_PRE_PUSH_BASE`), including staged, unstaged and untracked files. Both
tools check one file at a time, so an unchanged file keeps its result. They
cover every file when a changed file matches `lint_full_run_triggers` in
`workspace_inputs.json` (ESLint and Prettier configuration, `package.json`,
the lockfile, `tsconfig*.json`, `.gitignore`), when more than 400 files
changed, and when Git cannot list the changes. The `type` task still checks
every project, so a changed export that breaks an unchanged importer fails
there.

The runner lives at `apps/dev-cli/checks/all.mts`.

`apps/website` is outside both this pipeline and the `tsc -b` graph. Type-check
it with `pnpm --filter @noemata/website check` when changing it.

## The task graph

Tasks run as a dependency graph. Each task starts when its dependencies pass.
Independent tasks overlap. Fix mode uses dependencies because checks mutate
files. Check mode runs tasks concurrently except for `type`, which waits for `gen:types`.

| Task              | Does (fix mode → check mode)                                                                                            | Waits for (fix → check)                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `dependencies`    | Knip production ownership and non-import task metadata                                                                  | `prettier` → —                               |
| `gen:schema`      | Regenerate schemas → verify them (drift detection)                                                                      | — → —                                        |
| `schema-versions` | Sync the schema version snapshots → verify them                                                                         | — → —                                        |
| `sync:ch-pins`    | Sync ClickHouse version pins from `packages/clickhouse-sql/scripts/pin.ts` → verify                                     | — → —                                        |
| `gen:skill-docs`  | Regenerate the `noemata-overview` docs hierarchy → verify it                                                            | — → —                                        |
| `lint`            | ESLint --fix → ESLint (report)                                                                                          | `gen:schema` → —                             |
| `integrations`    | Install integration content and validate tracked `@frames/` files in development projects except `dev-remote` → skipped | `gen:skill-docs` → —                         |
| `prettier`        | Prettier --write → Prettier (report)                                                                                    | `lint`, `gen:skill-docs`, `integrations` → — |
| `gen:types`       | Generate Chakra system typings                                                                                          | — → —                                        |
| `type`            | `tsc -b` project build on the TypeScript 7 compiler                                                                     | `prettier`, `gen:types` → `gen:types`        |
| `license`         | Third-party license allowlist                                                                                           | — → —                                        |

Why this shape:

- **Fix mode.** The fixers (`gen:schema` → `lint` → `prettier`, and
  `gen:skill-docs` → `integrations` → `prettier`) form **strict chains**: they
  rewrite source files, and two writers racing over the same files corrupt
  them. `type` waits for the fixers so it builds the
  final source and never reads a file mid-rewrite.
- **Check mode.** Every task is read-only — `gen:schema` only detects drift,
  `lint`/`prettier`/`type` only report. `type` waits for Chakra's `gen:types` output.
- The license check inspects only the dependency tree. It runs
  **concurrently** with other tasks in both modes.
- Dependency ownership waits for `prettier` in fix mode so it reads source after
  the generators and formatters finish writing.
- If a task fails, downstream tasks are **skipped**. In check mode, every
  check except `type` runs regardless of other failures because those tasks
  have no dependencies.

## Reading the output

- Live lines: `▶` started, `✔` passed, `✘` failed, `⏭` skipped — each with
  a duration.
- For every failed task the runner replays its full combined stdout+stderr
  under a `FAIL: <task>` banner. Start debugging there.
- The `Summary` block lists `PASS`/`FAIL`/`SKIP` per task plus totals.
- Exit code is `0` only when every task passed; any failure or skip yields
  a non-zero exit.

## Fixing failures

1. Read the replayed output under the `FAIL:` banner for the failing task.
2. Re-run just that check while iterating (faster feedback than the whole
   pipeline):
   - `lint` → `pnpm lint:fix`
   - `prettier` → `pnpm prettier`
   - `type` → `pnpm check`
   - `license` → `pnpm licenses:check` (see
     `apps/dev-cli/checks/license_check.mts` to add a documented exception)
   - `dependencies` → `pnpm audit:dependencies`. Declare imports in the consuming
     package's manifest and filesystem, subprocess, content, and generated-asset
     inputs in `workspace_inputs.json`. Production ownership uses Knip strict mode; ESLint checks source imports and development-tool exceptions. Export the graph with `pnpm graph:dependencies --file=.nx/graph.json`.
   - `gen:schema` → `pnpm gen:schema`. In check mode this fails as "schema
     drift detected" when the committed `packages/docs/schema/frame.json` no longer
     matches generated output (a spec changed, or it was hand-edited). The
     fix is always `pnpm gen:schema` to regenerate, then commit the result.
3. A `SKIP` is not a problem in itself — fix the upstream `FAIL` it was
   blocked by, then re-run `pnpm all`.
4. Re-run `pnpm all` to confirm a clean, all-`PASS` summary before
   committing.

## The checks lock

`pnpm all`, `pnpm test:run`, `pnpm test:integration`, `pnpm upgrade:history`,
and `pnpm pre-push` take a lock at `<git common dir>/noemata-checks.lock`.
Every worktree shares this
lock, so only one of these commands runs at a time. Each run sizes its
parallelism to the whole machine; overlapping runs push tests past their
timeouts.

- A blocked run prints `⏳  Waiting for the checks lock, held by <command> in
<worktree> (pid …)` and polls for up to 5 minutes.
- After 5 minutes it exits 1 with `Gave up after waiting … for the checks lock`.
  No check ran. Run the command again once the named run finishes.
- Budget up to 5 minutes of waiting on top of the run: use a 10-minute command
  timeout (600000 ms) for these commands.
- Scripts started by a lock holder receive its token in
  `NOEMATA_CHECKS_LOCK_TOKEN` and run without waiting. This covers the `all`,
  `test:run`, and integration steps of `pnpm pre-push`.
- Lock holders start child processes with `lease.spawn`, which runs each child
  in its own process group and records the group in the lock file. A SIGINT,
  SIGTERM, or SIGHUP to the holder is forwarded to those groups, and they get
  SIGTERM when the holder exits.
- The lock stays held while the holder pid or any process in a recorded group
  is alive, so workers that outlive a SIGKILLed holder keep other runs waiting.
  The timeout message lists the `kill -TERM -<group>` commands that stop them.
  The next run replaces a lock whose holder and groups have all exited.
- Docker containers are not in a process group. A container started by a
  killed run keeps running until it is removed.
- `pnpm test` (watch), `pnpm check`, and `pnpm exec vitest` do not take the
  lock.
- A script that needs an idle machine, such as a benchmark, calls
  `withChecksLock('<label>', (lease) => …)` from
  `apps/dev-cli/checks/checks_lock.mts` for each measurement, and starts its
  child processes with `lease.spawn`. The lock is released when the callback
  settles, allowing check runs from other worktrees between measurements.
  `holdChecksLock` keeps the lock until the process exits, so do not use it for
  a series of measurements.

The implementation is `apps/dev-cli/checks/checks_lock.mts`.

## The pre-push gate

`pnpm pre-push` runs five steps in order and stops at the first failure:
`all`, affected unit tests, affected ClickHouse integration tests
(`test:integration:clickhouse`), `build`, and `upgrade:history`. The gate
requires a clean working tree. Commit or stash changes first. Set
`NOEMATA_PRE_PUSH_BASE=<git-ref>` to select another test base. Use the same
value for the later `git push`.

The gate records passing commits in `noemata-pre-push-ledger.jsonl` in the git
common directory shared by the worktrees. Each run compares `HEAD` with the
candidate that differs by the fewest files: the configured base's merge base or
one of the recent usable ledger entries. On a tie, a candidate that passed
completely wins. A hand run on a tree that already passed compares with the
merge base alone. Ledger commits remain reusable after rebases, amends, and
stacked changes, even when they are not ancestors of `HEAD`. A run based on a
parent branch that never passed is marked incomplete. The gate can reuse that
run only with the same configured base. The chosen commit is passed as
`<sha>..`, which `--changed` and `--base` compare tree to tree. A plain ref
compares from its merge base with `HEAD`.

`pnpm test:run --changed=<ref>` and
`node apps/dev-cli/checks/integration_test_run.mts --changed=<ref>` use
`@noemata/changed-files` to select test files. The integration runner selects
the project's setup modules as extra candidates. A change to a `globalSetup` or
`setupFiles` module, or to a module they import, selects every integration test
in that project. Both runners get their configuration from
`apps/dev-cli/checks/affected_test_files.mts` and pass selected files to Vitest
by path:

- A test file is affected when the file changed, when it imports a changed
  file directly or through other modules, or when its snapshot changed.
- A rename counts as a change to the old path and to the new path.
- Dependency metadata, test configuration, and project `setupFiles` select the
  complete unit suite. `full_run_triggers` in `workspace_inputs.json` lists
  patterns that select every candidate in either runner.
- A change to a file that tests read from disk selects the entry points of each
  `kind: "test"` task in `workspace_inputs.json` that lists the file under
  `inputs`. It also selects every test that imports one of those entry points.
  An entry point can be a module or test that reads the input, a glob matching
  either, or the project's `vitest.config.ts`. Listing the config selects every
  test in that project.
- **Declare files that tests read from disk.** Use
  `new URL('<path>', import.meta.url)` in the test, list the file in a task's
  inputs, or import a module that names the file. The import graph treats a
  template literal as its literal directory prefix before the first `${...}`.
- An import of a workspace module that resolves to no file selects the
  complete suite.

Vitest's `--changed` and watch mode cannot limit a trigger to selected tests.
`FORCE_RERUN_TRIGGERS` in `vitest.projects.ts` makes both modes rerun the full
suite when a `full_run_triggers` pattern or task input changes. Anchor those
patterns at the repository root. Vitest matches absolute paths. An unanchored
`**` does not match through `.claude/` or `.codex/` in a worktree path.

The pre-push gate checks that Git can resolve the base before starting the unit
step. A direct `pnpm test:run --changed` cannot list changed files when
`origin/main` is unfetched or `NOEMATA_PRE_PUSH_BASE` has a typo. In that case,
the selector runs every test and reports why.

Anything the steps then rewrite (lint/prettier/schema autofix, the build's size
snapshot) is committed for you as `chore: commit pre-push check fixups`. The
gate commits files rewritten by `all` before the test and build steps run. Those
steps use the commit containing the `all` rewrites. Any later rewrites amend
that commit. If the fixup changes a file other than
`apps/noemata-cli/distribution_snapshot.json`, the gate runs a second pass.
`all` checks the fixup commit's files. The test steps select tests affected by
files changed after the first pass's tested commit. The build step compares
with the fixup commit, whose snapshot was produced by the first pass. If the
second pass rewrites files, the gate stops and asks you to resolve them.

A passing run records its commit and tree in the ledger. When Git runs the gate
as its pre-push hook, the gate reads pushed branch refs from stdin and checks
each branch's PR state, quality-gates stamp, and ledger status. The gate skips
the pipeline when every pushed tree passed. If `HEAD` is the only unpassed
pushed commit, the gate runs on `HEAD`. The gate refuses other unpassed commits;
check out each commit and run `pnpm pre-push`. Tags and branch deletions are
not checked. A recognized hook invocation with no branch refs exits without
verification. `pnpm install` sets `core.hooksPath` to the relative path `.githooks`, which
resolves against each worktree's root, so every worktree runs its own
`.githooks/pre-push`. A git-started invocation without `--hook` that receives
no branch refs waits up to two seconds. With a clean working tree,
it then checks `HEAD`; otherwise, it runs the pipeline. A hand run includes any
fixup commit in the push. When the hook creates a fixup commit,
the first push fails; push again to continue.

The gate checks every branch being pushed, or the checked-out branch during a
manual run. It refuses to push when the branch's latest GitHub PR is merged or
closed. A reopened PR (state `OPEN`) can be pushed. The check makes one
`gh pr list` call per branch and allows the push when `gh` is unavailable or
unauthenticated. Start a new branch for further work, or reopen the PR first.

### Pushing a stack

Run `pnpm push-stack <bottom branch> … <top branch>` to gate and push a stack.
Use `--remote <name>` to select a remote or `--no-push` to run the gates without
pushing. The working tree must be clean. Each branch must contain the preceding
branch's tip, and every tip must have a quality-gates stamp from
`pnpm gates:mark --stack …`.

The command takes the checks lock once and gates branches bottom-up. It skips a
branch whose tree already passed. If a gate creates a fixup commit, the command
rebases later branches onto that commit and carries their stamps forward. It
stops at the first failure and pushes only branches that passed, in one atomic
`git push --force-with-lease`. It restores the starting checkout and prints one
summary line per branch. Finish prose rewrites on every branch before gating;
a later parent commit makes each branch above it require another gate.

`build` runs `pnpm cli:dist` and records the result in
`apps/noemata-cli/distribution_snapshot.json`. A recorded size changes only when
the measured build size differs from it by more than `SIZE_TOLERANCE_PERCENT`
(2%, in `distribution_snapshot.mts`). The `runtime_dependencies` list remains
exact. The build runs here instead of in `pnpm all` because its ~20-second
runtime would dominate the inner loop.

When the comparison commit has a valid build snapshot, the gate passes
`--changed=<sha>..` to the build step. The step skips when none of its declared
inputs, entry points, imported modules, or full-run triggers changed. Otherwise
it prints the reason for building. See
`packages/dev-docs/content/packages.md` for build task declarations.

`cli:dist` rebuilds `apps/noemata-cli/.build/dist` from scratch, which deletes
the `node_modules` that `pnpm cli:link` installs there. **After a push, a
globally linked `noemata` fails with `ERR_MODULE_NOT_FOUND` until you re-run
`pnpm cli:link`.**

Two distinct failures:

- **The build failed.** Usually a bundle guard: an unbundlable package was
  inlined (`assertBundleIsLoadable`) or a UMD wrapper left a runtime `require`
  (`assertNoIndirectRequires`). The error names the package; the fix is
  `UNBUNDLABLE_PACKAGES` in `packages/dev-config/src/util/bundle_externals.ts`.
- **The snapshot changed**, so the tree is dirty and the push is blocked. Commit
  it — the diff is the point. A new entry under `runtime_dependencies` is a
  package every `npm install noemata` now downloads, so confirm it genuinely
  cannot be bundled first. Re-run standalone with `pnpm build:snapshot`.

`upgrade:history` rehearses `noemata upgrade` from the last canary and each
release against a scratch ClickHouse server. A checkout without the canary
commit, such as a clone of the public repository, rehearses the releases only.
The rehearsal takes about 75 seconds. It runs when a changed path matches
`UPGRADE_HISTORY_INPUTS` (`apps/dev-cli/checks/upgrade_history_inputs.mts`) and
prints the reason when it skips. It installs the pinned ClickHouse version when
no installed version satisfies the pin. Run it standalone with
`pnpm upgrade:history`. The
"Upgrade rehearsal" section in `dev-docs/workspace-upgrades.md` describes its
sources and fixture.

## Adding or changing a check

Edit the `tasks` array in `apps/dev-cli/checks/all.mts`. Each task declares
`name`, `description`, `command`, `args`, and `deps`. The scheduler handles
parallelism, skip propagation, output capture, and reporting automatically —
set `deps` to express ordering (use `[]` for fully independent checks so they
run concurrently). Keep individual check logic in its own
`apps/dev-cli/checks/*_check.mts` wrapper and reference it from a task.
